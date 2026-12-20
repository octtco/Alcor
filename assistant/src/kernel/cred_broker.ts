import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ProviderSecretName = "OPENAI_API_KEY" | "GEMINI_API_KEY" | "ANTHROPIC_API_KEY" | "CUSTOM_RELAY_API_KEY";
export type ManagedSecretName = ProviderSecretName | "BARK_DEVICE_KEY";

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
  "OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "CUSTOM_RELAY_API_KEY", "BARK_DEVICE_KEY",
]);

export function maskSecret(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.length <= 10 ? "••••••••" : `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/** macOS Keychain backend using `security -i` stdin writes so secrets never appear in process argv. */
export class MacKeychainSecretStore implements SecretStoreBackend {
  public readonly kind = "keychain" as const;

  public get(account: ManagedSecretName): string | null {
    try {
      const p = Bun.spawnSync(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], { stdout: "pipe", stderr: "pipe" });
      return p.exitCode === 0 ? new TextDecoder().decode(p.stdout).trim() || null : null;
    } catch { return null; }
  }

  public set(account: ManagedSecretName, value: string): void {
    const clean = value.trim();
    if (!clean) throw new Error(`Secret '${account}' cannot be empty.`);
    const escaped = clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r|\n/g, "");
    const proc = Bun.spawnSync(["security", "-i"], {
      stdin: new TextEncoder().encode(`add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${account}" -w "${escaped}"\n`),
      stdout: "pipe", stderr: "pipe",
    });
    if (proc.exitCode !== 0) throw new Error(`Failed to store '${account}' in macOS Keychain: ${new TextDecoder().decode(proc.stderr).trim() || `exit ${proc.exitCode}`}`);
    // `security -i` can exit 0 even if an interactive subcommand failed, so verify persistence directly.
    if (this.get(account) !== clean) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      throw new Error(`macOS Keychain did not persist '${account}'.${stderr ? ` Details: ${stderr}` : ""}`);
    }
  }

  public delete(account: ManagedSecretName): void {
    Bun.spawnSync(["security", "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], { stdout: "pipe", stderr: "pipe" });
  }
}

/** Mode-0600 local secret file backend (used on non-macOS hosts and isolated tests). */
export class LocalFileSecretStore implements SecretStoreBackend {
  public readonly kind = "local_file" as const;
  private readonly filePath: string;
  constructor(dataDir: string) { this.filePath = path.join(path.resolve(dataDir), ".secrets.local.json"); }
  public get(account: ManagedSecretName): string | null { return this.readAll()[account]?.trim() || null; }
  public set(account: ManagedSecretName, value: string): void {
    const clean = value.trim();
    if (!clean) throw new Error(`Secret '${account}' cannot be empty.`);
    const map = this.readAll();
    map[account] = clean;
    this.writeAll(map);
  }
  public delete(account: ManagedSecretName): void {
    const map = this.readAll();
    if (!(account in map)) return;
    delete map[account];
    this.writeAll(map);
  }
  private writeAll(map: Partial<Record<ManagedSecretName, string>>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(this.filePath, 0o600);
  }
  private readAll(): Partial<Record<ManagedSecretName, string>> {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const p = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return p && typeof p === "object" ? (p as Partial<Record<ManagedSecretName, string>>) : {};
    } catch { return {}; }
  }
}

/** Allowlisted secret broker: never exposes raw keys via status responses or agent prompts. */
export class CredentialBroker {
  private readonly store: SecretStoreBackend;
  private readonly storeCache = new Map<ManagedSecretName, string | null>();

  constructor(
    private readonly env: Record<string, string | undefined> = process.env,
    options: { store?: SecretStoreBackend; dataDir?: string } = {}
  ) {
    const disableKeychain = env.ASSISTANT_DISABLE_KEYCHAIN === "1"
      || process.env.ASSISTANT_DISABLE_KEYCHAIN === "1"
      || env.NODE_ENV === "test"
      || process.env.NODE_ENV === "test"
      || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(process.argv[1] ?? "");
    const fallbackDir = options.dataDir
      ?? (disableKeychain ? path.join(os.tmpdir(), `personal-agent-test-secrets-${process.pid}`) : process.cwd());
    this.store = options.store
      ?? (process.platform === "darwin" && !disableKeychain
        ? new MacKeychainSecretStore()
        : new LocalFileSecretStore(fallbackDir));
  }

  public getStoreKind(): "keychain" | "local_file" { return this.store.kind; }
  public getOpenAIApiKey(): string | null { return this.getSecret("OPENAI_API_KEY"); }
  public getOpenAIStatus(): CredentialLookupResult { return this.getSecretStatus("OPENAI_API_KEY"); }
  public getProviderApiKey(name: ProviderSecretName): string | null {
    this.assertProviderName(name);
    return this.getSecret(name);
  }
  public getProviderSecretStatus(name: ProviderSecretName): CredentialLookupResult {
    this.assertProviderName(name);
    return this.getSecretStatus(name);
  }

  public getManagedSecret(name: ManagedSecretName): string | null {
    this.assertAllowedName(name);
    return this.getSecret(name);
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

  public getSecretStatus(name: ManagedSecretName): CredentialLookupResult {
    this.assertAllowedName(name);
    const fromStore = this.readFromStoreCached(name);
    if (fromStore) return { present: true, source: this.store.kind, maskedPreview: maskSecret(fromStore) };
    const fromEnv = this.env[name]?.trim();
    if (fromEnv) return { present: true, source: "env", maskedPreview: maskSecret(fromEnv) };
    return { present: false, source: "none", maskedPreview: null };
  }

  private readFromStoreCached(name: ManagedSecretName): string | null {
    if (this.storeCache.has(name)) return this.storeCache.get(name) ?? null;
    const loaded = this.store.get(name);
    this.storeCache.set(name, loaded);
    return loaded;
  }

  private getSecret(name: ManagedSecretName): string | null {
    return this.readFromStoreCached(name) || this.env[name]?.trim() || null;
  }

  private assertProviderName(name: ManagedSecretName): void {
    this.assertAllowedName(name);
    if (name === "BARK_DEVICE_KEY") throw new Error("Not a provider secret.");
  }

  private assertAllowedName(name: ManagedSecretName): void {
    if (!MANAGED_SECRETS.has(name)) throw new Error(`Unmanaged secret key rejected: ${name}`);
  }
}
