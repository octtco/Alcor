import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REDACTION_VERSION } from "./redaction.ts";

export interface RuntimeFingerprintInput {
  repoRoot?: string;
  appVersion?: string;
  schemaVersion: string;
  promptProtocolHash?: string;
  contextPolicyHash?: string;
  memoryRankingHash?: string;
  routerPolicyHash?: string;
  learningProtocolHash?: string;
  modelSlots?: Record<string, {
    provider: string;
    model: string;
    scope: string;
    reasoningEffort?: string;
    inherited?: boolean;
  }>;
  acpAgents?: Record<string, {
    codingExecutor?: string;
    agentId: string;
    mode?: string;
    sandbox?: boolean;
    worktreeIsolation?: boolean;
    version?: string | null;
    protocol?: string | null;
  }>;
  featureFlags?: Record<string, string | number | boolean | null>;
}

export interface RuntimeFingerprintRecord {
  fingerprintId: string;
  fullHash: string;
  gitSha: string;
  dirtyTree: boolean;
  appVersion: string;
  bunVersion: string;
  schemaVersion: string;
  promptProtocolHash: string;
  contextPolicyHash: string;
  memoryRankingHash: string;
  routerPolicyHash: string;
  learningProtocolHash: string;
  modelSlotsJson: string;
  acpAgentsJson: string;
  featureFlagsHash: string;
  redactionVersion: number;
  createdAt: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

let cachedGitInfo: { repoRoot: string; gitSha: string; dirtyTree: boolean } | null = null;

function readGitMetadata(repoRoot?: string): { gitSha: string; dirtyTree: boolean } {
  const root = repoRoot ?? path.resolve(import.meta.dir, "../../../..");
  if (cachedGitInfo && cachedGitInfo.repoRoot === root) {
    return { gitSha: cachedGitInfo.gitSha, dirtyTree: cachedGitInfo.dirtyTree };
  }
  try {
    const gitSha = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || "unknown";
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: root,
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const dirtyTree = status.length > 0;
    cachedGitInfo = { repoRoot: root, gitSha, dirtyTree };
    return { gitSha, dirtyTree };
  } catch {
    return { gitSha: "unknown", dirtyTree: false };
  }
}

let cachedAppVersion: string | null = null;

function readAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const pkgPath = path.resolve(import.meta.dir, "../../../package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    cachedAppVersion = typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.1.0";
  } catch {
    cachedAppVersion = "0.1.0";
  }
  return cachedAppVersion;
}

/**
 * Computes a deterministic, secret-free runtime fingerprint (Spec V1.1 §3.2).
 * Excludes API keys, tokens, prompt plaintext, absolute paths, session/device IDs, and timestamps.
 */
export function computeRuntimeFingerprint(input: RuntimeFingerprintInput): RuntimeFingerprintRecord {
  const { gitSha, dirtyTree } = readGitMetadata(input.repoRoot);
  const appVersion = input.appVersion ?? readAppVersion();
  const bunVersion = typeof Bun !== "undefined" && typeof Bun.version === "string" ? Bun.version : process.version;
  const promptProtocolHash = input.promptProtocolHash ?? sha256Hex("prompt_protocol:v1");
  const contextPolicyHash = input.contextPolicyHash ?? sha256Hex("context_policy:v1.3_3a_hysteresis");
  const memoryRankingHash = input.memoryRankingHash ?? sha256Hex("memory_ranking:v1.3_fts_lexical");
  const routerPolicyHash = input.routerPolicyHash ?? sha256Hex("router_policy:v1.3_companion_acp");
  const learningProtocolHash = input.learningProtocolHash ?? sha256Hex("learning_protocol:v1.3_llm_proposal");
  const modelSlotsJson = stableJson(input.modelSlots ?? {});
  const acpAgentsJson = stableJson(input.acpAgents ?? {});
  const featureFlagsHash = sha256Hex(stableJson(input.featureFlags ?? {}));

  const canonical = stableJson({
    gitSha,
    dirtyTree,
    appVersion,
    bunVersion,
    schemaVersion: input.schemaVersion,
    promptProtocolHash,
    contextPolicyHash,
    memoryRankingHash,
    routerPolicyHash,
    learningProtocolHash,
    modelSlotsJson,
    acpAgentsJson,
    featureFlagsHash,
    redactionVersion: REDACTION_VERSION,
  });

  const fullHash = sha256Hex(canonical);
  const fingerprintId = fullHash.slice(0, 32);

  return {
    fingerprintId,
    fullHash,
    gitSha,
    dirtyTree,
    appVersion,
    bunVersion,
    schemaVersion: input.schemaVersion,
    promptProtocolHash,
    contextPolicyHash,
    memoryRankingHash,
    routerPolicyHash,
    learningProtocolHash,
    modelSlotsJson,
    acpAgentsJson,
    featureFlagsHash,
    redactionVersion: REDACTION_VERSION,
    createdAt: new Date().toISOString(),
  };
}
