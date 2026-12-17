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

interface StartingAcpAttempt {
  workSessionId: string;
  attemptId: string;
  cancelled: boolean;
  client: AcpStdioClient | null;
  worktree: WorktreeHandle | null;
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
 * - Pre-await cancellable startup tracking (zero prompt dispatch if cancelled during initialize/session setup!)
 * - Per-task warm session pool with idle TTL eviction + cross-restart `session/load` resume
 * - Real-time in-flight `steer()` returning true ONLY after the ACP agent genuinely accepts the steer RPC
 * - Explicit `stopReason` mapping (`end_turn` vs `max_tokens` / `max_turn_requests` / `refusal` / unknown)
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
  private readonly starting = new Map<string, StartingAcpAttempt>();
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
    return Array.from(new Set([...this.starting.keys(), ...this.pool.keys()]));
  }

  public hasPendingPermission(approvalId: string): boolean {
    return this.pendingPermissions.has(approvalId);
  }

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
      void this.evictSession(pooled.workSessionId, true);
      return;
    }
    pooled.idleTimer = setTimeout(() => {
      if (!pooled.busy) void this.evictSession(pooled.workSessionId, true);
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
   * Real-time in-flight Steering (ACP native): awaits the actual ACP RPC verdict and returns
   * `true` ONLY when `stopReason === "end_turn"`; returns `false` if busy/rejected/cancelled/refusal,
   * or `{ accepted: false, truncated: true, stopReason }` when the steer itself was truncated
   * (e.g. `max_tokens` / `max_turn_requests`) so the caller preserves intent and pauses for verification
   * instead of dropping the update or blindly repeating partial side effects.
   */
  public async steer(workSessionId: string, note: string): Promise<boolean | { accepted: boolean; truncated?: boolean; stopReason?: string }> {
    const pooled = this.pool.get(workSessionId);
    if (!pooled || !pooled.busy || pooled.cancelled || !pooled.client.isAlive()) return false;
    const text = note.trim();
    if (!text) return false;
    try {
      const res = await pooled.client.prompt(pooled.acpSessionId, [{ type: "text", text }], {
        timeoutMs: Math.min(30_000, Math.max(5_000, (this.config.timeoutSec ?? 900) * 1000)),
      });
      if (!res || res.stopReason === "cancelled" || res.stopReason === "refusal") return false;
      if (res.stopReason === "end_turn") return true;
      return { accepted: false, truncated: true, stopReason: res.stopReason || "unknown" };
    } catch {
      return false;
    }
  }

  public cancel(workSessionId: string): boolean {
    let matched = false;
    const starting = this.starting.get(workSessionId);
    if (starting) {
      matched = true;
      starting.cancelled = true;
      this.starting.delete(workSessionId);
      this.cancelPendingPermissionsForSession(workSessionId, "Work session cancelled during ACP startup.");
      if (starting.client) {
        void starting.client.close(1000);
      }
      if (starting.worktree?.isolated) {
        cleanupWorktreeIsolation(starting.worktree, { force: false });
      }
    }

    const pooled = this.pool.get(workSessionId);
    if (pooled) {
      matched = true;
      pooled.cancelled = true;
      this.cancelPendingPermissionsForSession(workSessionId, "Work session cancelled by user.");
      try { pooled.client.cancel(pooled.acpSessionId); } catch { /* ignore */ }
      void this.evictSession(workSessionId, true);
    }
    return matched;
  }

  public async dispose(): Promise<void> {
    for (const [id, starting] of Array.from(this.starting.entries())) {
      starting.cancelled = true;
      this.starting.delete(id);
      if (starting.client) await starting.client.close(1000);
      if (starting.worktree?.isolated) cleanupWorktreeIsolation(starting.worktree, { force: false });
    }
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
    return new Promise<AcpPermissionResponse>((resolve) => {
      this.pendingPermissions.set(approval.id, {
        approvalId: approval.id,
        workSessionId,
        agentId,
        options: req.options,
        resolve,
      });
      this.permissionBridge!.onInboxUpdated?.(approval.id);
    });
  }

  private isAttemptStillAuthorized(starting: StartingAcpAttempt, request: TaskExecutionRequest): boolean {
    if (starting.cancelled) return false;
    if (request.isAuthorized && !request.isAuthorized()) return false;
    return true;
  }

  private async acquireOrCreateSession(
    request: TaskExecutionRequest,
    agentId: AcpAgentPresetId,
    starting: StartingAcpAttempt,
  ): Promise<{ pooled: PooledAcpSession; effectiveMode: AcpExecutionMode } | { aborted: true }> {
    const workSessionId = request.workSession.id;
    const existing = this.pool.get(workSessionId);
    if (existing && existing.agentId === agentId && existing.client.isAlive() && !existing.cancelled) {
      if (existing.idleTimer) { clearTimeout(existing.idleTimer); existing.idleTimer = null; }
      if (!this.isAttemptStillAuthorized(starting, request)) return { aborted: true };
      const effectiveMode = this.computeEffectiveMode(Boolean(existing.worktree?.isolated));
      return { pooled: existing, effectiveMode };
    }
    if (existing) {
      await this.evictSession(workSessionId, true);
    }
    if (!this.isAttemptStillAuthorized(starting, request)) return { aborted: true };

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
    starting.worktree = worktree;

    if (!this.isAttemptStillAuthorized(starting, request)) {
      if (worktree?.isolated) cleanupWorktreeIsolation(worktree, { force: false });
      return { aborted: true };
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
    starting.client = client;

    const abortStartup = async () => {
      await client.close(1000);
      if (worktree?.isolated) cleanupWorktreeIsolation(worktree, { force: false });
      return { aborted: true as const };
    };

    try {
      const init = await client.initialize();
      if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();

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
          if (err instanceof AcpRpcError && (err.code === -32002 || err.code === -32601)) {
            acpSessionId = null;
          } else {
            throw err;
          }
        }
        if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();
      }

      if (!acpSessionId) {
        const created = await client.newSession({ cwd: execCwd, mcpServers });
        acpSessionId = created.sessionId;
        if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();
      }

      const effectiveMode = this.computeEffectiveMode(Boolean(worktree?.isolated));
      await client.setMode(acpSessionId, effectiveMode).catch(() => undefined);
      if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();

      if (this.config.model?.trim()) {
        await client.setConfigOption(acpSessionId, "model", this.config.model.trim()).catch(() => undefined);
        if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();
      }
      if (this.config.effort && EFFORT_TO_THOUGHT_LEVEL[this.config.effort]) {
        await client.setConfigOption(acpSessionId, "thought_level", EFFORT_TO_THOUGHT_LEVEL[this.config.effort]).catch(() => undefined);
        if (!this.isAttemptStillAuthorized(starting, request)) return await abortStartup();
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
      if (!this.isAttemptStillAuthorized(starting, request)) {
        return await abortStartup();
      }
      await client.close(1000);
      if (worktree?.isolated) cleanupWorktreeIsolation(worktree, { force: false });
      throw err;
    }
  }

  private computeEffectiveMode(isWorktreeIsolated: boolean): AcpExecutionMode {
    const configured = this.config.mode ?? "accept-edits";
    if (this.config.dangerouslySkipPermissions === true) return configured;
    if (!isWorktreeIsolated && configured !== "plan") return "default";
    return configured;
  }

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    // C08 Hard-budget gate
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
    const attemptId = request.attemptId ?? crypto.randomUUID().slice(0, 10);

    // Register cancellable startup record BEFORE the very first await so cancel() during initialize ALWAYS wins!
    const starting: StartingAcpAttempt = {
      workSessionId,
      attemptId,
      cancelled: false,
      client: null,
      worktree: null,
    };
    this.starting.set(workSessionId, starting);

    let pooled: PooledAcpSession;
    try {
      const acquired = await this.acquireOrCreateSession(request, agentId, starting);
      if ("aborted" in acquired) {
        return { outputText: "", toolExecutions: [], aborted: true };
      }
      pooled = acquired.pooled;
    } catch (err) {
      if (starting.cancelled || (request.isAuthorized && !request.isAuthorized())) {
        return { outputText: "", toolExecutions: [], aborted: true };
      }
      return {
        outputText: "",
        toolExecutions: [],
        aborted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (this.starting.get(workSessionId) === starting) {
        this.starting.delete(workSessionId);
      }
    }

    // Final synchronous fence RIGHT BEFORE sending `session/prompt` (never dispatch after cancel/supersede!)
    if (starting.cancelled || pooled.cancelled || (request.isAuthorized && !request.isAuthorized())) {
      await this.evictSession(workSessionId, true);
      return { outputText: "", toolExecutions: [], aborted: true };
    }

    pooled.busy = true;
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
          idempotencyKey: `${workSessionId}:${attemptId}:${id}`,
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
        attemptId,
        request.dataClass,
        permReq,
      ),
    });

    const timeoutMs = Math.max(30, this.config.timeoutSec ?? 900) * 1000;
    let promptError: string | undefined;
    let stopReason = "unknown";
    let usage: ExternalExecutorUsage | undefined;

    try {
      const promptRes = await pooled.client.prompt(
        pooled.acpSessionId,
        [{ type: "text", text: request.prompt }],
        { timeoutMs },
      );
      stopReason = typeof promptRes?.stopReason === "string" && promptRes.stopReason.trim()
        ? promptRes.stopReason.trim()
        : "unknown";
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
        stopReason,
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
        stopReason,
        error: promptError || "ACP agent exited before completing turn.",
        externalConversationId: pooled.acpSessionId,
        worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        diffSummary,
        externalUsage: usage,
      };
    }

    this.scheduleIdleEviction(pooled);

    let finalText = textParts.join("").trim();
    if (wtSummary?.hasChanges && pooled.worktree?.isolated) {
      const wtFooter = `\n\n---\n[Git Worktree 隔离改动]\n路径：${pooled.worktree.worktreePath}\n变更文件：${wtSummary.changedFiles.join(", ")}${wtSummary.diffStat ? `\n${wtSummary.diffStat}` : ""}`;
      finalText = `${finalText}${wtFooter}`.trim();
    }

    // Explicit ACP stopReason classification — ONLY explicit `end_turn` completes cleanly!
    if (stopReason === "refusal") {
      return {
        outputText: finalText,
        toolExecutions: Array.from(toolMap.values()),
        aborted: false,
        stopReason,
        error: "外部编码代理拒绝执行当前请求（stopReason=refusal）。",
        externalConversationId: pooled.acpSessionId,
        worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        diffSummary,
        externalUsage: usage,
      };
    }
    if (stopReason !== "end_turn") {
      const pauseDetail = stopReason === "max_tokens"
        ? "外部编码代理因输出 token 上限（max_tokens）截断，任务未完整交付，已保留部分产物，可恢复继续。"
        : stopReason === "max_turn_requests"
          ? "外部编码代理达到单轮请求上限（max_turn_requests），任务未完成，已保留进度，可恢复继续。"
          : `外部编码代理以非完成状态结束（stopReason=${stopReason}），请核实部分产物后再决定是否继续。`;
      return {
        outputText: finalText,
        toolExecutions: Array.from(toolMap.values()),
        aborted: false,
        exhaustedSteps: true,
        stopReason,
        pauseDetail,
        externalConversationId: pooled.acpSessionId,
        worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        diffSummary,
        externalUsage: usage,
      };
    }

    return {
      outputText: finalText,
      toolExecutions: Array.from(toolMap.values()),
      aborted: false,
      stopReason,
      externalConversationId: pooled.acpSessionId,
      worktreePath: pooled.worktree?.isolated && wtSummary?.hasChanges ? pooled.worktree.worktreePath : null,
      changedFiles: changedFiles.length ? changedFiles : undefined,
      diffSummary,
      externalUsage: usage,
    };
  }
}
