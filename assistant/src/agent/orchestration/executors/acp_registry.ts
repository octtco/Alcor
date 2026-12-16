import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type AcpAgentPresetId = "agy" | "claude_code" | "codex" | "opencode" | "custom";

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

const PRESET_MAP: Record<AcpAgentPresetId, AcpAgentPresetMeta> = {
  agy: {
    id: "agy",
    displayName: "Antigravity CLI (agy acp)",
    protocol: "acp_v1",
    defaultCommand: "agy",
    defaultArgs: ["acp", "--process-per-session"],
    envBinKey: "AGY_BIN",
    extraCandidatePaths: [path.join(os.homedir(), ".local", "bin", "agy")],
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
    installCommand: "brew install anomalyco/tap/opencode",
    description: "OpenCode 内置原生 ACP v1 服务端。",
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

export const VALID_ACP_AGENT_IDS = new Set<AcpAgentPresetId>(["agy", "claude_code", "codex", "opencode", "custom"]);

export function getAcpAgentPreset(agentId: AcpAgentPresetId): AcpAgentPresetMeta {
  return PRESET_MAP[agentId] ?? PRESET_MAP.agy;
}

export function listAcpAgentPresets(): AcpAgentPresetMeta[] {
  return [PRESET_MAP.agy, PRESET_MAP.claude_code, PRESET_MAP.codex, PRESET_MAP.opencode, PRESET_MAP.custom];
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

/** Resolves an executable binary path via explicit path -> env override -> known install paths -> PATH lookup. */
export function resolveAcpBinary(
  agentId: AcpAgentPresetId,
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const preset = getAcpAgentPreset(agentId);
  const candidates: string[] = [];
  if (explicitPath?.trim()) candidates.push(explicitPath.trim());
  if (preset.envBinKey && env[preset.envBinKey]?.trim()) candidates.push(env[preset.envBinKey]!.trim());
  for (const p of preset.extraCandidatePaths ?? []) candidates.push(p);

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* try next candidate */ }
  }

  if (!preset.defaultCommand) return null;
  const which = spawnSync(process.platform === "win32" ? "where" : "which", [preset.defaultCommand], {
    env,
    encoding: "utf8",
    timeout: 2500,
  });
  if (which.status === 0) {
    const first = which.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (first) return first;
  }
  return null;
}

export function buildAcpLaunchSpec(
  config: AcpAgentCommandConfig,
  env: NodeJS.ProcessEnv = process.env,
): { preset: AcpAgentPresetMeta; binaryPath: string | null; args: string[]; commandPreview: string } {
  const preset = getAcpAgentPreset(config.agentId);
  const binaryPath = resolveAcpBinary(config.agentId, config.binaryPath, env);
  const args: string[] = config.agentId === "custom"
    ? [...(config.customArgs ?? [])]
    : [...preset.defaultArgs];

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

  let version: string | null = null;
  const ver = spawnSync(binaryPath, ["--version"], { env, encoding: "utf8", timeout: 4000 });
  if (ver.status === 0) {
    version = (ver.stdout || ver.stderr || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
  }

  let authenticated = true;
  let authDetail = "";
  if (preset.supportsLoginStatusCheck) {
    const auth = spawnSync(binaryPath, ["login", "--status"], { env, encoding: "utf8", timeout: 4000 });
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
