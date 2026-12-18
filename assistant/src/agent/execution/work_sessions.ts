import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../../kernel/db.ts";
import { resolveEffectiveDataClass, type KernelGateway } from "../../kernel/gateway.ts";
import type { SideEffectLedger, ToolHandler } from "../../kernel/tool_gateway.ts";
import type { ChannelDataScope, ModelInputMessage, SessionRecord, StoredDataClass, StructuredFactCard, ToolExecutionRecord, ToolExecutionStatus } from "../../types.ts";
import type { CognitiveIndex } from "../cognition/cognitive_index.ts";
import { formatConstraintsForPrompt, resolveConstraints, type TemporaryConstraintOverride } from "../cognition/constraint_resolver.ts";
import type { FeedbackLedger } from "../cognition/feedback_ledger.ts";
import { isTruncatedFinishReason } from "../core/rolling_context.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "../core/turn_loop.ts";
import type { TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../extensions/types.ts";
import type { IdentityStore } from "../identity/identity_store.ts";
import { buildTraceCarrier, getCurrentTraceContext, newSpanId, newTraceId, parseTraceCarrier, runWithTraceContext } from "../observability/trace_context.ts";
import type { TraceStore } from "../observability/trace_store.ts";

export interface ArtifactRecord {
  id: string; sessionId: string; title: string; kind: "markdown" | "text" | "json" | "file_ref";
  content: string; version: number; dataClass: StoredDataClass; createdAt: string; updatedAt: string;
}

export type WorkExecutorChoice = "internal" | "acp" | "agy_cli" | "agy" | "claude_code" | "codex" | "opencode" | "custom";
const VALID_EXECUTOR_CHOICES = new Set<string>(["internal", "acp", "agy_cli", "agy", "claude_code", "codex", "opencode", "custom"]);

export interface WorkTaskSpec {
  goal: string; parentSessionId: string | null; pendingUpdates: Array<{ id?: string; text: string; createdAt: string }>;
  pendingRevision?: number | null;
  confirmedNotes?: string[]; pauseReason?: string;
  projectId?: string | null; taskKind?: string | null; domain?: string | null;
  temporaryOverrides?: TemporaryConstraintOverride[]; sharedSideChatRuleIds?: string[];
  profile?: "general" | "coding"; clarificationCount?: number; allowRestrictedModelEgress?: boolean;
  pendingClarification?: { question: string; requestedAt: string; suggestedAnswer?: string } | null;
  confirmedAnswers?: Record<string, string>;
  executor?: WorkExecutorChoice;
  acpAgentId?: string | null;
  cwd?: string | null;
  requireHardBudgetCap?: boolean;
  externalConversationId?: string | null;
  worktreePath?: string | null;
}

function parseTaskSpec(raw: string | null): WorkTaskSpec {
  if (!raw) return { goal: "", parentSessionId: null, pendingUpdates: [] };
  try {
    const p = JSON.parse(raw) as Partial<WorkTaskSpec>;
    return {
      goal: typeof p.goal === "string" ? p.goal : "", parentSessionId: typeof p.parentSessionId === "string" ? p.parentSessionId : null,
      pendingUpdates: Array.isArray(p.pendingUpdates) ? p.pendingUpdates : [], profile: p.profile === "coding" ? "coding" : "general",
      pendingRevision: typeof p.pendingRevision === "number" && Number.isInteger(p.pendingRevision) ? p.pendingRevision : null,
      pauseReason: typeof p.pauseReason === "string" ? p.pauseReason : undefined,
      projectId: typeof p.projectId === "string" && p.projectId.trim() ? p.projectId.trim().toLowerCase() : null,
      taskKind: typeof p.taskKind === "string" && p.taskKind.trim() ? p.taskKind.trim().toLowerCase() : null,
      domain: typeof p.domain === "string" && p.domain.trim() ? p.domain.trim().toLowerCase() : null,
      temporaryOverrides: Array.isArray(p.temporaryOverrides) ? p.temporaryOverrides : [],
      sharedSideChatRuleIds: Array.isArray(p.sharedSideChatRuleIds) ? p.sharedSideChatRuleIds.map(String) : [],
      confirmedNotes: Array.isArray(p.confirmedNotes) ? p.confirmedNotes.filter((n) => typeof n === "string").slice(-12) : [],
      clarificationCount: p.clarificationCount ?? 0, allowRestrictedModelEgress: p.allowRestrictedModelEgress === true,
      pendingClarification: p.pendingClarification && typeof p.pendingClarification.question === "string"
        ? {
            question: p.pendingClarification.question,
            requestedAt: String(p.pendingClarification.requestedAt ?? ""),
            ...(typeof (p.pendingClarification as { suggestedAnswer?: unknown }).suggestedAnswer === "string" && (p.pendingClarification as { suggestedAnswer?: string }).suggestedAnswer!.trim()
              ? { suggestedAnswer: (p.pendingClarification as { suggestedAnswer: string }).suggestedAnswer.trim() }
              : {}),
          }
        : null,
      confirmedAnswers: p.confirmedAnswers && typeof p.confirmedAnswers === "object" && !Array.isArray(p.confirmedAnswers)
        ? Object.fromEntries(Object.entries(p.confirmedAnswers as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => [k, String(v).trim()]))
        : undefined,
      executor: typeof p.executor === "string" && VALID_EXECUTOR_CHOICES.has(p.executor) ? (p.executor as WorkExecutorChoice) : undefined,
      acpAgentId: typeof p.acpAgentId === "string" && p.acpAgentId.trim() ? p.acpAgentId.trim() : null,
      cwd: typeof p.cwd === "string" && p.cwd.trim() ? p.cwd.trim() : null,
      requireHardBudgetCap: p.requireHardBudgetCap === true,
      externalConversationId: typeof p.externalConversationId === "string" && p.externalConversationId.trim() ? p.externalConversationId.trim() : null,
      worktreePath: typeof p.worktreePath === "string" && p.worktreePath.trim() ? p.worktreePath.trim() : null,
    };
  } catch { return { goal: "", parentSessionId: null, pendingUpdates: [] }; }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeClarificationQuestionKey(question: string): string {
  return question.trim().replace(/[？?！!。.\s]+$/gu, "").toLowerCase();
}

function rememberNotes(spec: WorkTaskSpec, notes: string[]): void {
  const merged = [...(spec.confirmedNotes ?? [])];
  for (const raw of notes) {
    const clipped = raw.slice(0, 500);
    if (clipped && !merged.includes(clipped)) merged.push(clipped);
  }
  spec.confirmedNotes = merged.slice(-12);
}

function composeWorkPrompt(spec: WorkTaskSpec, executions: ReturnType<SideEffectLedger["listExecutions"]>, updates: string[]): string {
  const progress = executions.slice(0, 12).map((e) => {
    const detail = e.errorText ?? JSON.stringify(e.result ?? "");
    return `- ${e.toolName} [${e.status}] ${JSON.stringify(e.args).slice(0, 120)} → ${detail.slice(0, 180)}`;
  });
  return [
    `任务目标：${spec.goal}`,
    `已确认的约束与澄清：\n${spec.confirmedNotes?.join("\n") || "（无）"}`,
    spec.pendingClarification ? `仍待用户确认：${spec.pendingClarification.question}` : "",
    `工具进度（仅作记录，已完成的外部操作不要重复执行，未知结果须先核实）：\n${progress.join("\n") || "（无）"}`,
    updates.length ? `最新补充与执行结果：\n${updates.join("\n")}\n请据此继续完成原任务。` : "请从已保存的进度继续完成原任务。",
  ].filter(Boolean).join("\n\n");
}

/** Default built-in TaskExecutor backed by AssistantRuntime (swappable with external Coding Agents). */
export class RuntimeTaskExecutor implements TaskExecutor {
  public readonly name = "runtime_worker";
  public readonly budgetCapMode = "hard_cap" as const;
  constructor(private readonly runtime: AssistantRuntime) {}

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    const res = await this.runtime.sendMessage({
      sessionId: request.workSession.id, content: request.prompt, dataClass: request.dataClass,
      allowRestrictedModelEgress: request.allowRestrictedModelEgress,
    }).completion;
    return {
      outputText: res.assistantMessage.content,
      toolExecutions: res.toolExecutions,
      aborted: res.aborted,
      exhaustedSteps: res.exhaustedSteps || res.truncated,
      stopReason: res.finishReason,
      pauseDetail: res.truncated
        ? `模型输出因上限截断（${res.finishReason ?? "truncated"}），内容尚未完整交付，已保存部分产物并暂停，可恢复继续。`
        : undefined,
      error: res.error,
    };
  }

  public cancel(sessionId: string): boolean { return this.runtime.abortSession(sessionId); }
}

/** Isolated background Work Sessions mounted on `TaskExecutor`, with disk-backed versioned artifacts. */
export class WorkSessionManager {
  private readonly artifactsPath: string;
  private readonly artifactsDir: string;
  private artifacts: ArtifactRecord[] = [];
  private readonly running = new Map<string, { token: number; promise: Promise<void> }>();
  private readonly runTokens = new Map<string, number>();
  private readonly activeAttempts = new Map<string, string>();
  private readonly inFlightSteers = new Map<string, Set<Promise<void>>>();
  private readonly steerPauseReasons = new Map<string, string>();
  private ownerGeneration = 1;
  private executor: TaskExecutor;

  constructor(
    private readonly db: KernelDatabase, private readonly sideEffects: SideEffectLedger, private readonly runtime: AssistantRuntime,
    private readonly gateway?: KernelGateway, private readonly identity?: IdentityStore, executor?: TaskExecutor,
    private readonly cognitiveIndex?: CognitiveIndex, private readonly feedbackLedger?: FeedbackLedger,
    private readonly traceStore?: TraceStore,
  ) {
    this.executor = executor ?? new RuntimeTaskExecutor(runtime);
    this.artifactsDir = path.join(db.dataDir, "work_artifacts");
    this.artifactsPath = path.join(this.artifactsDir, "index.json");
    if (fs.existsSync(this.artifactsPath)) {
      try { const p = JSON.parse(fs.readFileSync(this.artifactsPath, "utf8")); if (Array.isArray(p)) this.artifacts = p; }
      catch {
        try { fs.copyFileSync(this.artifactsPath, `${this.artifactsPath}.corrupt.${Date.now()}`); } catch { /* best effort */ }
        this.artifacts = [];
      }
    }
  }

  public setTaskExecutor(executor: TaskExecutor): void { this.executor = executor; }
  public getOwnerGeneration(): number { return this.ownerGeneration; }
  public bumpOwnerGeneration(): number { this.ownerGeneration += 1; return this.ownerGeneration; }
  public getActiveAttemptId(workSessionId: string): string | null { return this.activeAttempts.get(workSessionId) ?? null; }
  public isRunning(workSessionId: string): boolean {
    const cur = this.running.get(workSessionId);
    return Boolean(cur && cur.token === this.runTokens.get(workSessionId));
  }
  public reloadArtifactsFromDisk(): void {
    if (!fs.existsSync(this.artifactsPath)) { this.artifacts = []; return; }
    try {
      const p = JSON.parse(fs.readFileSync(this.artifactsPath, "utf8"));
      this.artifacts = Array.isArray(p) ? p : [];
    } catch { this.artifacts = []; }
  }
  private async awaitPendingSteers(workSessionId: string): Promise<void> {
    const set = this.inFlightSteers.get(workSessionId);
    if (!set || set.size === 0) return;
    await Promise.allSettled(Array.from(set));
  }
  public async quiesce(timeoutMs = 5000): Promise<boolean> {
    for (const id of this.running.keys()) { this.runTokens.set(id, (this.runTokens.get(id) ?? 0) + 1); this.executor.cancel?.(id); }
    if (!this.running.size) return true;
    return Promise.race([
      Promise.allSettled(Array.from(this.running.values(), (e) => e.promise)).then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), Math.max(100, timeoutMs))),
    ]);
  }
  private startWorkPass(workSessionId: string, initial = false): Promise<void> {
    const cur = this.running.get(workSessionId), curToken = this.runTokens.get(workSessionId);
    if (cur && cur.token === curToken) return cur.promise;
    const token = (curToken ?? 0) + 1;
    this.runTokens.set(workSessionId, token);
    const prev = cur?.promise.catch(() => undefined) ?? Promise.resolve();
    const promise = prev.then(() => this.runWorkPass(workSessionId, token, initial)).finally(() => {
      if (this.running.get(workSessionId)?.token === token) this.running.delete(workSessionId);
    });
    this.running.set(workSessionId, { token, promise });
    return promise;
  }

  private saveArtifacts(): void {
    const tmp = `${this.artifactsPath}.${randomUUID()}.tmp`;
    fs.mkdirSync(path.dirname(this.artifactsPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(this.artifacts, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.artifactsPath);
  }

  private writeImmutableArtifactFile(artifactId: string, version: number, content: string, archived = false): string {
    const dir = archived ? path.join(this.artifactsDir, "archived") : this.artifactsDir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const filePath = path.join(dir, `${artifactId}.v${version}.md`);
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    const fd = fs.openSync(tmp, "wx", 0o600);
    try { fs.writeFileSync(fd, content, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
    return filePath;
  }

  public saveArtifact(params: { sessionId: string; title: string; kind?: ArtifactRecord["kind"]; content: string; dataClass?: StoredDataClass }): ArtifactRecord {
    const now = new Date().toISOString();
    const dataClass: StoredDataClass = params.dataClass ?? this.db.getSession(params.sessionId)?.dataClass ?? "personal";
    const safeTitle = dataClass === "restricted" ? `受限产物 #${params.sessionId.slice(-4)}` : params.title.trim().slice(0, 120);
    const version = this.artifacts.filter((a) => a.sessionId === params.sessionId && a.title === safeTitle).reduce((m, a) => Math.max(m, a.version), 0) + 1;
    const id = `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    this.writeImmutableArtifactFile(id, version, params.content, false);
    const record: ArtifactRecord = {
      id, sessionId: params.sessionId, title: safeTitle,
      kind: params.kind ?? "markdown", content: params.content, version, dataClass, createdAt: now, updatedAt: now,
    };
    this.artifacts.unshift(record);
    this.saveArtifacts();
    return record;
  }

  /**
   * V1.3 §04 / R10 / C04: Transactional triple-fence commit (`taskRevision + activeAttemptId + ownerGeneration`).
   * Late or superseded attempts NEVER overwrite current deliverable; their output is archived separately.
   */
  public commitAttemptDeliverable(params: {
    taskId: string; attemptId: string; expectedTaskRevision: number; expectedOwnerGeneration: number;
    title: string; content: string; dataClass?: StoredDataClass; finalStatus?: "completed" | "paused";
  }): { committed: boolean; artifact?: ArtifactRecord; archivedArtifactPath?: string; reason?: string } {
    const now = new Date().toISOString();
    const artId = `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const safeTitle = (params.dataClass ?? "personal") === "restricted" ? `受限产物 #${params.taskId.slice(-4)}` : params.title.trim().slice(0, 120);
    const nextVersion = this.artifacts.filter((a) => a.sessionId === params.taskId && a.title === safeTitle).reduce((m, a) => Math.max(m, a.version), 0) + 1;

    // Perform file write outside SQLite write transaction (T3/§6.2 non-blocking DB invariant).
    const stagedPath = this.writeImmutableArtifactFile(artId, nextVersion, params.content, false);

    const fenceResult = this.db.raw.transaction(() => {
      const fresh = this.db.getSession(params.taskId);
      if (!fresh || fresh.kind !== "work") return { ok: false as const, reason: "task_not_found" };
      if ((fresh.taskRevision ?? 1) !== params.expectedTaskRevision) return { ok: false as const, reason: "stale_task_revision" };
      if (this.activeAttempts.get(params.taskId) !== params.attemptId) return { ok: false as const, reason: "stale_attempt_id" };
      if (this.ownerGeneration !== params.expectedOwnerGeneration) return { ok: false as const, reason: "stale_owner_generation" };
      if (fresh.status !== "active") return { ok: false as const, reason: `session_not_active:${fresh.status}` };
      this.db.updateWorkAttempt(params.attemptId, {
        status: params.finalStatus ?? "completed",
        artifactId: artId,
        artifactVersion: nextVersion,
        artifactPath: stagedPath,
        finishedAt: now,
      });
      return { ok: true as const, dataClass: params.dataClass ?? fresh.dataClass };
    }).immediate();

    if (!fenceResult.ok) {
      // Archive stale/late artifact cleanly without touching active deliverables (R10 / C04).
      const archivedPath = this.writeImmutableArtifactFile(artId, nextVersion, params.content, true);
      try { if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath); } catch { /* ignore cleanup */ }
      if (this.db.getWorkAttempt(params.attemptId)) {
        this.db.updateWorkAttempt(params.attemptId, {
          status: "superseded",
          archivedArtifactPath: archivedPath,
          finishedAt: now,
        });
      }
      this.db.appendAuditEvent({
        eventType: "work.stale_attempt_archived", sessionId: params.taskId, actor: "kernel", dataClass: "public",
        payload: { attemptId: params.attemptId, expectedTaskRevision: params.expectedTaskRevision, reason: fenceResult.reason, archivedArtifactPath: archivedPath },
      });
      return { committed: false, archivedArtifactPath: archivedPath, reason: fenceResult.reason };
    }

    const record: ArtifactRecord = {
      id: artId, sessionId: params.taskId, title: safeTitle, kind: "markdown",
      content: params.content, version: nextVersion, dataClass: fenceResult.dataClass, createdAt: now, updatedAt: now,
    };
    this.artifacts.unshift(record);
    this.saveArtifacts();
    return { committed: true, artifact: record };
  }

  public listArtifacts(sessionId?: string): ArtifactRecord[] {
    return sessionId ? this.artifacts.filter((a) => a.sessionId === sessionId) : this.artifacts.slice(0, 100);
  }

  public spawnWorkSession(params: {
    parentSessionId?: string | null; title: string; goal: string; dataClass?: StoredDataClass;
    projectId?: string | null; taskKind?: string | null; domain?: string | null;
    temporaryOverrides?: Array<Omit<TemporaryConstraintOverride, "taskRevision"> & { taskRevision?: number }>;
    sharedSideChatRuleIds?: string[]; hardBudget?: boolean;
    profile?: "general" | "coding"; executor?: WorkExecutorChoice; acpAgentId?: string | null; cwd?: string | null;
    fromCompanionTool?: boolean; allowRestrictedModelEgress?: boolean;
  }): { workSession: SessionRecord; completion: Promise<void> } {
    if (this.db.getState("restore_paused") === "true") throw new Error("数据库恢复暂停期间禁止新建后台事务，请先核实并解除暂停。");
    if (this.db.getState("pause_all_background") === "true") throw new Error("全局后台暂停开关已开启，暂不启动新的后台事务。");
    const target = this.executor.resolveExecutionTarget?.({ profile: params.profile ?? "general", explicitExecutor: params.executor }) ?? {
      executorName: this.executor.name,
      budgetCapMode: this.executor.budgetCapMode ?? "hard_cap",
      isExternal: this.executor.name !== "runtime_worker",
    };
    if (params.hardBudget === true && target.budgetCapMode !== "hard_cap") {
      throw new Error(`当前执行器「${target.executorName}」的预算能力为 ${target.budgetCapMode}，无法提供硬预算强制封顶（hard_cap），已拒绝派发该硬预算任务。`);
    }

    const dataClass: StoredDataClass = params.dataClass ?? "personal";
    const safeTitle = dataClass === "restricted" ? `受限事务 #${randomUUID().slice(0, 4)}` : params.title.trim().slice(0, 80);
    const projectId = params.projectId?.trim() ? params.projectId.trim().toLowerCase() : null;
    const taskKind = params.taskKind?.trim() ? params.taskKind.trim().toLowerCase() : null;
    const domain = params.domain?.trim() ? params.domain.trim().toLowerCase() : null;
    const temporaryOverrides: TemporaryConstraintOverride[] = (params.temporaryOverrides ?? []).map((ov) => ({
      ...ov, taskRevision: ov.taskRevision ?? 1,
    }));
    const spec: WorkTaskSpec = {
      goal: params.goal.trim(), parentSessionId: params.parentSessionId ?? null, pendingUpdates: [],
      projectId, taskKind, domain, temporaryOverrides, sharedSideChatRuleIds: params.sharedSideChatRuleIds ?? [],
      profile: params.profile ?? "general", clarificationCount: 0, allowRestrictedModelEgress: params.allowRestrictedModelEgress === true,
      ...(params.executor ? { executor: params.executor } : {}),
      ...(params.acpAgentId?.trim() ? { acpAgentId: params.acpAgentId.trim() } : {}),
      ...(params.cwd?.trim() ? { cwd: params.cwd.trim() } : {}),
      ...(params.hardBudget === true ? { requireHardBudgetCap: true } : {}),
    };
    const workSession = this.db.createSession({
      kind: "work", title: safeTitle, channel: "work", dataClass, taskSpecJson: JSON.stringify(spec),
      parentSessionId: params.parentSessionId ?? null, projectId, taskKind,
    });
    this.gateway?.pinWorkerSession(workSession.id);
    const locked = this.db.getSession(workSession.id) ?? workSession;
    this.runtime.emit({ type: "work.updated", sessionId: locked.id, status: "active" });

    if (params.parentSessionId && !params.fromCompanionTool) {
      const msg = this.db.insertMessage({
        sessionId: params.parentSessionId, role: "assistant", status: "committed", dataClass,
        content: `已为你开启后台事务「${safeTitle}」，完成后我会把结果和产物汇总给你。`,
        metadata: { workSessionCard: { workSessionId: locked.id, title: safeTitle, status: "active" } },
      });
      this.runtime.emit({ type: "message.created", sessionId: params.parentSessionId, message: msg });
    }
    return { workSession: locked, completion: this.startWorkPass(locked.id, true) };
  }

  public requestClarification(workSessionId: string, input: {
    question: string; objective: boolean; reversible: boolean; introducesNewIntent?: boolean; answerFromContext?: string;
  }): { status: "answered" | "paused"; answer?: string; suggestedAnswer?: string } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error("Work session not found.");
    const spec = parseTaskSpec(session.taskSpecJson);
    const qKey = normalizeClarificationQuestionKey(input.question);
    // C1: ZERO regex inference on free-text chat! ONLY reuse an answer already explicitly confirmed
    // for this task (`spec.confirmedAnswers[qKey]`). Any Worker-proposed free-text `answerFromContext`
    // stays an unconfirmed suggestion for user/Companion verification instead of upgrading to confirmedNotes.
    const priorConfirmedAnswer = qKey ? spec.confirmedAnswers?.[qKey] : undefined;
    const risky = /删除|覆盖|支付|提交|推送|授权|购买|发布|转账|不可逆|delete|overwrite|pay|publish|deploy/i.test(input.question);
    const canReuseConfirmed = Boolean(priorConfirmedAnswer) && input.objective && input.reversible && !input.introducesNewIntent && !risky;
    spec.clarificationCount = (spec.clarificationCount ?? 0) + 1;
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.db.appendAuditEvent({ eventType: canReuseConfirmed ? "work.clarification_internal" : "work.clarification_user_required", sessionId: workSessionId, actor: "agent", dataClass: session.dataClass, payload: { question: input.question, count: spec.clarificationCount } });
    if (canReuseConfirmed) return { status: "answered", answer: priorConfirmedAnswer! };

    const suggestedAnswer = input.answerFromContext?.trim() || undefined;
    spec.pauseReason = undefined;
    spec.pendingClarification = {
      question: input.question.trim(),
      requestedAt: new Date().toISOString(),
      ...(suggestedAnswer ? { suggestedAnswer } : {}),
    };
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.runTokens.set(workSessionId, (this.runTokens.get(workSessionId) ?? 0) + 1);
    this.executor.cancel?.(workSessionId);
    this.db.updateSessionStatus(workSessionId, "paused");
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "paused" });
    if (spec.parentSessionId) {
      const suggestionHint = suggestedAnswer ? `（待核实参考：「${suggestedAnswer}」）` : "";
      const msg = this.db.insertMessage({
        sessionId: spec.parentSessionId, role: "assistant", status: "committed", dataClass: session.dataClass,
        content: `「${session.title}」这边暂停等你确认一下：${input.question}${suggestionHint}（可直接点下方「回复此任务」，或在聊天里带上「${session.title}：」告诉我你的决定）`,
        metadata: { workClarification: { workSessionId, requiresUser: true, question: input.question, ...(suggestedAnswer ? { suggestedAnswer } : {}) } },
      });
      this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message: msg });
    }
    return suggestedAnswer ? { status: "paused", suggestedAnswer } : { status: "paused" };
  }

  private waitingClarifications(parentSessionId: string) {
    return this.db.listSessions("work").filter((w) => w.status === "paused").flatMap((w) => {
      const spec = parseTaskSpec(w.taskSpecJson);
      return spec.parentSessionId === parentSessionId && spec.pendingClarification
        ? [{
            workSessionId: w.id,
            title: w.title,
            question: spec.pendingClarification.question,
            ...(spec.pendingClarification.suggestedAnswer ? { suggestedAnswer: spec.pendingClarification.suggestedAnswer } : {}),
            ...(spec.confirmedNotes?.length ? { confirmedNotes: spec.confirmedNotes } : {}),
            dataClass: w.dataClass,
          }]
        : [];
    });
  }

  public buildLiveWorkMap(parentSessionId: string, scope: ChannelDataScope = "full_trust", allowRestricted = false) {
    const waiting = this.waitingClarifications(parentSessionId)
      .filter((w) => (allowRestricted && scope === "full_trust") || w.dataClass !== "restricted");
    if (!waiting.length) return null;
    return {
      text: `[LIVE WORK MAP]\n以下事务暂停等待澄清。请结合用户自然语言意图决策：\n- 仅当用户已完整回答所有待答问题且同意立即执行时，调用 work_session(action="resume", workSessionId=对应ID, note=用户答案)。\n- 若用户提供了部分或完整信息但要求暂缓/稍后再做，调用 work_session(action="update", workSessionId=对应ID, note=已确认信息) 仅记录信息并保持暂停（执行次数为 0；默认保留原待答问题，如只需继续追问剩余项可传 remainingQuestion，全部答完才传 clearPendingClarification=true）。\n- 若用户表示推迟/明天再说/先放一放/尚未决定，不要调用 resume，也不要写入确认记录，保留原待答问题即可。\n${JSON.stringify(waiting)}\n[/LIVE WORK MAP]`,
      dataClass: resolveEffectiveDataClass(["personal", ...waiting.map((w) => w.dataClass)]) as StoredDataClass,
    };
  }

  /**
   * UX4: Read-only prefix matcher for clarifying which paused task a user message addresses.
   * NEVER auto-resumes or mutates task state on natural language (deferrals like "明天再说" / "先放一放"
   * are judged semantically by Companion, while explicit UI buttons call POST /api/work/:id/resume directly).
   */
  public matchClarificationReference(parentSessionId: string, userReply: string): {
    workSessionId: string; title: string; question: string; body: string;
  } | null {
    const parent = this.db.getSession(parentSessionId), reply = userReply.trim();
    if (!parent || parent.kind !== "bot" || !reply || reply.startsWith("[系统通知：")) return null;
    if (this.backgroundPaused()) return null;
    const waiting = this.waitingClarifications(parentSessionId);
    if (waiting.length === 0) return null;

    const matchPrefixed = (prefix: string): string | null => {
      const m = new RegExp(`^(?:@|「)?${escapeRegExp(prefix)}(?:」)?\\s*[:：]\\s*(.+)$`, "s").exec(reply);
      return m?.[1]?.trim() || null;
    };

    const byId = waiting
      .map((w) => ({ w, body: matchPrefixed(w.workSessionId) }))
      .filter((x): x is { w: (typeof waiting)[number]; body: string } => Boolean(x.body));
    if (byId.length === 1) {
      return { workSessionId: byId[0]!.w.workSessionId, title: byId[0]!.w.title, question: byId[0]!.w.question, body: byId[0]!.body };
    }
    if (byId.length === 0) {
      const byTitle = waiting
        .map((w) => ({ w, body: w.title ? matchPrefixed(w.title) : null }))
        .filter((x): x is { w: (typeof waiting)[number]; body: string } => Boolean(x.body));
      if (byTitle.length === 1) {
        return { workSessionId: byTitle[0]!.w.workSessionId, title: byTitle[0]!.w.title, question: byTitle[0]!.w.question, body: byTitle[0]!.body };
      }
      if (byTitle.length === 0 && waiting.length === 1) {
        const generic = /^(?:回复任务|回复事务|@(?:任务|事务))\s*[:：]\s*(.+)$/s.exec(reply);
        if (generic?.[1]?.trim()) {
          return { workSessionId: waiting[0]!.workSessionId, title: waiting[0]!.title, question: waiting[0]!.question, body: generic[1].trim() };
        }
      }
    }
    return null;
  }

  /** @deprecated UX4 removed regex auto-resume on natural language; always returns null so Companion judges intent. */
  public tryResumePendingClarification(_parentSessionId: string, _userReply: string): { resumedWorkSessionId: string; title: string; question: string } | null {
    return null;
  }

  private backgroundPaused(): boolean {
    return this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true";
  }

  public deliverApprovedToolOutput(workSessionId: string, toolName: string, outputText: string, dataClass?: StoredDataClass) {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work" || session.status === "cancelled") return { resumed: false, status: session?.status ?? ("cancelled" as const) };
    const nextClass = resolveEffectiveDataClass([session.dataClass, dataClass ?? "public"]) as StoredDataClass;
    if (nextClass !== session.dataClass) this.db.updateSessionDataClass(workSessionId, nextClass);
    const prompt = `[系统通知：用户已批准并尝试执行工具 ${toolName}]\n执行结果：\n${outputText.slice(0, 24_000)}\n\n请基于上述内容继续完成当前事务目标。`;
    if (session.status === "paused" || session.status === "completed") {
      const spec = parseTaskSpec(session.taskSpecJson);
      spec.pendingUpdates.push({ text: prompt, createdAt: new Date().toISOString() });
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      if (spec.pendingClarification) return { resumed: false, status: session.status };
      this.controlWorkSession(workSessionId, "resume");
      return { resumed: true, status: "active" as const };
    }
    this.controlWorkSession(workSessionId, "update", prompt);
    return { resumed: true, status: session.status };
  }

  public controlWorkSession(
    workSessionId: string,
    action: "update" | "pause" | "cancel" | "resume",
    note?: string,
    options?: {
      bumpTaskRevision?: boolean;
      temporaryOverride?: Omit<TemporaryConstraintOverride, "taskRevision">;
      keepPendingClarification?: boolean;
      clearPendingClarification?: boolean;
      remainingQuestion?: string;
    },
  ) {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error(`Work session not found: ${workSessionId}`);
    if (session.status === "cancelled" && action !== "cancel") throw new Error("已取消的事务不可再变更状态。");
    this.db.appendAuditEvent({ eventType: `work.control_${action}`, sessionId: workSessionId, actor: "user", dataClass: session.dataClass, payload: { note: note ?? null } });
    const disclosedSideEffects = this.sideEffects.listExecutions(workSessionId, 100)
      .filter((e) => e.sideEffect && (e.status === "completed" || e.status === "unknown" || e.status === "pending"))
      .map((e) => ({ id: e.id, toolName: e.toolName, status: e.status }));

    if (action === "resume" && this.backgroundPaused()) {
      throw new Error("当前处于恢复暂停或全局后台暂停状态，请先解除暂停后再恢复事务。");
    }
    const running = this.running.get(workSessionId);
    const activeRun = running && running.token === this.runTokens.get(workSessionId);
    let nextTaskRevision = session.taskRevision ?? 1;
    if (action === "cancel" || options?.bumpTaskRevision === true || options?.temporaryOverride) {
      nextTaskRevision = this.db.bumpSessionTaskRevision(workSessionId);
    }
    const spec = parseTaskSpec(session.taskSpecJson);
    if (action !== "update") spec.pauseReason = action === "pause" ? note?.trim() : undefined;
    if (options?.temporaryOverride) {
      spec.temporaryOverrides = [
        ...(spec.temporaryOverrides ?? []),
        { ...options.temporaryOverride, taskRevision: nextTaskRevision },
      ];
    }
    if (action === "update" && (options?.temporaryOverride || options?.bumpTaskRevision === true)) {
      spec.pendingRevision = nextTaskRevision;
    }
    const targetInfo = this.executor.resolveExecutionTarget?.({ profile: spec.profile ?? "general", explicitExecutor: spec.executor });
    const canLiveSteerExternal = action === "update" && session.status === "active" && Boolean(activeRun) && Boolean(note?.trim())
      && targetInfo?.isExternal === true && typeof this.executor.steer === "function" && !options?.temporaryOverride && !options?.bumpTaskRevision;

    let updateId: string | null = null;
    if ((action === "update" || action === "resume") && note?.trim()) {
      const pendingQ = spec.pendingClarification?.question;
      const text = pendingQ ? `用户已回复澄清问题「${pendingQ}」：${note.trim()}` : note.trim();
      const shouldClearPending = action === "resume"
        ? options?.keepPendingClarification !== true
        : (options?.clearPendingClarification === true && options?.keepPendingClarification !== true);
      if (shouldClearPending) {
        if (pendingQ) {
          const qKey = normalizeClarificationQuestionKey(pendingQ);
          if (qKey) spec.confirmedAnswers = { ...(spec.confirmedAnswers ?? {}), [qKey]: note.trim() };
        }
        spec.pendingClarification = null;
      } else if (action === "update" && spec.pendingClarification && options?.remainingQuestion?.trim()) {
        // D: Narrow multi-part pending clarification to only the unanswered sub-question!
        spec.pendingClarification = {
          question: options.remainingQuestion.trim(),
          requestedAt: new Date().toISOString(),
        };
      }
      if (action === "update" && session.status === "paused") {
        // UX4 + D: Record user-supplied info durably while keeping the task paused (0 executions).
        rememberNotes(spec, [text]);
      }
      updateId = `upd_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
      // Always persist the update BEFORE attempting any async steer so rejection/disconnect NEVER drops user input!
      spec.pendingUpdates.push({ id: updateId, text, createdAt: new Date().toISOString() });
    } else if (action === "update" && spec.pendingClarification) {
      if (options?.clearPendingClarification === true && options?.keepPendingClarification !== true) {
        spec.pendingClarification = null;
      } else if (options?.remainingQuestion?.trim()) {
        spec.pendingClarification = { question: options.remainingQuestion.trim(), requestedAt: new Date().toISOString() };
      }
    }
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    if (action === "update") {
      if (canLiveSteerExternal && note?.trim() && updateId) {
        const steerText = note.trim();
        const trackedId = updateId;
        const steerPromise = Promise.resolve(this.executor.steer!(workSessionId, steerText))
          .then((outcome) => {
            const accepted = typeof outcome === "boolean" ? outcome : outcome.accepted;
            const truncated = typeof outcome === "object" && outcome !== null && outcome.truncated === true;
            if (truncated) {
              const reason = outcome.stopReason ?? "truncated";
              this.steerPauseReasons.set(
                workSessionId,
                `插话补充要求在外部代理执行时截断（stopReason=${reason}），已保留未完成意图并暂停，请核实部分执行结果后再恢复继续。`,
              );
              return;
            }
            if (!accepted) return; // Rejected or busy -> keep queued in pendingUpdates for next pass!
            const latestSession = this.db.getSession(workSessionId);
            if (!latestSession) return;
            const latestSpec = parseTaskSpec(latestSession.taskSpecJson);
            const idx = latestSpec.pendingUpdates.findIndex((u) => u.id === trackedId);
            if (idx !== -1) {
              latestSpec.pendingUpdates.splice(idx, 1);
              rememberNotes(latestSpec, [steerText]);
              this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(latestSpec));
            }
          })
          .catch(() => undefined);
        let set = this.inFlightSteers.get(workSessionId);
        if (!set) { set = new Set(); this.inFlightSteers.set(workSessionId, set); }
        set.add(steerPromise);
        void steerPromise.finally(() => {
          set?.delete(steerPromise);
          if (set && set.size === 0) this.inFlightSteers.delete(workSessionId);
        });
      } else if (session.status === "active" && !activeRun && (Boolean(note?.trim()) || Boolean(options?.temporaryOverride) || options?.bumpTaskRevision === true)) {
        this.startWorkPass(workSessionId).catch(() => undefined);
      }
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: updated.status });
      return {
        session: updated,
        disclosedSideEffects,
        effectTiming: canLiveSteerExternal
          ? "已收到补充要求并已持久化排队，正在转发给运行中的外部编码代理；若代理繁忙或拒绝插话，将在本轮结束后自动继续执行。"
          : updated.status === "paused"
            ? "已记录补充信息，任务保持暂停状态，待你明确确认后再继续执行。"
            : "已即时记录补充要求，将在下一个安全执行边界生效。",
      };
    }

    if (action === "pause" || action === "cancel") {
      this.runTokens.set(workSessionId, (this.runTokens.get(workSessionId) ?? 0) + 1);
      this.executor.cancel?.(workSessionId);
      const nextStatus = action === "pause" ? "paused" : "cancelled";
      this.db.updateSessionStatus(workSessionId, nextStatus);
      if (action === "cancel") {
        for (const a of this.sideEffects.listApprovals("pending")) {
          if (a.sessionId !== workSessionId || a.kind === "unknown_side_effect") continue;
          this.sideEffects.resolveApproval(a.id, "expired", "Work session cancelled");
          if (a.toolExecutionId && this.sideEffects.getExecution(a.toolExecutionId)?.status === "awaiting_approval") {
            this.sideEffects.transitionExecution(a.toolExecutionId, "rejected", { errorText: "Work session cancelled" });
          }
          this.runtime.emit({ type: "inbox.updated", approvalId: a.id });
        }
      }
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: nextStatus });
      return {
        session: updated, disclosedSideEffects,
        effectTiming: action === "pause" ? "已暂停事务执行；已发生的外部副作用已如实保留与披露。"
          : disclosedSideEffects.length > 0 ? `已取消后续步骤；此前已有 ${disclosedSideEffects.length} 项外部副作用发生或待核实。` : "已取消事务执行（此前未产生外部副作用）。",
      };
    }

    this.gateway?.rebindWorkerSessionIfChanged(workSessionId);
    this.db.updateSessionStatus(workSessionId, "active");
    const updated = this.db.getSession(workSessionId)!;
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });
    if (!activeRun) this.startWorkPass(workSessionId).catch(() => undefined);
    return { session: updated, disclosedSideEffects, effectTiming: "已恢复事务执行。" };
  }

  public getWorkSessionDetail(workSessionId: string) {
    const session = this.db.getSession(workSessionId);
    if (!session) throw new Error(`Work session not found: ${workSessionId}`);
    const state = this.workState(workSessionId);
    const orderedExecutions = [...state.executions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const artifacts = this.listArtifacts(workSessionId);
    return {
      session,
      spec: parseTaskSpec(session.taskSpecJson),
      messages: this.db.listMessages(workSessionId),
      artifacts,
      executions: orderedExecutions,
      factCard: this.buildWorkFactCard(session, { ...state, executions: orderedExecutions }, artifacts),
    };
  }

  private persistUnrecordedToolExecutions(
    workSessionId: string,
    taskRevision: number,
    attemptId: string,
    toolExecutions: readonly ToolExecutionRecord[],
  ): void {
    if (!toolExecutions.length) return;
    const existing = this.sideEffects.listExecutions(workSessionId, 200);
    const existingIds = new Set(existing.map((e) => e.id));
    const existingKeys = new Set(existing.map((e) => e.idempotencyKey).filter((k): k is string => Boolean(k)));

    for (const exec of toolExecutions) {
      if (exec.sessionId && exec.sessionId !== workSessionId) continue;
      if (existingIds.has(exec.id)) continue;
      if (exec.idempotencyKey && existingKeys.has(exec.idempotencyKey)) continue;

      const rawStatus = String(exec.status);
      const normalizedStatus: ToolExecutionStatus = rawStatus === "succeeded" ? "completed" : exec.status;
      const args = exec.args && typeof exec.args === "object" && !Array.isArray(exec.args) ? exec.args : {};
      const argsHash = exec.argsHash || createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16);
      try {
        const created = this.sideEffects.createExecution({
          sessionId: workSessionId,
          messageId: null,
          toolName: exec.toolName,
          args,
          argsHash,
          idempotencyKey: exec.idempotencyKey ?? `${workSessionId}:${attemptId}:${exec.id}`,
          taskId: workSessionId,
          taskRevision,
          attemptId,
          permissionMode: exec.permissionMode ?? "auto_allow",
          status: "pending",
          approvalState: exec.approvalState ?? "not_required",
          executionState: "dispatching",
          sideEffect: Boolean(exec.sideEffect),
          dataClass: exec.dataClass,
        });
        existingIds.add(created.id);
        if (created.idempotencyKey) existingKeys.add(created.idempotencyKey);
        if (normalizedStatus !== "pending" || exec.result !== null || exec.errorText !== null) {
          const executionState = normalizedStatus === "completed"
            ? "succeeded"
            : normalizedStatus === "failed"
              ? "failed"
              : normalizedStatus === "rejected"
                ? "cancelled"
                : normalizedStatus === "unknown"
                  ? "unknown"
                  : "dispatching";
          this.sideEffects.transitionExecution(created.id, normalizedStatus, {
            result: exec.result ?? undefined,
            errorText: exec.errorText,
            approvalState: exec.approvalState ?? (normalizedStatus === "rejected" ? "rejected" : "not_required"),
            executionState,
          });
        }
      } catch {
        // Best-effort fallback persistence; never fail task completion.
      }
    }
  }

  private async runWorkPass(workSessionId: string, token: number, initial = false): Promise<void> {
    if (this.runTokens.get(workSessionId) !== token) return;
    const current = this.db.getSession(workSessionId);
    if (!current || current.status !== "active") return;
    const initSpec = parseTaskSpec(current.taskSpecJson);
    const taskRevision = current.taskRevision ?? 1;
    const ownerGeneration = this.ownerGeneration;
    const updates = initSpec.pendingUpdates.splice(0).map((u) => u.text);
    const hadPendingRevision = initSpec.pendingRevision != null && initSpec.pendingRevision <= taskRevision;
    if (hadPendingRevision) initSpec.pendingRevision = null;
    const prior = this.sideEffects.listExecutions(workSessionId, 12);
    const target = this.executor.resolveExecutionTarget?.({ profile: initSpec.profile ?? "general", explicitExecutor: initSpec.executor }) ?? {
      executorName: this.executor.name,
      budgetCapMode: this.executor.budgetCapMode ?? "hard_cap",
      isExternal: this.executor.name !== "runtime_worker",
    };
    const audience = target.isExternal ? "external_executor" : "worker";
    const resolution = this.cognitiveIndex
      ? resolveConstraints(this.cognitiveIndex, {
          conversationId: initSpec.parentSessionId ?? workSessionId,
          projectId: initSpec.projectId ?? current.projectId ?? null,
          taskKind: initSpec.taskKind ?? current.taskKind ?? null,
          domain: initSpec.domain ?? null,
          taskId: workSessionId,
          taskRevision,
          temporaryOverrides: initSpec.temporaryOverrides,
          sharedSideChatRuleIds: initSpec.sharedSideChatRuleIds,
        }, audience)
      : null;
    const activeTrace = getCurrentTraceContext();
    const attemptTraceId = activeTrace?.traceId ?? newTraceId();
    const attemptSpanId = newSpanId();
    const ownsAttemptRun = !activeTrace?.traceId;
    const attemptCarrier = buildTraceCarrier({ traceId: attemptTraceId, originSpanId: attemptSpanId, rootKind: activeTrace?.rootKind ?? "user_turn" });
    const attempt = this.db.createWorkAttempt({
      taskId: workSessionId,
      taskRevision,
      ownerGeneration,
      executorName: target.executorName,
      budgetCapMode: target.budgetCapMode,
      briefJson: JSON.stringify({
        goal: initSpec.goal,
        projectId: initSpec.projectId ?? null,
        taskKind: initSpec.taskKind ?? null,
        audience,
        appliedRuleIds: resolution?.applied.map((r) => `${r.itemId}@${r.version}`) ?? [],
        overrideCount: resolution?.activeOverrides.length ?? 0,
        _trace: attemptCarrier,
      }),
    });
    if (this.traceStore && ownsAttemptRun) {
      this.traceStore.startRun({
        traceId: attemptTraceId,
        rootKind: "user_turn",
        sessionId: workSessionId,
        taskId: workSessionId,
        taskRevision,
      });
    }
    this.traceStore?.startSpan({
      spanId: attemptSpanId,
      traceId: attemptTraceId,
      parentSpanId: activeTrace?.spanId ?? null,
      kind: "work_attempt",
      name: `work.attempt.${target.executorName}`,
      status: "running",
      sessionId: workSessionId,
      taskId: workSessionId,
      taskRevision,
      attemptId: attempt.id,
      summary: { executorName: target.executorName, budgetCapMode: target.budgetCapMode, audience },
    });
    const finishAttemptTrace = (status: "ok" | "error" | "aborted", patch?: Record<string, unknown>, errorCode?: string | null) => {
      this.traceStore?.finishSpan({
        spanId: attemptSpanId,
        traceId: attemptTraceId,
        status,
        errorCode: errorCode ?? null,
        summaryPatch: patch,
      });
      if (ownsAttemptRun) this.traceStore?.finishRun(attemptTraceId, status);
    };
    this.activeAttempts.set(workSessionId, attempt.id);
    if (resolution && this.feedbackLedger) {
      this.feedbackLedger.recordResolutionDelivery({ taskId: workSessionId, taskRevision, attemptId: attempt.id, resolution });
    }
    const briefBlock = resolution ? formatConstraintsForPrompt(resolution) : "";
    const basePrompt = initial && !updates.length ? `任务目标：${initSpec.goal}` : composeWorkPrompt(initSpec, prior, updates);
    const prompt = briefBlock ? `${briefBlock}\n\n${basePrompt}` : basePrompt;
    if (updates.length || hadPendingRevision) {
      if (updates.length) rememberNotes(initSpec, updates);
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(initSpec));
    }
    const dataClass = resolveEffectiveDataClass([current.dataClass, ...prior.map((e) => e.dataClass)]) as StoredDataClass;
    if (dataClass !== current.dataClass) this.db.updateSessionDataClass(workSessionId, dataClass);
    const WORK_PROGRESS_THROTTLE_MS = 250;
    let lastProgressEmitAt = 0;
    let progressEmitTimer: ReturnType<typeof setTimeout> | null = null;
    const emitLiveWorkProgress = () => {
      try {
        const cur = this.db.getSession(workSessionId);
        if (this.runTokens.get(workSessionId) !== token || cur?.status !== "active") return;
        lastProgressEmitAt = Date.now();
        this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });
      } catch {
        // Ignore progress emission if DB closed during shutdown.
      }
    };
    const scheduleLiveWorkProgress = () => {
      const elapsed = Date.now() - lastProgressEmitAt;
      if (elapsed >= WORK_PROGRESS_THROTTLE_MS) {
        if (progressEmitTimer) { clearTimeout(progressEmitTimer); progressEmitTimer = null; }
        emitLiveWorkProgress();
        return;
      }
      if (!progressEmitTimer) {
        progressEmitTimer = setTimeout(() => {
          progressEmitTimer = null;
          emitLiveWorkProgress();
        }, Math.max(20, WORK_PROGRESS_THROTTLE_MS - elapsed));
        progressEmitTimer.unref?.();
      }
    };
    let result: TaskExecutionResult;
    try {
      result = await runWithTraceContext(
        { traceId: attemptTraceId, spanId: attemptSpanId, rootKind: activeTrace?.rootKind ?? "user_turn", clientRequestId: activeTrace?.clientRequestId },
        () => this.executor.execute({
          workSession: this.db.getSession(workSessionId)!,
          prompt,
          dataClass,
          allowRestrictedModelEgress: initSpec.allowRestrictedModelEgress === true,
          cwd: initSpec.cwd ?? undefined,
          agentId: initSpec.acpAgentId ?? undefined,
          externalConversationId: initSpec.externalConversationId ?? null,
          worktreePath: initSpec.worktreePath ?? null,
          attemptId: attempt.id,
          requireHardBudgetCap: initSpec.requireHardBudgetCap === true,
          isAuthorized: () => {
            try {
              const cur = this.db.getSession(workSessionId);
              return this.runTokens.get(workSessionId) === token
                && Boolean(cur && cur.status === "active")
                && (cur!.taskRevision ?? 1) === taskRevision
                && this.activeAttempts.get(workSessionId) === attempt.id
                && this.ownerGeneration === ownerGeneration;
            } catch {
              return false;
            }
          },
          onProgress: (ev) => {
            if (ev.toolName) scheduleLiveWorkProgress();
          },
        }),
      );
    } catch (err) {
      finishAttemptTrace("error", { error: (err instanceof Error ? err.message : String(err)).slice(0, 300) }, "work_attempt_exception");
      throw err;
    } finally {
      if (progressEmitTimer) {
        clearTimeout(progressEmitTimer);
        progressEmitTimer = null;
      }
    }
    // Await any in-flight ACP steer attempts BEFORE deciding completion so rejected steers stay queued!
    await this.awaitPendingSteers(workSessionId);
    let latest: SessionRecord | null;
    try {
      if (result.toolExecutions.length > 0) {
        this.persistUnrecordedToolExecutions(workSessionId, taskRevision, attempt.id, result.toolExecutions);
      }
      if (result.externalConversationId || result.worktreePath) {
        const curForMeta = this.db.getSession(workSessionId);
        if (curForMeta) {
          const nextMetaSpec = parseTaskSpec(curForMeta.taskSpecJson);
          if (result.externalConversationId) nextMetaSpec.externalConversationId = result.externalConversationId;
          if (result.worktreePath) nextMetaSpec.worktreePath = result.worktreePath;
          this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(nextMetaSpec));
        }
      }
      latest = this.db.getSession(workSessionId);
    } catch {
      return; // Database closed during shutdown
    }
    const staleFence = this.runTokens.get(workSessionId) !== token
      || !latest
      || latest.status !== "active"
      || (latest.taskRevision ?? 1) !== taskRevision
      || this.activeAttempts.get(workSessionId) !== attempt.id
      || this.ownerGeneration !== ownerGeneration;
    if (staleFence) {
      if (result.outputText.trim()) {
        this.commitAttemptDeliverable({
          taskId: workSessionId, attemptId: attempt.id, expectedTaskRevision: taskRevision,
          expectedOwnerGeneration: ownerGeneration, title: `${latest?.title ?? current.title} · 产出报告`,
          content: result.outputText, dataClass: latest?.dataClass ?? dataClass,
        });
      } else {
        this.db.updateWorkAttempt(attempt.id, { status: "superseded", finishedAt: new Date().toISOString() });
      }
      finishAttemptTrace("aborted", { staleFence: true, stopReason: result.stopReason ?? null }, "work_attempt_superseded");
      // If a live update / temporaryOverride bumped taskRevision while active (even with empty note, #10),
      // atomically claim the next pass for that requested pendingRevision instead of stranding in `active`!
      const latestSpec = latest ? parseTaskSpec(latest.taskSpecJson) : null;
      const hasRequestedNewRevision = Boolean(latestSpec?.pendingRevision != null && latestSpec.pendingRevision > taskRevision);
      const hasPendingUpdates = Boolean(latestSpec && latestSpec.pendingUpdates.length > 0);
      if (
        latest
        && latest.status === "active"
        && this.runTokens.get(workSessionId) === token
        && !this.backgroundPaused()
        && (hasRequestedNewRevision || hasPendingUpdates)
      ) {
        return this.runWorkPass(workSessionId, token, false);
      }
      return;
    }
    if (!latest) {
      finishAttemptTrace("aborted", { sessionMissing: true }, "work_session_missing");
      return;
    }

    const spec = parseTaskSpec(latest.taskSpecJson);
    const effectiveDataClass = resolveEffectiveDataClass([latest.dataClass, ...result.toolExecutions.map((e) => e.dataClass)]) as StoredDataClass;
    if (effectiveDataClass !== latest.dataClass) this.db.updateSessionDataClass(workSessionId, effectiveDataClass);
    let state = this.workState(workSessionId, result.toolExecutions);
    const steerPause = this.steerPauseReasons.get(workSessionId) ?? "";
    if (steerPause) this.steerPauseReasons.delete(workSessionId);
    const pauseReason = () => [
      state.blocker,
      steerPause,
      result.pauseDetail
        ? result.pauseDetail
        : result.exhaustedSteps ? "已达到本轮操作步数上限，任务未完成，进度已保存，可以恢复继续。" : "",
      result.error || (result.aborted ? "执行已中断。" : ""),
      this.backgroundPaused() ? "后台执行已暂停。" : "",
    ].filter(Boolean).join("");
    let reason = pauseReason();
    if (!reason && spec.pendingUpdates.length) {
      finishAttemptTrace("ok", { continuedToNextPass: true, stopReason: result.stopReason ?? null });
      return this.runWorkPass(workSessionId, token);
    }

    let savedArtifact: ArtifactRecord | null = null;
    if (!result.aborted && !result.error && result.outputText.trim()) {
      const commit = this.commitAttemptDeliverable({
        taskId: workSessionId, attemptId: attempt.id, expectedTaskRevision: taskRevision,
        expectedOwnerGeneration: ownerGeneration, title: `${latest.title} · 产出报告`,
        content: result.outputText, dataClass: effectiveDataClass, finalStatus: reason ? "paused" : "completed",
      });
      if (!commit.committed) {
        finishAttemptTrace("aborted", { staleFence: true, reason: commit.reason ?? null }, "work_attempt_superseded");
        return;
      }
      savedArtifact = commit.artifact ?? null;
    } else {
      this.db.updateWorkAttempt(attempt.id, {
        status: reason ? "paused" : "completed",
        errorText: result.error ?? null,
        finishedAt: new Date().toISOString(),
      });
    }
    if (savedArtifact && this.feedbackLedger) {
      this.feedbackLedger.recordArtifactOutcome({
        taskId: workSessionId,
        taskRevision: latest.taskRevision ?? taskRevision,
        attemptId: attempt.id,
        artifactId: savedArtifact.id,
        artifactVersion: savedArtifact.version,
      });
    }
    const parent = spec.parentSessionId ? this.db.getSession(spec.parentSessionId) : null;
    let digested = null;
    if (parent && !reason) {
      digested = await this.digestForParent(parent, { ...latest, dataClass: effectiveDataClass }, spec, result.outputText, savedArtifact, state.executions);
      const fresh = this.db.getSession(workSessionId);
      if (this.runTokens.get(workSessionId) !== token || fresh?.status !== "active") {
        finishAttemptTrace("aborted", { staleAfterHandoff: true }, "work_attempt_superseded");
        return;
      }
      // Handoff awaits a separate model call. Neither the ledger nor queued user input is frozen.
      state = this.workState(workSessionId, result.toolExecutions);
      reason = pauseReason();
      if (!reason && parseTaskSpec(fresh.taskSpecJson).pendingUpdates.length) {
        finishAttemptTrace("ok", { continuedToNextPass: true, continuedAfterHandoff: true });
        return this.runWorkPass(workSessionId, token);
      }
    }
    if (reason) digested = { text: `「${latest.title}」已暂停：${reason}`, digestedByCompanion: false };
    const sessionStatus = reason ? "paused" : "completed";
    const finalStatus = state.unknownCount ? "unknown" : sessionStatus;
    const updated: SessionRecord = { ...latest, status: sessionStatus, dataClass: effectiveDataClass };
    const factCard = this.buildWorkFactCard(updated, state, this.listArtifacts(workSessionId));
    if (reason) {
      const currentSpec = parseTaskSpec(this.db.getSession(workSessionId)!.taskSpecJson);
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify({ ...currentSpec, pauseReason: reason }));
    }
    this.db.updateSessionStatus(workSessionId, sessionStatus);
    if (parent && digested) {
      const msg = this.db.insertMessage({
        sessionId: parent.id, role: "assistant", content: digested.text, status: "committed", dataClass: effectiveDataClass,
        metadata: {
          factCard, workSessionCard: { workSessionId, title: latest.title, status: sessionStatus },
          workerDigest: {
            workSessionId, title: latest.title, finalStatus, artifactId: savedArtifact?.id ?? null,
            pauseReason: reason || null, digestedByCompanion: digested.digestedByCompanion,
          },
        },
      });
      this.runtime.emit({ type: "message.created", sessionId: parent.id, message: msg });
    }
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: sessionStatus, factCard });
    finishAttemptTrace(
      result.error ? "error" : result.aborted ? "aborted" : "ok",
      {
        finalStatus,
        stopReason: result.stopReason ?? null,
        artifactId: savedArtifact?.id ?? null,
        toolCount: result.toolExecutions.length,
        pauseReason: reason ? reason.slice(0, 240) : null,
      },
      result.error ? "work_attempt_failed" : null,
    );
  }

  private async digestForParent(
    parent: SessionRecord, work: SessionRecord, spec: WorkTaskSpec,
    output: string, artifact: ArtifactRecord | null, execs: ReturnType<SideEffectLedger["listExecutions"]>
  ): Promise<{ text: string; digestedByCompanion: boolean }> {
    const notice = output.length > 14_000 ? `\n\n[注：以上摘要输入已截断，完整正文共 ${output.length} 字符，请在「待处理与事务」查看对应产物版本]` : "";
    const fallback = output ? `「${work.title}」跑完了：\n\n${output.slice(0, 3600)}${notice}` : `「${work.title}」已完成，但本次没有生成额外正文输出。`;
    if (!this.gateway) return { text: fallback, digestedByCompanion: false };
    let handoffTraceId: string | null = null;
    let handoffSpanId: string | null = null;
    try {
      const scope = this.gateway.getChannelDataScope("companion");
      if (scope === "public_only" && work.dataClass !== "public") return { text: fallback, digestedByCompanion: false };
      let instructions = this.identity ? this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot") : COMPANION_PROTOCOL_PREFIX;
      if (scope !== "full_trust") instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
      instructions += "\n\n[WORKER RESULT HANDOFF]\n你的后台 Worker 刚完成一项委派任务。请用你自己的口吻自然向用户汇报核心结论与产出，如实披露失败步骤或副作用，不要说机械模板句。";
      // R13: Bounded O(limit) recent committed message lookup instead of full-table `listMessages` scan!
      const recent: ModelInputMessage[] = this.db.listRecentCommittedMessages(parent.id, 12)
        .filter((m) => m.content.trim()
          && (scope !== "public_only" || m.dataClass === "public")
          && (spec.allowRestrictedModelEgress === true || m.dataClass !== "restricted"))
        .slice(-6).map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 1200), dataClass: m.dataClass, messageId: m.id }));
      const execLines = execs.slice(0, 20).map((e) => `- ${e.toolName} [${e.status}]${e.sideEffect ? " (sideEffect)" : ""}${e.errorText ? ` error=${e.errorText.slice(0, 240)}` : ""}`);
      const body = [
        "[后台任务汇报素材]", `任务标题：${work.title}`, `任务目标：${spec.goal}`, "执行状态：completed",
        artifact ? `已保存产物：${artifact.title} (v${artifact.version})` : "",
        execLines.length ? `工具执行明细：\n${execLines.join("\n")}` : "", `Worker 输出：\n${output.slice(0, 14_000) || "（无正文输出）"}${notice}`,
      ].filter(Boolean).join("\n");
      let generated = "";
      let finishReason: string | undefined;
      handoffTraceId = newTraceId();
      handoffSpanId = newSpanId();
      if (this.traceStore) {
        this.traceStore.startRun({ traceId: handoffTraceId, rootKind: "work_handoff", sessionId: parent.id, taskId: work.id, taskRevision: work.taskRevision ?? 1 });
        this.traceStore.startSpan({
          spanId: handoffSpanId, traceId: handoffTraceId, kind: "work_handoff", name: "work.handoff_digest", status: "running",
          sessionId: parent.id, taskId: work.id, taskRevision: work.taskRevision ?? 1,
        });
        const latestAttempt = this.db.listWorkAttempts(work.id, 1)[0] ?? null;
        let parsedBrief: unknown = null;
        if (latestAttempt?.briefJson) {
          try { parsedBrief = JSON.parse(latestAttempt.briefJson); } catch { /* ignore */ }
        }
        const parsed = parsedBrief ? parseTraceCarrier(parsedBrief) : { valid: false, carrier: null };
        if (parsed.valid && parsed.carrier) {
          this.traceStore.addLink({
            fromTraceId: parsed.carrier.traceId,
            toTraceId: handoffTraceId,
            fromSpanId: parsed.carrier.originSpanId,
            toSpanId: handoffSpanId,
            relation: "handoff_from",
            metadata: { workSessionId: work.id },
          });
        }
      }
      await runWithTraceContext({ traceId: handoffTraceId, spanId: handoffSpanId, rootKind: "work_handoff" }, async () => {
        for await (const chunk of this.gateway!.streamModel({
          sessionId: parent.id, traceId: handoffTraceId!, spanId: handoffSpanId!, roleSlot: "companion", taskKind: "main_chat", identityHashes: this.identity?.getHashes(),
          instructions, messages: [...recent, { role: "user", content: body, dataClass: work.dataClass }], maxOutputTokens: 1200,
          reasoningEffort: "off", reasoningSummary: false,
          queryPreview: `handoff:${work.title}`, allowRestrictedModelEgress: spec.allowRestrictedModelEgress === true,
          metadata: { cacheLane: "digest" },
        })) {
          if (chunk.type === "delta") generated += chunk.text;
          if (chunk.type === "completed") {
            generated = chunk.text || generated;
            if (chunk.finishReason) finishReason = chunk.finishReason;
          }
        }
      });
      this.traceStore?.finishSpan({ spanId: handoffSpanId, traceId: handoffTraceId, status: "ok", summaryPatch: { finishReason: finishReason ?? null } });
      this.traceStore?.finishRun(handoffTraceId, "ok");
      if (!isTruncatedFinishReason(finishReason) && generated.trim()) {
        return { text: generated.trim() + (notice && !generated.includes(notice.trim()) ? notice : ""), digestedByCompanion: true };
      }
    } catch (err) {
      if (handoffTraceId && handoffSpanId) {
        this.traceStore?.finishSpan({
          spanId: handoffSpanId,
          traceId: handoffTraceId,
          status: "error",
          errorCode: "work_handoff_model_error",
          errorClass: err instanceof Error ? err.name : "Error",
          summaryPatch: { error: err instanceof Error ? err.message.slice(0, 240) : String(err).slice(0, 240) },
        });
        this.traceStore?.finishRun(handoffTraceId, "error");
      }
      /* Fallback cleanly to deterministic output summary */
    }
    return { text: fallback, digestedByCompanion: false };
  }

  private workState(workSessionId: string, turnExecs: TaskExecutionResult["toolExecutions"] = []) {
    const executions = this.sideEffects.listExecutions(workSessionId, 100);
    const ids = new Set(executions.map((e) => e.id));
    // Older unresolved operations must not disappear behind the recent execution limit.
    const older = executions.length === 100 ? this.sideEffects.listUnknownExecutions() : [];
    for (const e of [...older, ...turnExecs]) {
      if (e.sessionId === workSessionId && !ids.has(e.id)) { executions.push(e); ids.add(e.id); }
    }
    const approvals = this.sideEffects.listApprovals("pending").filter((a) => a.sessionId === workSessionId);
    const unknownIds = new Set(executions.filter((e) => e.status === "unknown").map((e) => e.id));
    for (const a of approvals) if (a.kind === "unknown_side_effect") unknownIds.add(a.toolExecutionId ?? a.id);
    const blocker = unknownIds.size ? "外部操作结果未知，须先核实外部结果，不能重复执行或报告完成。" : approvals.length ? "仍有操作等待审批。" : "";
    return { executions, unknownCount: unknownIds.size, blocker };
  }

  private buildWorkFactCard(session: SessionRecord, state: ReturnType<WorkSessionManager["workState"]>, artifacts: ArtifactRecord[]): StructuredFactCard {
    const { executions: execs, unknownCount } = state;
    const succeededCount = execs.filter((e) => e.status === "completed" || (e.status as string) === "succeeded").length;
    const failedCount = execs.filter((e) => e.status === "failed" || e.status === "rejected").length;
    const pendingCount = execs.filter((e) => e.status === "awaiting_approval" || e.status === "pending").length;
    const status: StructuredFactCard["status"] = session.status === "cancelled" ? "cancelled"
      : unknownCount > 0 ? "unknown" : session.status === "paused" ? "paused" : pendingCount > 0 ? "awaiting_approval"
      : failedCount > 0 && succeededCount > 0 ? "partial" : failedCount > 0 ? "failed"
      : session.status === "active" ? "running" : "completed";
    return {
      kind: "work_session", title: `后台事务：${session.title}${unknownCount ? "（需核实外部结果）" : ""}`, status, succeededCount, failedCount, pendingCount, unknownCount,
      items: execs.slice(0, 12).map((e) => ({ label: e.toolName, status: e.status, detail: e.errorText ?? undefined, sideEffect: e.sideEffect })),
      artifacts: artifacts.map((a) => ({ id: a.id, title: `${a.title} (v${a.version})`, kind: a.kind })),
    };
  }

  public createTools(): ToolHandler[] {
    return [
      {
        descriptor: {
          name: "work_session", description: "管理后台 Worker 事务：action=spawn 启动新任务；list 列出事务；update/pause/resume/cancel 控制事务。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["spawn", "list", "update", "pause", "resume", "cancel"] },
              workSessionId: { type: "string", minLength: 3, maxLength: 80 },
              title: { type: "string", minLength: 1, maxLength: 80 },
              goal: { type: "string", minLength: 1, maxLength: 2000 },
              projectId: { type: "string", maxLength: 80 },
              taskKind: { type: "string", maxLength: 80 },
              domain: { type: "string", maxLength: 80 },
              profile: { type: "string", enum: ["general", "coding"] },
              executor: { type: "string", enum: ["internal", "acp", "agy", "claude_code", "codex", "opencode", "custom"] },
              acpAgentId: { type: "string", enum: ["agy", "claude_code", "codex", "opencode", "custom"] },
              cwd: { type: "string", maxLength: 300 },
              temporaryOverride: { type: "string", maxLength: 600 },
              overrideKey: { type: "string", maxLength: 120 },
              suppressKeys: { type: "array", items: { type: "string" } },
              keepPendingClarification: { type: "boolean" },
              clearPendingClarification: { type: "boolean" },
              remainingQuestion: { type: "string", maxLength: 400 },
              note: { type: "string", maxLength: 1000 },
            },
            required: ["action"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const action = String(args.action);
          if (action === "list") {
            const caller = this.db.getSession(ctx.sessionId);
            const isSideCaller = caller?.channel === "web_sidechat";
            // A06: Scope work sessions strictly to caller's visibility (main chat NEVER sees unshared side-chat work sessions!).
            const visibleWorkers = this.db.listSessions("work").filter((w) => {
              const ownerId = w.parentSessionId ?? parseTaskSpec(w.taskSpecJson).parentSessionId ?? null;
              if (isSideCaller) return ownerId === ctx.sessionId;
              return ownerId === ctx.sessionId || ownerId === null;
            });
            const workers = visibleWorkers.map((w) => ({ id: w.id, title: w.title, status: w.status, updatedAt: w.updatedAt }));
            // B: Do NOT write `lastPresentedTaskList` from tool `list` — the LLM may display completed items,
            // reorder, filter, or omit the list in free text. Ordinal fast-path cancel is strictly bound ONLY
            // to system-rendered numbered disambiguation lists where displayed index === taskId!
            return { output: { count: workers.length, workers }, dataClass: "personal" };
          }
          if (action === "spawn") {
            const title = String(args.title ?? "").trim(), goal = String(args.goal ?? "").trim();
            if (!title || !goal) throw new Error("`title` and `goal` are required for action=spawn.");
            const temporaryOverrides = typeof args.temporaryOverride === "string" && args.temporaryOverride.trim()
              ? [{
                  instruction: args.temporaryOverride.trim(),
                  key: typeof args.overrideKey === "string" && args.overrideKey.trim() ? args.overrideKey.trim() : undefined,
                  suppressKeys: Array.isArray(args.suppressKeys) ? args.suppressKeys.map(String) : undefined,
                }]
              : undefined;
            const { workSession, completion } = this.spawnWorkSession({
              parentSessionId: ctx.sessionId, title, goal,
              projectId: typeof args.projectId === "string" ? args.projectId : undefined,
              taskKind: typeof args.taskKind === "string" ? args.taskKind : undefined,
              domain: typeof args.domain === "string" ? args.domain : undefined,
              profile: args.profile === "coding" ? "coding" : "general",
              executor: typeof args.executor === "string" && VALID_EXECUTOR_CHOICES.has(args.executor) ? (args.executor as WorkExecutorChoice) : undefined,
              acpAgentId: typeof args.acpAgentId === "string" ? args.acpAgentId : undefined,
              cwd: typeof args.cwd === "string" ? args.cwd : undefined,
              temporaryOverrides,
              dataClass: ctx.contextDataClass ?? "personal", fromCompanionTool: true,
            });
            completion.catch(() => undefined);
            return { output: { workSessionId: workSession.id, title: workSession.title, status: workSession.status }, dataClass: "personal" };
          }
          const workerId = String(args.workSessionId ?? "").trim();
          if (!workerId) throw new Error("`workSessionId` is required.");
          const temporaryOverride = typeof args.temporaryOverride === "string" && args.temporaryOverride.trim()
            ? {
                instruction: args.temporaryOverride.trim(),
                key: typeof args.overrideKey === "string" && args.overrideKey.trim() ? args.overrideKey.trim() : undefined,
                suppressKeys: Array.isArray(args.suppressKeys) ? args.suppressKeys.map(String) : undefined,
              }
            : undefined;
          return {
            output: this.controlWorkSession(
              workerId,
              action as "update" | "pause" | "resume" | "cancel",
              typeof args.note === "string" ? args.note : undefined,
              {
                ...(temporaryOverride ? { temporaryOverride } : {}),
                ...(args.keepPendingClarification === true ? { keepPendingClarification: true } : {}),
                ...(args.clearPendingClarification === true ? { clearPendingClarification: true } : {}),
                ...(typeof args.remainingQuestion === "string" && args.remainingQuestion.trim() ? { remainingQuestion: args.remainingQuestion.trim() } : {}),
              },
            ),
            dataClass: "personal",
          };
        },
      },
      {
        descriptor: {
          name: "work_request_clarification", description: "当后台任务存在模糊点且无法从已知上下文安全推导时，暂停当前任务并向主对话发起澄清。",
          parameters: { type: "object", properties: { question: { type: "string", minLength: 3, maxLength: 400 }, objective: { type: "boolean" }, reversible: { type: "boolean" }, introducesNewIntent: { type: "boolean" }, answerFromContext: { type: "string", maxLength: 400 } }, required: ["question", "objective", "reversible"], additionalProperties: false },
          defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "personal",
        },
        execute: async (args, ctx) => ({
          output: this.requestClarification(ctx.sessionId, { question: String(args.question ?? ""), objective: Boolean(args.objective), reversible: Boolean(args.reversible), introducesNewIntent: Boolean(args.introducesNewIntent), answerFromContext: typeof args.answerFromContext === "string" ? args.answerFromContext : undefined }),
          dataClass: "personal",
        }),
      },
    ];
  }
}
