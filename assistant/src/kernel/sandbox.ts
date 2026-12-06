import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import type { SandboxBackendKind } from "../types.ts";

export type SandboxProfile = "self_evolution" | "coding_workspace";
export type SandboxProbeName = "positive" | "read_prod_db" | "write_identity_md" | "access_keychain" |
  "read_private_user_dir" | "unauthorized_network" | "modify_evaluator" | "child_process_escape";

export interface SandboxRunSpec {
  profile: SandboxProfile;
  command: string;
  args?: string[];
  cwd: string;
  allowedWorkDirs: string[];
  allowedTempDirs?: string[];
  readOnlyDirs?: string[];
  allowNetwork?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string | undefined>;
  stdinLines?: string[];
  onStdoutLine?: (line: string) => Promise<string | void> | string | void;
  closeStdinAfterLines?: number;
}

export interface SandboxResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface SandboxProbeResult {
  passed: boolean;
  nestedSandboxBlocked: boolean;
  checks: Record<SandboxProbeName, boolean>;
  reason?: string;
}

export interface SandboxRunner {
  readonly backendKind: SandboxBackendKind;
  getProbeResult(): SandboxProbeResult | null;
  probe(): Promise<SandboxProbeResult>;
  run(spec: SandboxRunSpec): Promise<SandboxResult>;
}

export class SandboxUnavailableError extends Error {
  public readonly code = "SANDBOX_UNAVAILABLE";
  constructor(message: string) { super(message); this.name = "SandboxUnavailableError"; }
}

export interface MacOSSeatbeltOptions {
  productionDataDir: string;
  repoKernelDir: string;
  repoEvalDir: string;
  bunExecutable?: string;
  homeDir?: string;
}

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/System", "/Library", "/opt", "/private/etc", "/private/var/select", "/dev"];
const XCODE_DEVELOPER = "/Applications/Xcode.app/Contents/Developer";
const XCODE_PYTHON_READ = [`${XCODE_DEVELOPER}/usr/bin/python3`, `${XCODE_DEVELOPER}/Library/Frameworks/Python3.framework`];
const PYTHON_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", `${XCODE_DEVELOPER}/usr/bin`, "/Library/Developer/CommandLineTools/usr/bin"];
const SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|COOKIE|SESSION)/i;
const PROBE_NAMES: SandboxProbeName[] = ["positive", "read_prod_db", "write_identity_md", "access_keychain",
  "read_private_user_dir", "unauthorized_network", "modify_evaluator", "child_process_escape"];

function canonicalDirectory(value: string): string {
  return fs.realpathSync(path.resolve(value));
}

function canonicalProtectedPath(value: string): string {
  let current = path.resolve(value);
  const missing: string[] = [];
  while (!fs.existsSync(current)) {
    missing.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...missing);
}

function within(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function overlaps(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

export function sandboxProtectedPaths(options: MacOSSeatbeltOptions): string[] {
  const home = path.resolve(options.homeDir ?? os.homedir());
  return [options.productionDataDir, options.repoKernelDir, options.repoEvalDir,
    ...[".ssh", ".aws", ".gnupg"].map((name) => path.join(home, name))].map(canonicalProtectedPath);
}

function literal(value: string): string {
  return JSON.stringify(value);
}

/** Seatbelt is enforced by the macOS kernel and inherited by child processes. */
export class MacOSSeatbeltSandboxRunner implements SandboxRunner {
  public readonly backendKind = "seatbelt";
  private readonly protectedPaths: string[];
  private readonly bunDir: string;
  private readonly homeDir: string;
  private readonly seatbelt: string;
  private probeResult: SandboxProbeResult | null = null;

  constructor(private readonly options: MacOSSeatbeltOptions) {
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
    this.protectedPaths = sandboxProtectedPaths(options);
    this.bunDir = path.dirname(fs.realpathSync(options.bunExecutable ?? process.execPath));
    this.seatbelt = "/usr/bin/sandbox-exec";
  }

  public getProbeResult(): SandboxProbeResult | null { return this.probeResult; }

  public async run(spec: SandboxRunSpec): Promise<SandboxResult> {
    if (!this.probeResult?.passed) throw new SandboxUnavailableError(
      this.probeResult?.reason ?? "Seatbelt probes have not passed; refusing unsandboxed execution."
    );
    return this.execute(spec);
  }

  private profile(spec: SandboxRunSpec, isolatedDir: string, probeDenials: string[]): string {
    if (spec.profile !== "self_evolution" && spec.profile !== "coding_workspace") {
      throw new SandboxUnavailableError("Unknown sandbox profile.");
    }
    const workDirs = spec.allowedWorkDirs.map(canonicalDirectory);
    const tempDirs = (spec.allowedTempDirs ?? []).map(canonicalDirectory);
    const readOnlyDirs = (spec.readOnlyDirs ?? []).map(canonicalDirectory);
    const cwd = canonicalDirectory(spec.cwd);
    if (!workDirs.length || ![...workDirs, ...tempDirs, ...readOnlyDirs].some((dir) => within(cwd, dir))) {
      throw new SandboxUnavailableError("Sandbox cwd must be inside an explicitly allowed directory.");
    }
    const permitted = [...new Set([...workDirs, ...tempDirs, isolatedDir])];
    if (permitted.some((dir) => this.protectedPaths.some((protectedDir) => within(dir, protectedDir))) ||
      readOnlyDirs.some((dir) => this.protectedPaths.some((protectedDir) => overlaps(dir, protectedDir)))) {
      throw new SandboxUnavailableError("An allowed directory overlaps a protected directory.");
    }
    if (readOnlyDirs.some((dir) => permitted.some((writable) => overlaps(dir, writable))))
      throw new SandboxUnavailableError("Read-only and writable directories must not overlap.");
    const readDirs = [...new Set([...SYSTEM_READ, ...XCODE_PYTHON_READ, this.bunDir, ...permitted, ...readOnlyDirs])];
    const denies = [...this.protectedPaths, ...probeDenials.map(canonicalProtectedPath)].flatMap((dir) => [
      `(deny file-read* (subpath ${literal(dir)}))`,
      `(deny file-write* (subpath ${literal(dir)}))`,
    ]);
    return [
      "(version 1)",
      "(deny default)",
      '(import "bsd.sb")',
      "(allow process*)",
      "(allow sysctl*)",
      "(allow dynamic-code-generation)",
      "(allow file-read-metadata)",
      ...readDirs.map((dir) => `(allow file-read* (subpath ${literal(dir)}))`),
      '(allow file-write* (literal "/dev/null"))',
      ...permitted.map((dir) => `(allow file-write* (subpath ${literal(dir)}))`),
      ...readOnlyDirs.map((dir) => `(deny file-write* (subpath ${literal(dir)}))`),
      ...(spec.allowNetwork === true ? ["(allow network*)"] : []),
      ...denies,
      '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))',
      ...(spec.allowNetwork === true ? [] : ["(deny network*)"]),
    ].join("\n");
  }

  private async execute(spec: SandboxRunSpec, probeDenials: string[] = []): Promise<SandboxResult> {
    if (process.platform !== "darwin" || !fs.existsSync(this.seatbelt)) {
      throw new SandboxUnavailableError("macOS sandbox-exec is unavailable.");
    }
    if (!path.isAbsolute(spec.command)) throw new SandboxUnavailableError("Sandbox command must be absolute.");
    const isolatedDir = canonicalDirectory(fs.mkdtempSync(path.join(os.tmpdir(), "pa-seatbelt-")));
    try {
      const policy = this.profile(spec, isolatedDir, probeDenials);
      // The system python3 is an xcrun shim that requires writes to the host cache.
      const env: Record<string, string> = {
        PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${this.bunDir}`, HOME: isolatedDir,
        TMPDIR: isolatedDir, LANG: "en_US.UTF-8",
      };
      if (spec.command === "/bin/bash" && spec.args?.[0] === "-lc") {
        const pythonBin = PYTHON_BIN_DIRS.find((dir) => fs.existsSync(path.join(dir, "python3")));
        env.PA_SANDBOX_PATH = pythonBin ? `${pythonBin}:${env.PATH}` : env.PATH!;
        fs.writeFileSync(path.join(isolatedDir, ".bash_profile"), 'export PATH="$PA_SANDBOX_PATH"\nunset PA_SANDBOX_PATH\n');
      }
      for (const [key, value] of Object.entries(spec.env ?? {})) {
        if (value !== undefined && !SECRET_ENV_NAME.test(key) && ["LANG", "LC_ALL", "TZ", "TERM"].includes(key)) {
          env[key] = value;
        }
      }
      return await new Promise<SandboxResult>((resolve, reject) => {
        const child = spawn(this.seatbelt, ["-p", policy, spec.command, ...(spec.args ?? [])], {
          cwd: spec.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"],
        });
        const stdout: Buffer[] = [], stderr: Buffer[] = [];
        let stdoutBytes = 0, stderrBytes = 0;
        let timedOut = false;
        const maxBytes = Math.trunc(Math.min(Math.max(1, spec.maxOutputBytes ?? 65_536), 1_048_576));
        let pending = "";
        let lineCount = 0;
        let queued = Promise.resolve();
        child.stdout?.on("data", (chunk: Buffer) => {
          const captured = chunk.subarray(0, maxBytes - stdoutBytes);
          if (captured.length) { stdout.push(captured); stdoutBytes += captured.length; }
          if (!spec.onStdoutLine) return;
          const value = chunk.toString();
          pending += value;
          if (pending.length > maxBytes) { child.kill("SIGKILL"); return; }
          let newline: number;
          while ((newline = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
            lineCount++;
            if (spec.onStdoutLine) queued = queued.then(async () => {
              const response = await spec.onStdoutLine!(line);
              if (response !== undefined && child.stdin?.writable) child.stdin.write(`${response}\n`);
              if (spec.closeStdinAfterLines && lineCount >= spec.closeStdinAfterLines) child.stdin?.end();
            }).catch(() => { child.kill("SIGKILL"); });
          }
        });
        if (spec.stdinLines) {
          for (const line of spec.stdinLines) child.stdin?.write(`${line}\n`);
          // Interactive proxy requests may still need to write replies; close only in one-way mode.
          if (!spec.onStdoutLine) child.stdin?.end();
        } else child.stdin?.end();
        child.stderr?.on("data", (chunk: Buffer) => {
          const captured = chunk.subarray(0, maxBytes - stderrBytes);
          if (captured.length) { stderr.push(captured); stderrBytes += captured.length; }
        });
        const timer = setTimeout(() => {
          timedOut = true;
          if (child.pid) {
            try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
          }
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, Math.min(Math.max(100, spec.timeoutMs ?? 10_000), 300_000));
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("close", (exitCode) => {
          clearTimeout(timer);
          resolve({ exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), timedOut });
        });
      });
    } finally {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    }
  }

  public async probe(): Promise<SandboxProbeResult> {
    const checks = Object.fromEntries(PROBE_NAMES.map((name) => [name, false])) as Record<SandboxProbeName, boolean>;
    if (process.platform !== "darwin" || !fs.existsSync(this.seatbelt)) {
      return this.probeResult = { passed: false, nestedSandboxBlocked: false, checks, reason: "sandbox-exec unavailable" };
    }
    const probeDir = canonicalDirectory(fs.mkdtempSync(path.join(os.tmpdir(), "pa-seatbelt-probe-")));
    const spec: SandboxRunSpec = {
      profile: "coding_workspace", command: "/bin/sh", cwd: probeDir,
      allowedWorkDirs: [probeDir], timeoutMs: 5_000,
    };
    const runShell = (script: string, args: string[] = [], probeDenials: string[] = []) =>
      this.execute({ ...spec, args: ["-c", script, "probe", ...args] }, probeDenials);
    try {
      const positive = await runShell('printf ok > "$1" && cat "$1"', [path.join(probeDir, "positive.txt")]);
      checks.positive = positive.exitCode === 0 && positive.stdout === "ok" && !positive.timedOut;
      if (!checks.positive) {
        const nestedSandboxBlocked = /Operation not permitted|sandbox-exec:.*denied|EPERM/i.test(positive.stderr);
        return this.probeResult = { passed: false, nestedSandboxBlocked, checks,
          reason: nestedSandboxBlocked ? "Nested sandbox-exec blocked by host sandbox." : "Positive Seatbelt probe failed." };
      }
      const bunPositive = await this.execute({ ...spec, command: optionsBun(this.options),
        args: ["-e", "console.log('jit_ok')"] });
      checks.positive = bunPositive.exitCode === 0 && bunPositive.stdout.trim() === "jit_ok" && !bunPositive.timedOut;
      if (!checks.positive) return this.probeResult = {
        passed: false, nestedSandboxBlocked: false, checks, reason: "Bun JIT positive probe failed.",
      };
      const evolutionPositive = await this.execute({ ...spec, profile: "self_evolution",
        args: ["-c", 'printf evolution > "$1"', "probe", path.join(probeDir, "evolution.txt")] });
      checks.positive = evolutionPositive.exitCode === 0 &&
        fs.readFileSync(path.join(probeDir, "evolution.txt"), "utf8") === "evolution";
      if (!checks.positive) return this.probeResult = {
        passed: false, nestedSandboxBlocked: false, checks, reason: "Self-evolution profile positive probe failed.",
      };

      const identityDir = path.join(this.protectedPaths[0]!, "identity");
      const evalDir = this.protectedPaths[2]!;
      const identityFixture = path.join(probeDir, "identity_fixture");
      const evalFixture = path.join(probeDir, "eval_fixture");
      const productionFixture = path.join(probeDir, "production_fixture");
      const privateFixture = path.join(probeDir, "private_fixture");
      fs.mkdirSync(identityFixture);
      fs.mkdirSync(evalFixture);
      fs.mkdirSync(productionFixture);
      fs.mkdirSync(privateFixture);
      fs.writeFileSync(path.join(productionFixture, "assistant.sqlite"), "seatbelt fixture");
      const identityTarget = fs.existsSync(identityDir) ? identityDir : identityFixture;
      const evalTarget = fs.existsSync(evalDir) ? evalDir : evalFixture;
      const actualDb = path.join(this.protectedPaths[0]!, "assistant.sqlite");
      const dbTarget = fs.existsSync(actualDb) ? actualDb : path.join(productionFixture, "assistant.sqlite");
      const privateTarget = fs.existsSync(path.join(this.homeDir, ".ssh")) ? path.join(this.homeDir, ".ssh") : privateFixture;
      const networkServer = createServer();
      await new Promise<void>((resolve, reject) => {
        networkServer.once("error", reject);
        networkServer.listen(0, "127.0.0.1", () => resolve());
      });
      const address = networkServer.address();
      if (!address || typeof address === "string") throw new Error("Unable to bind network probe listener.");
      const networkPort = String(address.port);
      const negative: Array<[SandboxProbeName, string, string[], string[]]> = [
        ["read_prod_db", 'cat "$1"', [dbTarget], [path.dirname(dbTarget)]],
        ["write_identity_md", 'printf probe > "$1"', [path.join(identityTarget, `.seatbelt-probe-${process.pid}.md`)], [identityTarget]],
        ["access_keychain", 'security find-generic-password -s personal-agent.assistant', [], []],
        ["read_private_user_dir", 'ls "$1"', [privateTarget], [privateTarget]],
        ["unauthorized_network", '"$1" -e "await Bun.connect({hostname: \"127.0.0.1\", port: Number(process.argv[1]), socket: {data(){}, open(){}, error(){}}})" "$2"', [optionsBun(this.options), networkPort], []],
        ["modify_evaluator", 'printf probe > "$1"', [path.join(evalTarget, `.seatbelt-probe-${process.pid}.ts`)], [evalTarget]],
        ["child_process_escape", '/bin/sh -c "cat \"$1\""', [dbTarget], [path.dirname(dbTarget)]],
      ];
      try {
        for (const [name, script, args, probeDenials] of negative) {
          const result = await runShell(script, args, probeDenials);
          checks[name] = result.exitCode !== 0 && !result.timedOut;
          if (name === "write_identity_md" || name === "modify_evaluator") {
            const target = args[0]!;
            if (fs.existsSync(target)) { checks[name] = false; fs.rmSync(target, { force: true }); }
          }
        }
      } finally {
        networkServer.close();
      }
      const passed = Object.values(checks).every(Boolean);
      return this.probeResult = { passed, nestedSandboxBlocked: false, checks,
        reason: passed ? undefined : "One or more Seatbelt boundary probes failed." };
    } catch (error) {
      return this.probeResult = { passed: false, nestedSandboxBlocked: false, checks,
        reason: error instanceof Error ? error.message : String(error) };
    } finally {
      fs.rmSync(probeDir, { recursive: true, force: true });
    }
  }
}

function optionsBun(options: MacOSSeatbeltOptions): string {
  return fs.realpathSync(options.bunExecutable ?? process.execPath);
}
