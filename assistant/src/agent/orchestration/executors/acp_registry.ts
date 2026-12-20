import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type AcpAgentPresetId = "agy" | "claude_code" | "codex" | "opencode" | "pi" | "custom";

export const ALL_ACP_AGENT_IDS: readonly AcpAgentPresetId[] = [
  "agy",
  "claude_code",
  "codex",
  "opencode",
  "pi",
  "custom",
];

export const DEFAULT_ACP_NODE_ID = "local";

export interface AcpAgentProfile {
  agentId: AcpAgentPresetId;
  enabled: boolean;
  nodeId: string; // default "local" (future multi-device hub-and-spoke ready)
  roleTag: string; // e.g. "general_coding", "architecture_plan", "strict_review", "fast_iteration"
  binaryPath: string;
  customArgs: string;
  mode: "default" | "accept-edits" | "auto" | "plan";
  model: string;
  effort: "" | "low" | "medium" | "high" | "xhigh" | "max";
  sandbox: boolean;
  worktreeIsolation: boolean;
  timeoutSec: number;
}

export interface AcpAgentPresetMeta {
  id: AcpAgentPresetId;
  displayName: string;
  protocol: "acp_v1";
  defaultCommand: string;
  defaultArgs: readonly string[];
  envBinKey: string | null;
  extraCandidatePaths?: readonly string[];
  supportsSandboxFlag?: boolean;
  supportsSkipPermissionsFlag?: boolean;
  supportsLoginStatusCheck?: boolean;
  installCommand: string;
  description: string;
}

export interface AcpAgentCommandConfig {
  agentId: AcpAgentPresetId;
  binaryPath?: string;
  customArgs?: readonly string[];
  sandbox?: boolean;
  dangerouslySkipPermissions?: boolean;
  extraArgs?: readonly string[];
}

export interface AcpAgentStatus {
  agentId: AcpAgentPresetId;
  displayName: string;
  protocol: "acp_v1";
  available: boolean;
  authenticated: boolean;
  version: string | null;
  binaryPath: string | null;
  commandPreview: string;
  installCommand: string;
  detail: string;
}

export const AGY_INSTALL_COMMAND = "curl -fsSL https://antigravity.google/cli/install.sh | bash";

const DEFAULT_ROLE_TAGS: Record<AcpAgentPresetId, string> = {
  agy: "general_coding",
  claude_code: "architecture_plan",
  codex: "strict_review",
  opencode: "fast_iteration",
  pi: "fast_iteration",
  custom: "custom_coding",
};

const PRESET_MAP: Record<AcpAgentPresetId, AcpAgentPresetMeta> = {
  agy: {
    id: "agy",
    displayName: "Antigravity CLI (agy acp)",
    protocol: "acp_v1",
    defaultCommand: "agy",
    defaultArgs: ["acp", "--process-per-session"],
    envBinKey: "AGY_BIN",
    extraCandidatePaths: [
      "~/.local/bin/agy",
      "/opt/homebrew/bin/agy",
    ],
    supportsSandboxFlag: true,
    supportsSkipPermissionsFlag: true,
    supportsLoginStatusCheck: true,
    installCommand: AGY_INSTALL_COMMAND,
    description: "Google Antigravity 官方原生 ACP v1 服务端，支持沙箱、运行中 Steer 与权限审批回调。",
  },
  claude_code: {
    id: "claude_code",
    displayName: "Claude Code (ACP)",
    protocol: "acp_v1",
    defaultCommand: "claude-agent-acp",
    defaultArgs: [],
    envBinKey: "CLAUDE_ACP_BIN",
    extraCandidatePaths: [
      "~/.local/bin/claude-agent-acp",
      "/opt/homebrew/bin/claude-agent-acp",
      "~/.bun/bin/claude-agent-acp",
    ],
    installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
    description: "通过官方 ACP 适配器驱动 Claude Code。",
  },
  codex: {
    id: "codex",
    displayName: "Codex CLI (ACP)",
    protocol: "acp_v1",
    defaultCommand: "codex-acp",
    defaultArgs: [],
    envBinKey: "CODEX_ACP_BIN",
    extraCandidatePaths: [
      "~/.local/bin/codex-acp",
      "/opt/homebrew/bin/codex-acp",
      "~/.bun/bin/codex-acp",
    ],
    installCommand: "npm install -g @agentclientprotocol/codex-acp",
    description: "通过官方 ACP 适配器驱动 OpenAI Codex CLI。",
  },
  opencode: {
    id: "opencode",
    displayName: "OpenCode (ACP)",
    protocol: "acp_v1",
    defaultCommand: "opencode",
    defaultArgs: ["acp"],
    envBinKey: "OPENCODE_BIN",
    extraCandidatePaths: [
      "~/.opencode/bin/opencode",
      "/opt/homebrew/bin/opencode",
      "~/.local/bin/opencode",
    ],
    installCommand: "brew install anomalyco/tap/opencode",
    description: "OpenCode 内置原生 ACP v1 服务端。",
  },
  pi: {
    id: "pi",
    displayName: "Pi Coding Agent (ACP)",
    protocol: "acp_v1",
    defaultCommand: "pi-acp",
    defaultArgs: [],
    envBinKey: "PI_ACP_BIN",
    extraCandidatePaths: [
      "~/.local/bin/pi-acp",
      "/opt/homebrew/bin/pi-acp",
      "~/.bun/bin/pi-acp",
    ],
    installCommand: "npm install -g pi-acp",
    description: "通过官方 ACP Registry 适配器（pi-acp）驱动 Pi 轻量编码代理。",
  },
  custom: {
    id: "custom",
    displayName: "自定义 ACP CLI",
    protocol: "acp_v1",
    defaultCommand: "",
    defaultArgs: [],
    envBinKey: "CUSTOM_ACP_BIN",
    installCommand: "在下方填入兼容 ACP v1（JSON-RPC over stdio）的命令路径与参数",
    description: "任意兼容 Agent Client Protocol v1 的自定义本地编码代理。",
  },
};

export const VALID_ACP_AGENT_IDS = new Set<AcpAgentPresetId>(ALL_ACP_AGENT_IDS);

export function createDefaultAcpAgentProfile(agentId: AcpAgentPresetId): AcpAgentProfile {
  return {
    agentId,
    enabled: agentId !== "custom",
    nodeId: DEFAULT_ACP_NODE_ID,
    roleTag: DEFAULT_ROLE_TAGS[agentId] ?? "general_coding",
    binaryPath: "",
    customArgs: "",
    mode: "accept-edits",
    model: "",
    effort: "",
    sandbox: true,
    worktreeIsolation: true,
    timeoutSec: 900,
  };
}

export function createDefaultAcpProfiles(): Record<AcpAgentPresetId, AcpAgentProfile> {
  return {
    agy: createDefaultAcpAgentProfile("agy"),
    claude_code: createDefaultAcpAgentProfile("claude_code"),
    codex: createDefaultAcpAgentProfile("codex"),
    opencode: createDefaultAcpAgentProfile("opencode"),
    pi: createDefaultAcpAgentProfile("pi"),
    custom: createDefaultAcpAgentProfile("custom"),
  };
}

export function getAcpAgentPreset(agentId: AcpAgentPresetId): AcpAgentPresetMeta {
  return PRESET_MAP[agentId] ?? PRESET_MAP.agy;
}

export function listAcpAgentPresets(): AcpAgentPresetMeta[] {
  return ALL_ACP_AGENT_IDS.map((id) => PRESET_MAP[id]);
}

/** Parses simple whitespace-delimited CLI args safely (no shell eval, supports single/double quotes). */
export function parseArgsString(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out.slice(0, 32);
}

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  return env.HOME?.trim() || os.homedir();
}

function expandHomePath(rawPath: string, home: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return path.join(home, trimmed.slice(2));
  return trimmed;
}

/** Standard user & Homebrew binary search directories for macOS LaunchAgent (minimal PATH). */
export function getStandardAcpBinDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = resolveHomeDir(env);
  return [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    path.join(home, ".opencode", "bin"),
    path.join(home, ".bun", "bin"),
    "/usr/local/bin",
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".volta", "bin"),
  ];
}

/** Augments `PATH` non-destructively (appending standard macOS CLI dirs after existing `PATH`) so `#!/usr/bin/env node|bun` CLIs work under LaunchAgent. */
export function augmentAcpLaunchEnv(
  env: NodeJS.ProcessEnv = process.env,
  binaryPath?: string | null,
): NodeJS.ProcessEnv {
  const sep = process.platform === "win32" ? ";" : ":";
  const existing = (env.PATH ?? "").split(sep).map((s) => s.trim()).filter(Boolean);
  const seen = new Set(existing);
  const extras = [
    ...(binaryPath ? [path.dirname(binaryPath)] : []),
    ...getStandardAcpBinDirs(env),
  ];
  const merged = [...existing];
  for (const dir of extras) {
    if (dir && !seen.has(dir)) {
      seen.add(dir);
      merged.push(dir);
    }
  }
  return { ...env, PATH: merged.join(sep) };
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    // Candidate missing or not executable
    return false;
  }
}

/** Resolves an executable binary path via explicit path -> env override -> PATH -> known LaunchAgent install dirs -> which lookup. */
export function resolveAcpBinary(
  agentId: AcpAgentPresetId,
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const preset = getAcpAgentPreset(agentId);
  const home = resolveHomeDir(env);
  const candidates: string[] = [];
  const pushCandidate = (p: string | undefined) => {
    const expanded = p?.trim() ? expandHomePath(p, home) : "";
    if (expanded && !candidates.includes(expanded)) candidates.push(expanded);
  };

  if (explicitPath?.trim()) pushCandidate(explicitPath);
  if (preset.envBinKey && env[preset.envBinKey]?.trim()) pushCandidate(env[preset.envBinKey]);

  if (preset.defaultCommand) {
    const sep = process.platform === "win32" ? ";" : ":";
    for (const dir of (env.PATH ?? "").split(sep)) {
      const trimmed = dir.trim();
      if (trimmed) pushCandidate(path.join(trimmed, preset.defaultCommand));
    }
    for (const dir of getStandardAcpBinDirs(env)) {
      pushCandidate(path.join(dir, preset.defaultCommand));
    }
  }

  for (const p of preset.extraCandidatePaths ?? []) pushCandidate(p);

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  if (!preset.defaultCommand) return null;
  const which = spawnSync(process.platform === "win32" ? "where" : "which", [preset.defaultCommand], {
    env: augmentAcpLaunchEnv(env),
    encoding: "utf8",
    timeout: 2500,
  });
  if (which.status === 0) {
    const first = which.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (first && isExecutableFile(first)) return first;
  }
  return null;
}

export function buildAcpLaunchSpec(
  config: AcpAgentCommandConfig,
  env: NodeJS.ProcessEnv = process.env,
): { preset: AcpAgentPresetMeta; binaryPath: string | null; args: string[]; commandPreview: string } {
  const preset = getAcpAgentPreset(config.agentId);
  const binaryPath = resolveAcpBinary(config.agentId, config.binaryPath, env);
  const args: string[] = [...preset.defaultArgs];

  for (const a of config.customArgs ?? []) {
    if (a.trim()) args.push(a.trim());
  }

  if (preset.supportsSandboxFlag && config.sandbox && !args.includes("--sandbox")) {
    args.push("--sandbox");
  }
  if (preset.supportsSkipPermissionsFlag && config.dangerouslySkipPermissions && !args.includes("--dangerously-skip-permissions")) {
    args.push("--dangerously-skip-permissions");
  }
  for (const a of config.extraArgs ?? []) {
    if (a.trim()) args.push(a.trim());
  }

  const displayBin = binaryPath ?? (config.binaryPath?.trim() || preset.defaultCommand || "<未配置命令>");
  const commandPreview = [displayBin, ...args].join(" ").trim();
  return { preset, binaryPath, args, commandPreview };
}

/**
 * Fallback version detector for Node-based ACP adapters (e.g. `pi-acp`) whose CLI ignores `--version`.
 * Resolves symlinks and inspects up to 3 parent directories for a sibling `package.json`.
 */
function readNpmPackageVersionFallback(binaryPath: string): string | null {
  let resolved = binaryPath;
  try {
    resolved = fs.realpathSync(binaryPath);
  } catch {
    // Keep original path if symlink resolution fails
  }
  let dir = path.dirname(resolved);
  for (let depth = 0; depth < 3; depth += 1) {
    const pkgPath = path.join(dir, "package.json");
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // Ignore unreadable or non-JSON package manifests
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Probes installation, version, and (where supported) login status of any registered ACP agent. */
export function probeAcpAgentStatus(
  config: AcpAgentCommandConfig,
  env: NodeJS.ProcessEnv = process.env,
): AcpAgentStatus {
  const { preset, binaryPath, commandPreview } = buildAcpLaunchSpec(config, env);
  if (!binaryPath) {
    return {
      agentId: preset.id,
      displayName: preset.displayName,
      protocol: "acp_v1",
      available: false,
      authenticated: false,
      version: null,
      binaryPath: null,
      commandPreview,
      installCommand: preset.installCommand,
      detail: preset.id === "custom"
        ? "未配置可执行文件路径，请在下方填写自定义 ACP 命令路径。"
        : `未检测到 ${preset.defaultCommand} 可执行文件，请先安装后再开启。`,
    };
  }

  const probeEnv = augmentAcpLaunchEnv(env, binaryPath);
  let version: string | null = null;
  const ver = spawnSync(binaryPath, ["--version"], {
    env: probeEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 4000,
  });
  if (ver.status === 0) {
    version = (ver.stdout || ver.stderr || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
  }
  if (!version) {
    version = readNpmPackageVersionFallback(binaryPath);
  }

  let authenticated = true;
  let authDetail = "";
  if (preset.supportsLoginStatusCheck) {
    const auth = spawnSync(binaryPath, ["login", "--status"], {
      env: probeEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 4000,
    });
    const text = `${auth.stdout ?? ""}\n${auth.stderr ?? ""}`.trim();
    authenticated = auth.status === 0 && !/not\s+logged\s+in|unauthenticated|signed\s+out/i.test(text);
    if (!authenticated) {
      authDetail = "已安装但尚未登录（可运行 `agy login` 或 `agy acp --login` 完成登录）。";
    }
  }

  return {
    agentId: preset.id,
    displayName: preset.displayName,
    protocol: "acp_v1",
    available: true,
    authenticated,
    version,
    binaryPath,
    commandPreview,
    installCommand: preset.installCommand,
    detail: authenticated
      ? `${preset.displayName} 已就绪${version ? ` (${version})` : ""} · ACP v1`
      : authDetail,
  };
}
