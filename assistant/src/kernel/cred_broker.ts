import fs from "node:fs";
import path from "node:path";

export type ManagedSecretName = "OPENAI_API_KEY" | "GEMINI_API_KEY" | "ANTHROPIC_API_KEY" | "CUSTOM_RELAY_API_KEY" | "TELEGRAM_BOT_TOKEN";
export type ProviderSecretName = Exclude<ManagedSecretName, "TELEGRAM_BOT_TOKEN">;

export interface CredentialLookupResult {
  present: boolean;
  source: "env" | "keychain" | "local_file" | "none";
  maskedPreview: string | null;
}

export interface SecretStoreBackend {
  readonly kind: "keychain" | "local_file";
  get(account: ManagedSecretName): string | null;
  set(account: ManagedSecretName, value: string): void;
  delete(account: ManagedSecretName): void;
}

const KEYCHAIN_SERVICE = "personal-agent.assistant";
const MANAGED_SECRETS = new Set<ManagedSecretName>([
  "OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "CUSTOM_RELAY_API_KEY", "TELEGRAM_BOT_TOKEN",
]);

export function maskSecret(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 10) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * macOS Keychain backend using native `/usr/bin/security`.
 * Uses `security -i` stdin mode when writing so the secret never appears in process argv.
 */
export class MacKeychainSecretStore implements SecretStoreBackend {
  public readonly kind = "keychain" as const;

  public get(account: ManagedSecretName): string | null {
    try {
      const proc = Bun.spawnSync(
        ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"],
        { stdout: "pipe", stderr: "pipe" }
      );
      if (proc.exitCode === 0) {
        const value = new TextDecoder().decode(proc.stdout).trim();
        return value || null;
      }
      return null;
    } catch {
      return null;
    }
  }

  public set(account: ManagedSecretName, value: string): void {
    const clean = value.trim();
    if (!clean) throw new Error(`Secret '${account}' cannot be empty.`);
    // Pass secret via stdin (`security -i`) to avoid leaking credentials in process argv
    const escaped = clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r|\n/g, "");
    const cmdLine = `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${account}" -w "${escaped}"\n`;
    const proc = Bun.spawnSync(["security", "-i"], {
      stdin: new TextEncoder().encode(cmdLine),
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      throw new Error(`Failed to store '${account}' in macOS Keychain: ${stderr || `exit ${proc.exitCode}`}`);
    }
    // Verify write actually persisted (`security -i` can exit 0 even if an interactive subcommand errored)
    const verify = this.get(account);
    if (verify !== clean) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      throw new Error(
        `macOS Keychain did not persist '${account}'.${stderr ? ` Details: ${stderr}` : " Check Keychain unlock/permission prompt."}`
      );
    }
  }

  public delete(account: ManagedSecretName): void {
    Bun.spawnSync(["security", "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], {
      stdout: "pipe",
      stderr: "pipe",
    });
  }
}

/**
 * Mode-0600 local secret file backend (used on non-macOS hosts and isolated test directories).
 */
export class LocalFileSecretStore implements SecretStoreBackend {
  public readonly kind = "local_file" as const;
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(path.resolve(dataDir), ".secrets.local.json");
  }

  public get(account: ManagedSecretName): string | null {
    const map = this.readAll();
    const val = map[account]?.trim();
    return val || null;
  }

  public set(account: ManagedSecretName, value: string): void {
    const clean = value.trim();
    if (!clean) throw new Error(`Secret '${account}' cannot be empty.`);
    const map = this.readAll();
    map[account] = clean;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(this.filePath, 0o600);
  }

  public delete(account: ManagedSecretName): void {
    const map = this.readAll();
    if (!(account in map)) return;
    delete map[account];
    fs.writeFileSync(this.filePath, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(this.filePath, 0o600);
  }

  private readAll(): Partial<Record<ManagedSecretName, string>> {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as Partial<Record<ManagedSecretName, string>>) : {};
    } catch {
      return {};
    }
  }
}

/**
 * Controlled Credential Broker inside `src/kernel/`:
 * - Reads/writes ONLY allowlisted managed secrets via macOS Keychain (or 0600 file store in tests/Linux).
 * - Never exposes raw secret values via status endpoints, logs, or Agent prompts.
 */
export class CredentialBroker {
  private readonly store: SecretStoreBackend;
  private readonly storeCache = new Map<ManagedSecretName, string | null>();

  constructor(
    private readonly env: Record<string, string | undefined> = process.env,
    options: { store?: SecretStoreBackend; dataDir?: string } = {}
  ) {
    if (options.store) {
      this.store = options.store;
    } else if (process.platform === "darwin") {
      this.store = new MacKeychainSecretStore();
    } else {
      this.store = new LocalFileSecretStore(options.dataDir ?? process.cwd());
    }
  }

  public getStoreKind(): "keychain" | "local_file" {
    return this.store.kind;
  }

  public getOpenAIApiKey(): string | null {
    return this.getSecret("OPENAI_API_KEY");
  }

  public getProviderApiKey(name: ProviderSecretName): string | null {
    return this.getSecret(name);
  }

  public getProviderSecretStatus(name: ProviderSecretName): CredentialLookupResult {
    return this.getSecretStatus(name);
  }

  public getTelegramBotToken(): string | null {
    return this.getSecret("TELEGRAM_BOT_TOKEN");
  }

  public getTelegramAllowedUserIds(): string[] {
    const raw = this.env.TELEGRAM_ALLOWED_USER_IDS ?? "";
    return raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  public setManagedSecret(name: ManagedSecretName, value: string): CredentialLookupResult {
    this.assertAllowedName(name);
    const clean = value.trim();
    this.store.set(name, clean);
    this.storeCache.set(name, clean);
    return this.getSecretStatus(name);
  }

  public deleteManagedSecret(name: ManagedSecretName): CredentialLookupResult {
    this.assertAllowedName(name);
    this.store.delete(name);
    this.storeCache.set(name, null);
    return this.getSecretStatus(name);
  }

  public getOpenAIStatus(): CredentialLookupResult {
    return this.getSecretStatus("OPENAI_API_KEY");
  }

  public getTelegramStatus(): CredentialLookupResult {
    return this.getSecretStatus("TELEGRAM_BOT_TOKEN");
  }

  public getSecretStatus(name: ManagedSecretName): CredentialLookupResult {
    this.assertAllowedName(name);
    const fromStore = this.readFromStoreCached(name);
    if (fromStore) {
      return {
        present: true,
        source: this.store.kind,
        maskedPreview: maskSecret(fromStore),
      };
    }
    const fromEnv = this.env[name]?.trim();
    if (fromEnv) {
      return {
        present: true,
        source: "env",
        maskedPreview: maskSecret(fromEnv),
      };
    }
    return { present: false, source: "none", maskedPreview: null };
  }

  private readFromStoreCached(name: ManagedSecretName): string | null {
    if (this.storeCache.has(name)) {
      return this.storeCache.get(name) ?? null;
    }
    const loaded = this.store.get(name);
    this.storeCache.set(name, loaded);
    return loaded;
  }

  private getSecret(name: ManagedSecretName): string | null {
    // Prefer user-saved in-app secret (Keychain / secure store), falling back to env
    const fromStore = this.readFromStoreCached(name);
    if (fromStore) return fromStore;

    const fromEnv = this.env[name]?.trim();
    if (fromEnv) return fromEnv;
    return null;
  }

  private assertAllowedName(name: ManagedSecretName): void {
    if (!MANAGED_SECRETS.has(name)) {
      throw new Error(`Unmanaged secret key rejected: ${name}`);
    }
  }
}
