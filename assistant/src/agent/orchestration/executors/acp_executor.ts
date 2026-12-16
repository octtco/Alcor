import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  cleanupWorktreeIsolation, inspectWorktreeChanges, prepareWorktreeIsolation, type WorktreeHandle,
} from "../../../kernel/process_control.ts";
import type { SideEffectLedger } from "../../../kernel/tool_gateway.ts";
import type { BudgetCapMode, ExecutorCapabilities, ToolExecutionRecord } from "../../../types.ts";
import type { ExternalExecutorUsage, TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../../extensions/types.ts";
import {
  AcpRpcError, AcpStdioClient, type AcpMcpServerConfig, type AcpPermissionOption, type AcpPermissionRequest,
  type AcpPermissionResponse, type AcpSessionUpdateEvent, type AcpUsageMetrics,
} from "./acp_client.ts";
import {
  buildAcpLaunchSpec, probeAcpAgentStatus, VALID_ACP_AGENT_IDS,
  type AcpAgentPresetId, type AcpAgentStatus,
} from "./acp_registry.ts";

export type AcpExecutionMode = "default" | "accept-edits" | "auto" | "plan";
export type AcpEffortLevel = "" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AcpPermissionBridge {
  ledger: SideEffectLedger;
  onInboxUpdated?: (approvalId: string) => void;
  approvalTtlMs?: number;
}

export interface AcpExecutorConfig {
  agentId?: AcpAgentPresetId;
  binaryPath?: string;
  customArgs?: string[];
  mode?: AcpExecutionMode;
  model?: string;
  effort?: AcpEffortLevel;
  sandbox?: boolean;
  worktreeIsolation?: boolean;
  timeoutSec?: number;
  idleTtlMs?: number;
  dangerouslySkipPermissions?: boolean;
  defaultCwd?: string;
  worktreesBaseDir?: string;
  mcpServers?: AcpMcpServerConfig[];
  env?: NodeJS.ProcessEnv;
}

interface PooledAcpSession {
  workSessionId: string;
  agentId: AcpAgentPresetId;
  client: AcpStdioClient;
  acpSessionId: string;
  cwd: string;
  worktree: WorktreeHandle | null;
  busy: boolean;
  cancelled: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingPermissionEntry {
  approvalId: string;
  workSessionId: string;
  agentId: AcpAgentPresetId;
  options: AcpPermissionOption[];
  resolve: (response: AcpPermissionResponse) => void;
}

const EFFORT_TO_THOUGHT_LEVEL: Record<Exclude<AcpEffortLevel, "">, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
  max: "Max",
};

function normalizeUsage(raw?: AcpUsageMetrics): ExternalExecutorUsage | undefined {
  if (!raw) return undefined;
  return {
    inputTokens: Number(raw.inputTokens ?? 0),
    outputTokens: Number(raw.outputTokens ?? 0),
    thinkingTokens: Number(raw.thinkingTokens ?? 0),
    cacheReadTokens: Number(raw.cacheReadTokens ?? 0),
    totalTokens: Number(raw.totalTokens ?? 0),
  };
}

function choosePermissionResponse(
  options: readonly AcpPermissionOption[],
  decision: "approved" | "rejected" | "cancelled",
  preferredOptionId?: string,
): AcpPermissionResponse {
  if (decision === "cancelled") {
    return { outcome: { outcome: "cancelled" } };
  }
  if (preferredOptionId && options.some((o) => o.optionId === preferredOptionId)) {
    return { outcome: { outcome: "selected", optionId: preferredOptionId } };
  }
  if (decision === "approved") {
    const picked = options.find((o) => o.kind === "allow_once")
      ?? options.find((o) => o.kind === "allow_always")
      ?? options.find((o) => /allow/i.test(o.kind) || /allow/i.test(o.optionId))
      ?? options[0];
    return picked
      ? { outcome: { outcome: "selected", optionId: picked.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }
  const rejected = options.find((o) => o.kind === "reject_once")
    ?? options.find((o) => o.kind === "reject_always")
    ?? options.find((o) => /reject|deny/i.test(o.kind) || /reject|deny/i.test(o.optionId));
  return rejected
    ? { outcome: { outcome: "selected", optionId: rejected.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

/**
 * Standard Agent Client Protocol (ACP v1) external coding executor.
 * Drives `agy acp --process-per-session` by default and supports any registered ACP CLI
 * (`claude-agent-acp`, `codex-acp`, `opencode acp`, or custom ACP command) with:
 * - L0 `process_control.ts` detached process-group kill (C06) + V06 credential scrubbing + Git Worktree isolation
 * - Per-task warm session pool with idle TTL eviction + cross-restart `session/load` resume
 * - Real-time in-flight `steer()` via concurrent ACP `session/prompt`
 * - `session/request_permission` bridged directly to Mori Inbox approval cards (zero DB locks held)
 */
export class AcpExecutor implements TaskExecutor {
  public readonly name = "acp_orchestrator";
  public readonly budgetCapMode: BudgetCapMode = "observable";
  public readonly capabilities: ExecutorCapabilities = {
    supportsSteer: true,
    supportsFollowUp: true,
    supportsWorktreeIsolation: true,
    supportsReadOnlyMcp: true,
  };

  private config: AcpExecutorConfig;
  private permissionBridge?: AcpPermissionBridge;
  private readonly pool = new Map<string, PooledAcpSession>();
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>();

  constructor(config: AcpExecutorConfig = {}, permissionBridge?: AcpPermissionBridge) {
    this.config = {
      agentId: "agy",
      mode: "accept-edits",
      sandbox: true,
      worktreeIsolation: true,
      timeoutSec: 900,
      idleTtlMs: 10 * 60_000,
      ...config,
    };
    this.permissionBridge = permissionBridge;
  }

  public setPermissionBridge(bridge: AcpPermissionBridge): void {
    this.permissionBridge = bridge;
  }

  public updateConfig(patch: Partial<AcpExecutorConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  public getConfig(): AcpExecutorConfig {
    return { ...this.config };
  }

  public checkStatus(overrideAgentId?: AcpAgentPresetId): AcpAgentStatus {
    const agentId = overrideAgentId ?? this.config.agentId ?? "agy";
    const isCurrentAgent = agentId === (this.config.agentId ?? "agy");
    return probeAcpAgentStatus(
      {
        agentId,
        binaryPath: isCurrentAgent ? this.config.binaryPath : undefined,
        customArgs: isCurrentAgent ? this.config.customArgs : undefined,
        sandbox: this.config.sandbox !== false,
        dangerouslySkipPermissions: this.config.dangerouslySkipPermissions === true,
      },
      this.config.env ?? process.env,
    );
  }

  public getActiveSessionIds(): string[] {
    return Array.from(this.pool.keys());
  }

  public hasPendingPermission(approvalId: string): boolean {
    return this.pendingPermissions.has(approvalId);
  }

  /**
   * Resolves an in-flight ACP `session/request_permission` card triggered from `/api/inbox/:id/approve|reject`.
   */
  public resolvePermission(
    approvalId: string,
    decision: "approved" | "rejected" | "cancelled",
    optionId?: string,
  ): boolean {
    const entry = this.pendingPermissions.get(approvalId);
    if (!entry) return false;
    this.pendingPermissions.delete(approvalId);
    entry.resolve(choosePermissionResponse(entry.options, decision, optionId));
    return true;
  }

  /**
   * Called by RecoveryWatchdog to expire stale ACP permission cards left behind by a previous process/crash.
   */
  public expireOrphanedPermissions(): number {
    if (!this.permissionBridge) return 0;
    let cleaned = 0;
    for (const approval of this.permissionBridge.ledger.listApprovals("pending")) {
      const acpMeta = approval.details?.acpPermission as { workSessionId?: string } | undefined;
      if (!acpMeta) continue;
      if (!this.pendingPermissions.has(approval.id)) {
        this.permissionBridge.ledger.resolveApproval(
          approval.id,
          "expired",
          "ACP permission expired because backing agent process is no longer active.",
          "expired",
        );
        this.permissionBridge.onInboxUpdated?.(approval.id);
        cleaned += 1;
      }
    }
    return cleaned;
  }

  private cancelPendingPermissionsForSession(workSessionId: string, reason: string): void {
    for (const [approvalId, entry] of Array.from(this.pendingPermissions.entries())) {
      if (entry.workSessionId !== workSessionId) continue;
      this.pendingPermissions.delete(approvalId);
      entry.resolve({ outcome: { outcome: "cancelled" } });
      if (this.permissionBridge) {
        try {
          const cur = this.permissionBridge.ledger.getApproval(approvalId);
          if (cur && cur.status === "pending") {
            this.permissionBridge.ledger.resolveApproval(approvalId, "expired", reason, "revoked");
            this.permissionBridge.onInboxUpdated?.(approvalId);
          }
        } catch { /* already resolved */ }
      }
    }
  }

  private scheduleIdleEviction(pooled: PooledAcpSession): void {
    if (pooled.idleTimer) { clearTimeout(pooled.idleTimer); pooled.idleTimer = null; }
    const ttl = this.config.idleTtlMs ?? 10 * 60_000;
    if (ttl <= 0) {
      void this.evictSession(pooled.workSessionId, false);
      return;
    }
    pooled.idleTimer = setTimeout(() => {
      if (!pooled.busy) void this.evictSession(pooled.workSessionId, false);
    }, ttl);
    pooled.idleTimer.unref?.();
  }

  private async evictSession(workSessionId: string, preserveDirtyWorktree = true): Promise<void> {
    const pooled = this.pool.get(workSessionId);
    if (!pooled) return;
    this.pool.delete(workSessionId);
    if (pooled.idleTimer) { clearTimeout(pooled.idleTimer); pooled.idleTimer = null; }
    this.cancelPendingPermissionsForSession(workSessionId, "ACP session closed.");
    await pooled.client.close(1500);
    if (pooled.worktree?.isolated) {
      cleanupWorktreeIsolation(pooled.worktree, { force: !preserveDirtyWorktree });
    }
  }

  /**
   * Real-time in-flight Steering (ACP native): sends a prompt directly to the active ACP session
   * while a turn is running so the agent adjusts course without restarting.
   */
  public async steer(workSessionId: string, note: string): Promise<boolean> {
    const pooled = this.pool.get(workSessionId);
    if (!pooled || !pooled.busy || !pooled.client.isAlive()) return false;
    const text = note.trim();
    if (!text) return false;
    try {
      // Fire-and-observe steering prompt on live session (ACP steers active turn or queues cleanly)
      void pooled.client.prompt(pooled.acpSessionId, [{ type: "text", text }], {
        timeoutMs: Math.max(30, this.config.timeoutSec ?? 900) * 1000,
      }).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  public cancel(workSessionId: string): boolean {
    const pooled = this.pool.get(workSessionId);
    if (!pooled) return false;
    pooled.cancelled = true;
    this.cancelPendingPermissionsForSession(workSessionId, "Work session cancelled by user.");
    try { pooled.client.cancel(pooled.acpSessionId); } catch { /* ignore */ }
    void this.evictSession(workSessionId, true);
    return true;
  }

  public async dispose(): Promise<void> {
    const ids = Array.from(this.pool.keys());
    await Promise.allSettled(ids.map((id) => this.evictSession(id, true)));
  }

  private resolveAgentId(requested?: string): AcpAgentPresetId {
    if (requested && VALID_ACP_AGENT_IDS.has(requested as AcpAgentPresetId)) {
      return requested as AcpAgentPresetId;
    }
    return this.config.agentId ?? "agy";
  }

  private async handlePermissionRequest(
    workSessionId: string,
    agentId: AcpAgentPresetId,
    taskRevision: number,
    attemptId: string | undefined,
    dataClass: TaskExecutionRequest["dataClass"],
    req: AcpPermissionRequest,
  ): Promise<AcpPermissionResponse> {
    if (this.config.dangerouslySkipPermissions === true) {
      return choosePermissionResponse(req.options, "approved");
    }
    if (!this.permissionBridge) {
      return { outcome: { outcome: "cancelled" } };
    }

    const toolTitle = req.toolCall?.title || req.toolCall?.name || req.title || "外部代理操作";
    const toolKind = req.toolCall?.kind || "execute";
    const summaryParts = [
      req.description || `外部编码代理（${agentId}）请求执行「${toolTitle}」（${toolKind}）。`,
      req.toolCall?.locations?.length
        ? `涉及路径：${req.toolCall.locations.map((l) => l.path).filter(Boolean).slice(0, 4).join(", ")}`
        : "",
    ].filter(Boolean);

    const ttlMs = this.permissionBridge.approvalTtlMs ?? 30 * 60_000;
    const bindingHash = crypto.createHash("sha256")
      .update(JSON.stringify({ workSessionId, agentId, requestId: req.requestId, toolTitle, toolKind }))
      .digest("hex");
    const approval = this.permissionBridge.ledger.createApproval({
      kind: "confirmation",
      sessionId: workSessionId,
      title: `ACP 权限审批 · ${toolTitle}`.slice(0, 120),
      summary: summaryParts.join(" ").slice(0, 400),
      bindingHash,
      taskId: workSessionId,
      taskRevision,
      attemptId,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      details: {
        dataClass,
        acpPermission: {
          requestId: req.requestId,
          workSessionId,
          agentId,
          acpSessionId: req.sessionId,
          toolCallId: req.toolCall?.toolCallId ?? null,
          toolTitle,
          toolKind,
          options: req.options,
        },
      },
    });
    this.permissionBridge.onInboxUpdated?.(approval.id);

    return new Promise<AcpPermissionResponse>((resolve) => {
      this.pendingPermissions.set(approval.id, {
        approvalId: approval.id,
        workSessionId,
        agentId,
        options: req.options,
        resolve,
      });
    });
  }

  private async acquireOrCreateSession(
    request: TaskExecutionRequest,
    agentId: AcpAgentPresetId,
  ): Promise<{ pooled: PooledAcpSession; effectiveMode: AcpExecutionMode }> {
    const workSessionId = request.workSession.id;
    const existing = this.pool.get(workSessionId);
    if (existing && existing.agentId === agentId && existing.client.isAlive()) {
      if (existing.idleTimer) { clearTimeout(existing.idleTimer); existing.idleTimer = null; }
      const effectiveMode = this.computeEffectiveMode(Boolean(existing.worktree?.isolated));
      return { pooled: existing, effectiveMode };
    }
    if (existing) {
      await this.evictSession(workSessionId, true);
    }

    const baseEnv = this.config.env ?? process.env;
    const isCurrentAgent = agentId === (this.config.agentId ?? "agy");
    const launch = buildAcpLaunchSpec(
      {
        agentId,
        binaryPath: isCurrentAgent ? this.config.binaryPath : undefined,
        customArgs: isCurrentAgent ? this.config.customArgs : undefined,
        sandbox: this.config.sandbox !== false,
        dangerouslySkipPermissions: this.config.dangerouslySkipPermissions === true,
      },
      baseEnv,
    );
    if (!launch.binaryPath) {
      throw new Error(`${launch.preset.displayName} 未安装或路径无效。安装方式：${launch.preset.installCommand}`);
    }

    const requestedCwd = request.cwd || this.config.defaultCwd || process.cwd();
    let worktree: WorktreeHandle | null = null;
    let execCwd = requestedCwd;

    if (request.worktreePath && fs.existsSync(request.worktreePath)) {
      execCwd = request.worktreePath;
      worktree = { isolated: true, repoRoot: requestedCwd, worktreePath: request.worktreePath, baseCommit: null };
    } else if (this.config.worktreeIsolation !== false) {
      const wtBase = this.config.worktreesBaseDir ?? path.join(path.dirname(requestedCwd), "worktrees");
      const wtId = `${workSessionId}-${request.attemptId ?? crypto.randomUUID().slice(0, 8)}`;
      worktree = prepareWorktreeIsolation({ targetDir: requestedCwd, worktreesBaseDir: wtBase, label: wtId });
      execCwd = worktree.worktreePath;
    }

    const client = new AcpStdioClient({
      command: launch.binaryPath,
      args: launch.args,
      cwd: execCwd,
      baseEnv,
      allowGeminiApiKey: agentId === "agy",
      onExit: () => {
        this.cancelPendingPermissionsForSession(workSessionId, "ACP child process exited unexpectedly.");
        const cur = this.pool.get(workSessionId);
        if (cur?.client === client) {
          if (cur.idleTimer) clearTimeout(cur.idleTimer);
          this.pool.delete(workSessionId);
        }
      },
    });

    try {
      const init = await client.initialize();
      const mcpServers = this.config.mcpServers ?? [];
      let acpSessionId: string | null = null;

      if (request.externalConversationId && init.agentCapabilities?.loadSession !== false) {
        try {
          const loaded = await client.loadSession({
            sessionId: request.externalConversationId,
            cwd: execCwd,
            mcpServers,
          });
          acpSessionId = loaded.sessionId || request.externalConversationId;
        } catch (err) {
          // Graceful fallback to new session if old session expired (-32002) or loadSession unsupported (-32601)
          if (err instanceof AcpRpcError && (err.code === -32002 || err.code === -32601)) {
            acpSessionId = null;
          } else {
            throw err;
          }
        }
      }

      if (!acpSessionId) {
        const created = await client.newSession({ cwd: execCwd, mcpServers });
        acpSessionId = created.sessionId;
      }

      const effectiveMode = this.computeEffectiveMode(Boolean(worktree?.isolated));
      await client.setMode(acpSessionId, effectiveMode).catch(() => undefined);
      if (this.config.model?.trim()) {
        await client.setConfigOption(acpSessionId, "model", this.config.model.trim()).catch(() => undefined);
      }
      if (this.config.effort && EFFORT_TO_THOUGHT_LEVEL[this.config.effort]) {
        await client.setConfigOption(acpSessionId, "thought_level", EFFORT_TO_THOUGHT_LEVEL[this.config.effort]).catch(() => undefined);
      }

      const pooled: PooledAcpSession = {
        workSessionId,
        agentId,
        client,
        acpSessionId,
        cwd: execCwd,
        worktree,
        busy: false,
        cancelled: false,
        idleTimer: null,
      };
      this.pool.set(workSessionId, pooled);
      return { pooled, effectiveMode };
    } catch (err) {
      await client.close(1000);
      if (worktree?.isolated) cleanupWorktreeIsolation(worktree, { force: false });
      throw err;
    }
  }

  private computeEffectiveMode(isWorktreeIsolated: boolean): AcpExecutionMode {
    const configured = this.config.mode ?? "accept-edits";
    if (this.config.dangerouslySkipPermissions === true) return configured;
    // Safety guardrail: direct edits outside an isolated Git Worktree default to explicit permission approval (`default`)
    if (!isWorktreeIsolated && configured !== "plan") return "default";
    return configured;
  }

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    // C08 Hard-budget gate: external ACP agents run on external plans/meters -> observable only
    if (request.requireHardBudgetCap) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: "Hard budget cap requested (C08), but external ACP executor only supports observable usage (budgetCapMode='observable').",
      };
    }
    // V05 Restricted data isolation
    if (request.dataClass === "restricted" && !request.allowRestrictedModelEgress) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: "Restricted data cannot be dispatched to external ACP agent without explicit user opt-in (V05).",
      };
    }

    const workSessionId = request.workSession.id;
    const taskRevision = request.workSession.taskRevision ?? 1;
    const agentId = this.resolveAgentId(request.agentId);

    let pooled: PooledAcpSession;
    try {
      const acquired = await this.acquireOrCreateSession(request, agentId);
      pooled = acquired.pooled;
    } catch (err) {
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    pooled.busy = true;
    pooled.cancelled = false;
    const textParts: string[] = [];
    const diffPaths = new Set<string>();
    const toolMap = new Map<string, ToolExecutionRecord>();
    const startedAt = new Date().toISOString();

    const onUpdate = (event: AcpSessionUpdateEvent) => {
      if (event.sessionId && event.sessionId !== pooled.acpSessionId) return;
      const u = event.update;
      const kind = u.sessionUpdate;
      if (kind === "agent_message_chunk") {
        const text = !Array.isArray(u.content) && typeof u.content?.text === "string" ? u.content.text : "";
        if (text) {
          textParts.push(text);
          request.onProgress?.({ textDelta: text, conversationId: pooled.acpSessionId });
        }
        return;
      }
      if (kind === "agent_thought_chunk") {
        const thought = !Array.isArray(u.content) && typeof u.content?.text === "string" ? u.content.text : "";
        if (thought) {
          request.onProgress?.({ thoughtDelta: thought, conversationId: pooled.acpSessionId });
        }
        return;
      }
      if (kind === "tool_call" || kind === "tool_call_update") {
        const id = u.toolCallId || `acp_tc_${toolMap.size + 1}`;
        const prev = toolMap.get(id);
        const toolName = `acp:${agentId}:${u.name || u.title || u.kind || "tool"}`;
        const status: ToolExecutionRecord["status"] = u.status === "failed" || u.status === "error"
          ? "failed"
          : u.status === "completed" || u.status === "done"
            ? "completed"
            : prev?.status ?? "completed";
        if (Array.isArray(u.locations)) {
          for (const loc of u.locations) if (loc.path) diffPaths.add(loc.path);
        }
        if (Array.isArray(u.content)) {
          for (const block of u.content) {
            if (block.type === "diff" && block.path) diffPaths.add(block.path);
          }
        }
        const record: ToolExecutionRecord = {
          id,
          sessionId: workSessionId,
          messageId: null,
          toolName,
          args: u.rawInput ?? prev?.args ?? {},
          argsHash: crypto.createHash("sha256").update(JSON.stringify(u.rawInput ?? {})).digest("hex").slice(0, 16),
          idempotencyKey: `${workSessionId}:${request.attemptId ?? "acp"}:${id}`,
          permissionMode: "auto_allow",
          sideEffect: u.kind !== "read" && u.kind !== "search",
          status,
          approvalState: "not_required",
          executionState: status === "failed" ? "failed" : "succeeded",
          dataClass: request.dataClass,
          result: u.rawOutput ?? prev?.result ?? null,
          errorText: status === "failed" ? String(u.rawOutput ?? "ACP tool failed") : null,
          createdAt: prev?.createdAt ?? startedAt,
          updatedAt: new Date().toISOString(),
        };
        toolMap.set(id, record);
        request.onProgress?.({ toolName, stepState: u.status ?? kind, conversationId: pooled.acpSessionId });
      }
    };

    pooled.client.setHandlers({
      onSessionUpdate: onUpdate,
      onPermissionRequest: (permReq) => this.handlePermissionRequest(
        workSessionId,
        agentId,
        taskRevision,
        request.attemptId,
        request.dataClass,
        permReq,
      ),
    });

    const timeoutMs = Math.max(30, this.config.timeoutSec ?? 900) * 1000;
    let promptError: string | undefined;
    let stopReason = "end_turn";
    let usage: ExternalExecutorUsage | undefined;

    try {
      const promptRes = await pooled.client.prompt(
        pooled.acpSessionId,
        [{ type: "text", text: request.prompt }],
        { timeoutMs },
      );
      stopReason = promptRes?.stopReason || "end_turn";
      usage = normalizeUsage(promptRes?.usage);
    } catch (err) {
      if (!pooled.cancelled) {
        promptError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      pooled.busy = false;
      this.cancelPendingPermissionsForSession(workSessionId, "ACP turn ended.");
    }

    const wtSummary = pooled.worktree ? inspectWorktreeChanges(pooled.worktree) : null;
    for (const f of wtSummary?.changedFiles ?? []) diffPaths.add(f);
    const changedFiles = Array.from(diffPaths);
    const diffSummary = wtSummary?.diffStat || undefined;

    if (pooled.cancelled || stopReason === "cancelled") {
      return {
        outputText: textParts.join("").trim(),
        toolExecutions: Array.from(toolMap.values()),
        aborted: true,
        externalConversationId: pooled.acpSessionId,
        worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        diffSummary,
        externalUsage: usage,
      };
    }

    if (promptError || !pooled.client.isAlive()) {
      await this.evictSession(workSessionId, true);
      return {
        outputText: textParts.join("").trim(),
        toolExecutions: Array.from(toolMap.values()),
        aborted: false,
        error: promptError || "ACP agent exited before completing turn.",
        externalConversationId: pooled.acpSessionId,
        worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        diffSummary,
        externalUsage: usage,
      };
    }

    // Keep warm session pooled for fast Steer / Follow-Up until idleTtlMs expires
    this.scheduleIdleEviction(pooled);

    let finalText = textParts.join("").trim();
    if (wtSummary?.hasChanges && pooled.worktree?.isolated) {
      const wtFooter = `\n\n---\n[Git Worktree 隔离改动]\n路径：${pooled.worktree.worktreePath}\n变更文件：${wtSummary.changedFiles.join(", ")}${wtSummary.diffStat ? `\n${wtSummary.diffStat}` : ""}`;
      finalText = `${finalText}${wtFooter}`.trim();
    }

    return {
      outputText: finalText,
      toolExecutions: Array.from(toolMap.values()),
      aborted: false,
      externalConversationId: pooled.acpSessionId,
      worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
      changedFiles: changedFiles.length ? changedFiles : undefined,
      diffSummary,
      externalUsage: usage,
    };
  }
}
