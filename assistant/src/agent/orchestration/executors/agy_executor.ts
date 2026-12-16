import { spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSanitizedChildEnv, cleanupWorktreeIsolation, inspectWorktreeChanges, prepareWorktreeIsolation,
  spawnManagedProcess, terminateProcessGroup, type WorktreeHandle,
} from "../../../kernel/process_control.ts";
import type { BudgetCapMode, ExecutorCapabilities, ToolExecutionRecord } from "../../../types.ts";
import type { ExternalExecutorUsage, TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../../extensions/types.ts";

export type AgyExecutionMode = "default" | "accept-edits" | "auto" | "plan";
export type AgyEffortLevel = "" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AgyExecutorConfig {
  binaryPath?: string;
  mode?: AgyExecutionMode;
  model?: string;
  effort?: AgyEffortLevel;
  agent?: string;
  sandbox?: boolean;
  worktreeIsolation?: boolean;
  timeoutSec?: number;
  dangerouslySkipPermissions?: boolean;
  defaultCwd?: string;
  worktreesBaseDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface AgyExecutorStatus {
  executor: "agy_cli";
  available: boolean;
  authenticated: boolean;
  version: string | null;
  binaryPath: string | null;
  installCommand: string;
  detail: string;
}

interface AgyRawUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

interface AgyStreamLine {
  event?: string;
  conversation_id?: string;
  init?: { cwd?: string; tools?: string[]; permission_mode?: string; model?: string; agent?: string };
  step_update?: {
    conversation_id?: string;
    step_index?: number;
    state?: string;
    step_type?: string;
    tool_name?: string;
    text_delta?: string;
    duration_seconds?: number;
    usage?: AgyRawUsage;
    tool_info?: {
      name?: string;
      parameters?: Record<string, unknown>;
      output?: unknown;
      error?: { type?: string; message?: string };
    };
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
    duration_seconds?: number;
    num_turns?: number;
    usage?: AgyRawUsage;
  };
}

export const AGY_INSTALL_COMMAND = "curl -fsSL https://antigravity.google/cli/install.sh | bash";

function normalizeUsage(raw?: AgyRawUsage): ExternalExecutorUsage | undefined {
  if (!raw) return undefined;
  return {
    inputTokens: Number(raw.input_tokens ?? 0),
    outputTokens: Number(raw.output_tokens ?? 0),
    thinkingTokens: Number(raw.thinking_tokens ?? 0),
    cacheReadTokens: Number(raw.cache_read_tokens ?? 0),
    totalTokens: Number(raw.total_tokens ?? 0),
  };
}

/**
 * Resolves the Antigravity CLI (`agy`) executable path:
 * 1) explicit config `binaryPath`
 * 2) `AGY_BIN` env variable
 * 3) `~/.local/bin/agy` (official installer default on macOS/Linux)
 * 4) `agy` on `PATH`
 */
export function resolveAgyBinary(explicitPath?: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    explicitPath?.trim(),
    env.AGY_BIN?.trim(),
    path.join(os.homedir(), ".local", "bin", "agy"),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* try next candidate */ }
  }

  const which = spawnSync(process.platform === "win32" ? "where" : "which", ["agy"], {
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

/**
 * Phase 2 External Coding Agent Adapter for Google Antigravity CLI (`agy`).
 *
 * Protocol: official headless NDJSON streaming (`agy --input-format stream-json --output-format stream-json`)
 * with:
 * - `budgetCapMode: "observable"` (bills to user's Antigravity plan/credits; refuses strict `hard_cap` tasks per C08)
 * - `V06` sanitized child environment (never leaks Mori provider/Bark/API tokens) & legacy `restricted` egress guard
 * - Detached POSIX process-group kill (`terminateProcessGroup`) on cancel/timeout (zero orphan processes per C06)
 * - Optional Git Worktree isolation (`prepareWorktreeIsolation`) so dirty user repos are never touched or rewound
 * - `--conversation <id>` seamless session resume across Mori pauses/updates
 */
export class AgyExecutor implements TaskExecutor {
  public readonly name = "agy_cli";
  public readonly budgetCapMode: BudgetCapMode = "observable";
  public readonly capabilities: ExecutorCapabilities = {
    supportsSteer: false,
    supportsFollowUp: true,
    supportsWorktreeIsolation: true,
    supportsReadOnlyMcp: false,
  };

  private readonly activeProcs = new Map<string, { child: ChildProcess; aborted: boolean }>();
  private config: AgyExecutorConfig;

  constructor(config: AgyExecutorConfig = {}) {
    this.config = { ...config };
  }

  public updateConfig(patch: Partial<AgyExecutorConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  public getConfig(): AgyExecutorConfig {
    return { ...this.config };
  }

  /** Non-blocking availability + authentication probe (`agy --version` & `agy login --status`). */
  public checkStatus(): AgyExecutorStatus {
    const env = buildSanitizedChildEnv({ baseEnv: this.config.env ?? process.env });
    const bin = resolveAgyBinary(this.config.binaryPath, this.config.env ?? process.env);
    if (!bin) {
      return {
        executor: "agy_cli",
        available: false,
        authenticated: false,
        version: null,
        binaryPath: null,
        installCommand: AGY_INSTALL_COMMAND,
        detail: "未检测到 Antigravity CLI (`agy`)，请先运行官方安装脚本安装并登录。",
      };
    }

    const ver = spawnSync(bin, ["--version"], { env, encoding: "utf8", timeout: 4000 });
    const versionText = (ver.stdout || ver.stderr || "").trim().split(/\r?\n/)[0] || null;
    if (ver.error || ver.status !== 0) {
      return {
        executor: "agy_cli",
        available: false,
        authenticated: false,
        version: versionText,
        binaryPath: bin,
        installCommand: AGY_INSTALL_COMMAND,
        detail: `无法执行 agy (${ver.error?.message ?? `exit ${ver.status}`})。`,
      };
    }

    // `agy login --status` exits 0 if signed in, 1 if not authenticated (official docs).
    const auth = spawnSync(bin, ["login", "--status"], { env, encoding: "utf8", timeout: 5000 });
    const authenticated = auth.status === 0;
    return {
      executor: "agy_cli",
      available: true,
      authenticated,
      version: versionText,
      binaryPath: bin,
      installCommand: AGY_INSTALL_COMMAND,
      detail: authenticated
        ? `Antigravity CLI 已就绪（${versionText ?? "agy"}，已登录本地账号）。`
        : `已检测到 ${versionText ?? "agy"}，但尚未登录；请在终端运行 \`agy login\`（可复用本地 Antigravity App 登录态）。`,
    };
  }

  public buildCliArgs(request: TaskExecutionRequest): string[] {
    const args = [
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--disable-slash-commands",
    ];
    const mode = this.config.mode ?? "auto";
    if (mode && mode !== "default") args.push("--mode", mode);
    if (this.config.model?.trim()) args.push("--model", this.config.model.trim());
    if (this.config.effort?.trim()) args.push("--effort", this.config.effort.trim());
    if (this.config.agent?.trim()) args.push("--agent", this.config.agent.trim());
    if (this.config.sandbox !== false) args.push("--sandbox");
    if (request.externalConversationId?.trim()) args.push("--conversation", request.externalConversationId.trim());
    const timeoutSec = Math.max(30, Math.min(3600, Math.floor(this.config.timeoutSec ?? 900)));
    args.push("--print-timeout", `${timeoutSec}s`);
    if (this.config.dangerouslySkipPermissions === true) args.push("--dangerously-skip-permissions");
    return args;
  }

  public cancel(sessionId: string): boolean {
    const active = this.activeProcs.get(sessionId);
    if (!active) return false;
    active.aborted = true;
    void terminateProcessGroup(active.child, 1500);
    return true;
  }

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    // C08: Hard USD budget tasks MUST NOT silently dispatch to an observable-only external quota executor.
    if (request.requireHardBudgetCap) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: "该任务要求硬性美元预算上限（hard_cap），而 Antigravity CLI (`agy_cli`) 为 observable 额度计费模式，已拒绝执行。",
      };
    }

    // V05/V06: Never forward legacy restricted data to external CLI unless explicitly authorized.
    if (request.dataClass === "restricted" && request.allowRestrictedModelEgress !== true) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: "该任务包含历史受限数据（restricted），未显式授权前禁止发送给外部 Antigravity CLI。",
      };
    }

    const bin = resolveAgyBinary(this.config.binaryPath, this.config.env ?? process.env);
    if (!bin) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: `未找到 Antigravity CLI (\`agy\`)。请先执行 \`${AGY_INSTALL_COMMAND}\` 安装并运行 \`agy login\`。`,
      };
    }

    const baseCwd = path.resolve(request.cwd ?? this.config.defaultCwd ?? process.cwd());
    let worktree: WorktreeHandle | null = null;
    let execCwd = baseCwd;
    if (this.config.worktreeIsolation !== false && this.config.worktreesBaseDir) {
      worktree = prepareWorktreeIsolation({
        targetDir: baseCwd,
        worktreesBaseDir: this.config.worktreesBaseDir,
        label: `${request.workSession.id}-${request.attemptId ?? "run"}`,
      });
      if (worktree.isolated) execCwd = worktree.worktreePath;
    }

    const cliArgs = this.buildCliArgs(request);
    const childEnv = buildSanitizedChildEnv({ baseEnv: this.config.env ?? process.env });
    const child = spawnManagedProcess(bin, cliArgs, { cwd: execCwd, env: childEnv });
    const entry = { child, aborted: false };
    this.activeProcs.set(request.workSession.id, entry);

    const timeoutMs = Math.max(10_000, Math.min(3_600_000, Math.floor((this.config.timeoutSec ?? 900) * 1000) + 10_000));
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      entry.aborted = true;
      void terminateProcessGroup(child, 1500);
    }, timeoutMs);

    const toolExecutions: ToolExecutionRecord[] = [];
    let conversationId: string | null = request.externalConversationId ?? null;
    let streamedText = "";
    let finalResponse: string | null = null;
    let terminalStatus: string | null = null;
    let terminalError: string | null = null;
    let externalUsage: ExternalExecutorUsage | undefined;
    let stderrChunks = "";
    let stdoutBuffer = "";

    const handleNdjsonLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      let parsed: AgyStreamLine;
      try { parsed = JSON.parse(line) as AgyStreamLine; } catch { return; }

      if (parsed.event === "init") {
        if (parsed.conversation_id) conversationId = parsed.conversation_id;
        request.onProgress?.({ conversationId: conversationId ?? undefined, stepState: "init" });
        return;
      }

      if (parsed.event === "step_update" && parsed.step_update) {
        const step = parsed.step_update;
        if (step.conversation_id) conversationId = step.conversation_id;
        if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
          streamedText += step.text_delta;
          request.onProgress?.({ textDelta: step.text_delta, stepState: step.state, conversationId: conversationId ?? undefined });
        }
        if (step.usage) externalUsage = normalizeUsage(step.usage);
        if (step.step_type === "tool" && step.state === "DONE") {
          const toolName = step.tool_info?.name ?? step.tool_name ?? "agy_tool";
          const args = step.tool_info?.parameters ?? {};
          const now = new Date().toISOString();
          const hasError = Boolean(step.tool_info?.error);
          toolExecutions.push({
            id: `agy_step_${step.step_index ?? toolExecutions.length}_${crypto.randomUUID().slice(0, 6)}`,
            sessionId: request.workSession.id,
            messageId: null,
            toolName: `agy:${toolName}`,
            args,
            argsHash: crypto.createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16),
            idempotencyKey: null,
            permissionMode: "scoped",
            status: hasError ? "failed" : "completed",
            sideEffect: ["run_command", "write_to_file", "edit_file", "delete_file"].includes(toolName),
            dataClass: request.dataClass,
            result: step.tool_info?.output ?? null,
            errorText: step.tool_info?.error?.message ?? null,
            createdAt: now,
            updatedAt: now,
          });
          request.onProgress?.({ toolName, stepState: "DONE", conversationId: conversationId ?? undefined });
        }
        return;
      }

      if (parsed.event === "result" && parsed.result) {
        const res = parsed.result;
        if (res.conversation_id) conversationId = res.conversation_id;
        terminalStatus = res.status ?? null;
        if (typeof res.response === "string") finalResponse = res.response;
        if (typeof res.error === "string" && res.error.trim()) terminalError = res.error.trim();
        if (res.usage) externalUsage = normalizeUsage(res.usage);
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutBuffer += String(chunk);
      let idx: number;
      while ((idx = stdoutBuffer.indexOf("\n")) >= 0) {
        const line = stdoutBuffer.slice(0, idx);
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        handleNdjsonLine(line);
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrChunks.length < 8000) stderrChunks += String(chunk);
    });

    // Feed prompt using official `--input-format stream-json` NDJSON envelope and close stdin for clean exit.
    const inputPayload = `${JSON.stringify({ event: "user", message: { content: request.prompt } })}\n`;
    try {
      child.stdin?.write(inputPayload, "utf8");
      child.stdin?.end();
    } catch { /* process may have exited immediately */ }

    const exitInfo = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; spawnErr?: Error }>((resolve) => {
      child.once("error", (spawnErr) => resolve({ code: null, signal: null, spawnErr }));
      child.once("close", (code, signal) => resolve({ code, signal }));
    });

    clearTimeout(timeoutTimer);
    this.activeProcs.delete(request.workSession.id);
    if (stdoutBuffer.trim()) handleNdjsonLine(stdoutBuffer);

    // Inspect & preserve modified worktree (or clean up untouched worktree automatically).
    let changedFiles: string[] | undefined;
    let preservedWorktreePath: string | null = null;
    if (worktree?.isolated) {
      const wtSummary = inspectWorktreeChanges(worktree);
      changedFiles = wtSummary.changedFiles;
      if (wtSummary.hasChanges) {
        preservedWorktreePath = worktree.worktreePath;
      } else {
        cleanupWorktreeIsolation(worktree);
      }
    }

    const baseOutput = (finalResponse ?? streamedText).trim();
    const worktreeNote = preservedWorktreePath && changedFiles?.length
      ? `\n\n---\n**隔离工作树改动（${changedFiles.length} 个文件）**\n路径：\`${preservedWorktreePath}\`\n${changedFiles.slice(0, 20).map((f) => `- \`${f}\``).join("\n")}`
      : "";
    const outputText = baseOutput ? `${baseOutput}${worktreeNote}` : worktreeNote.trim();

    if (exitInfo.spawnErr) {
      return {
        outputText,
        toolExecutions,
        aborted: entry.aborted,
        error: `启动 Antigravity CLI 失败：${exitInfo.spawnErr.message}`,
        externalConversationId: conversationId,
        worktreePath: preservedWorktreePath,
        changedFiles,
        externalUsage,
      };
    }

    if (entry.aborted || terminalStatus === "CANCELED" || terminalStatus === "INTERRUPTED") {
      return {
        outputText,
        toolExecutions,
        aborted: true,
        error: timedOut ? `Antigravity CLI 执行超时（>${this.config.timeoutSec ?? 900}s），已安全终止进程组。` : undefined,
        externalConversationId: conversationId,
        worktreePath: preservedWorktreePath,
        changedFiles,
        externalUsage,
      };
    }

    const failed = terminalStatus === "ERROR" || terminalStatus === "INVALID" || (exitInfo.code !== null && exitInfo.code !== 0);
    if (failed) {
      const safeStderr = stderrChunks.trim().slice(0, 600);
      return {
        outputText,
        toolExecutions,
        aborted: false,
        error: terminalError || safeStderr || `Antigravity CLI 退出异常（exit=${exitInfo.code ?? "signal"}）。`,
        externalConversationId: conversationId,
        worktreePath: preservedWorktreePath,
        changedFiles,
        externalUsage,
      };
    }

    return {
      outputText,
      toolExecutions,
      aborted: false,
      externalConversationId: conversationId,
      worktreePath: preservedWorktreePath,
      changedFiles,
      externalUsage,
    };
  }
}
