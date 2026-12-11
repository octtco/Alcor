import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../../kernel/db.ts";
import { resolveEffectiveDataClass, type KernelGateway } from "../../kernel/gateway.ts";
import type { SideEffectLedger, ToolHandler } from "../../kernel/tool_gateway.ts";
import type { ModelInputMessage, SessionRecord, StoredDataClass, StructuredFactCard } from "../../types.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "../core/turn_loop.ts";
import type { TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../extensions/types.ts";
import type { IdentityStore } from "../identity/identity_store.ts";

export interface ArtifactRecord {
  id: string; sessionId: string; title: string; kind: "markdown" | "text" | "json" | "file_ref";
  content: string; version: number; dataClass: StoredDataClass; createdAt: string; updatedAt: string;
}

export interface WorkTaskSpec {
  goal: string; parentSessionId: string | null; pendingUpdates: Array<{ text: string; createdAt: string }>;
  profile?: "general" | "coding"; clarificationCount?: number; allowRestrictedModelEgress?: boolean;
  pendingClarification?: { question: string; requestedAt: string } | null;
}

function parseTaskSpec(raw: string | null): WorkTaskSpec {
  if (!raw) return { goal: "", parentSessionId: null, pendingUpdates: [] };
  try {
    const p = JSON.parse(raw) as Partial<WorkTaskSpec>;
    return {
      goal: typeof p.goal === "string" ? p.goal : "", parentSessionId: typeof p.parentSessionId === "string" ? p.parentSessionId : null,
      pendingUpdates: Array.isArray(p.pendingUpdates) ? p.pendingUpdates : [], profile: p.profile === "coding" ? "coding" : "general",
      clarificationCount: p.clarificationCount ?? 0, allowRestrictedModelEgress: p.allowRestrictedModelEgress === true,
      pendingClarification: p.pendingClarification && typeof p.pendingClarification.question === "string"
        ? { question: p.pendingClarification.question, requestedAt: String(p.pendingClarification.requestedAt ?? "") } : null,
    };
  } catch { return { goal: "", parentSessionId: null, pendingUpdates: [] }; }
}

/** Default built-in TaskExecutor backed by AssistantRuntime (swappable with external Coding Agents). */
export class RuntimeTaskExecutor implements TaskExecutor {
  public readonly name = "runtime_worker";
  constructor(private readonly runtime: AssistantRuntime) {}

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    const res = await this.runtime.sendMessage({
      sessionId: request.workSession.id, content: request.prompt, dataClass: request.dataClass,
      allowRestrictedModelEgress: request.allowRestrictedModelEgress,
    }).completion;
    return { outputText: res.assistantMessage.content, toolExecutions: res.toolExecutions, aborted: res.aborted, error: res.error };
  }

  public cancel(sessionId: string): boolean { return this.runtime.abortSession(sessionId); }
}

/** Isolated background Work Sessions mounted on `TaskExecutor`, with disk-backed versioned artifacts. */
export class WorkSessionManager {
  private readonly artifactsPath: string;
  private artifacts: ArtifactRecord[] = [];
  private readonly running = new Map<string, { token: number; promise: Promise<void> }>();
  private readonly runTokens = new Map<string, number>();
  private executor: TaskExecutor;

  constructor(
    private readonly db: KernelDatabase, private readonly sideEffects: SideEffectLedger, private readonly runtime: AssistantRuntime,
    private readonly gateway?: KernelGateway, private readonly identity?: IdentityStore, executor?: TaskExecutor,
  ) {
    this.executor = executor ?? new RuntimeTaskExecutor(runtime);
    this.artifactsPath = path.join(db.dataDir, "work_artifacts", "index.json");
    if (fs.existsSync(this.artifactsPath)) {
      try { const p = JSON.parse(fs.readFileSync(this.artifactsPath, "utf8")); if (Array.isArray(p)) this.artifacts = p; }
      catch {
        try { fs.copyFileSync(this.artifactsPath, `${this.artifactsPath}.corrupt.${Date.now()}`); } catch { /* best effort */ }
        this.artifacts = [];
      }
    }
  }

  public setTaskExecutor(executor: TaskExecutor): void { this.executor = executor; }
  public async quiesce(timeoutMs = 5000): Promise<boolean> {
    for (const id of this.running.keys()) { this.runTokens.set(id, (this.runTokens.get(id) ?? 0) + 1); this.executor.cancel?.(id); }
    if (!this.running.size) return true;
    return Promise.race([
      Promise.allSettled(Array.from(this.running.values(), (e) => e.promise)).then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), Math.max(100, timeoutMs))),
    ]);
  }
  private startWorkPass(workSessionId: string, prompt: string): Promise<void> {
    const cur = this.running.get(workSessionId), curToken = this.runTokens.get(workSessionId);
    if (cur && cur.token === curToken) return cur.promise;
    const token = (curToken ?? 0) + 1;
    this.runTokens.set(workSessionId, token);
    const prev = cur?.promise.catch(() => undefined) ?? Promise.resolve();
    const promise = prev.then(() => this.runWorkPass(workSessionId, prompt, token)).finally(() => {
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

  public saveArtifact(params: { sessionId: string; title: string; kind?: ArtifactRecord["kind"]; content: string; dataClass?: StoredDataClass }): ArtifactRecord {
    const now = new Date().toISOString();
    const dataClass: StoredDataClass = params.dataClass ?? this.db.getSession(params.sessionId)?.dataClass ?? "personal";
    const safeTitle = dataClass === "restricted" ? `受限产物 #${params.sessionId.slice(-4)}` : params.title.trim().slice(0, 120);
    const version = this.artifacts.filter((a) => a.sessionId === params.sessionId && a.title === safeTitle).reduce((m, a) => Math.max(m, a.version), 0) + 1;
    const record: ArtifactRecord = {
      id: `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`, sessionId: params.sessionId, title: safeTitle,
      kind: params.kind ?? "markdown", content: params.content, version, dataClass, createdAt: now, updatedAt: now,
    };
    this.artifacts.unshift(record);
    this.saveArtifacts();
    return record;
  }

  public listArtifacts(sessionId?: string): ArtifactRecord[] {
    return sessionId ? this.artifacts.filter((a) => a.sessionId === sessionId) : this.artifacts.slice(0, 100);
  }

  public spawnWorkSession(params: {
    parentSessionId?: string | null; title: string; goal: string; dataClass?: StoredDataClass;
    profile?: "general" | "coding"; fromCompanionTool?: boolean; allowRestrictedModelEgress?: boolean;
  }): { workSession: SessionRecord; completion: Promise<void> } {
    if (this.db.getState("restore_paused") === "true") throw new Error("数据库恢复暂停期间禁止新建后台事务，请先核实并解除暂停。");
    if (this.db.getState("pause_all_background") === "true") throw new Error("全局后台暂停开关已开启，暂不启动新的后台事务。");

    const dataClass: StoredDataClass = params.dataClass ?? "personal";
    const safeTitle = dataClass === "restricted" ? `受限事务 #${randomUUID().slice(0, 4)}` : params.title.trim().slice(0, 80);
    const spec: WorkTaskSpec = { goal: params.goal.trim(), parentSessionId: params.parentSessionId ?? null, pendingUpdates: [], profile: params.profile ?? "general", clarificationCount: 0, allowRestrictedModelEgress: params.allowRestrictedModelEgress === true };
    const workSession = this.db.createSession({ kind: "work", title: safeTitle, channel: "work", dataClass, taskSpecJson: JSON.stringify(spec) });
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
    return { workSession: locked, completion: this.startWorkPass(locked.id, `任务目标：${spec.goal}`) };
  }

  public requestClarification(workSessionId: string, input: {
    question: string; objective: boolean; reversible: boolean; introducesNewIntent?: boolean; answerFromContext?: string;
  }): { status: "answered" | "paused"; answer?: string } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error("Work session not found.");
    const spec = parseTaskSpec(session.taskSpecJson);
    const known = spec.parentSessionId
      ? this.db.listMessages(spec.parentSessionId).some((m) => m.role === "user" && m.status === "committed" && m.content.includes(input.answerFromContext?.trim() || "\u0000"))
      : false;
    const risky = /删除|覆盖|支付|提交|推送|授权|购买|发布|转账|不可逆|delete|overwrite|pay|publish|deploy/i.test(input.question);
    const safe = input.objective && input.reversible && !input.introducesNewIntent && !risky && spec.clarificationCount === 0 && known;
    spec.clarificationCount = (spec.clarificationCount ?? 0) + 1;
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.db.appendAuditEvent({ eventType: safe ? "work.clarification_internal" : "work.clarification_user_required", sessionId: workSessionId, actor: "agent", dataClass: session.dataClass, payload: { question: input.question, count: spec.clarificationCount } });
    if (safe) return { status: "answered", answer: input.answerFromContext!.trim() };

    spec.pendingClarification = { question: input.question.trim(), requestedAt: new Date().toISOString() };
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.runTokens.set(workSessionId, (this.runTokens.get(workSessionId) ?? 0) + 1);
    this.executor.cancel?.(workSessionId);
    this.db.updateSessionStatus(workSessionId, "paused");
    if (spec.parentSessionId) {
      const msg = this.db.insertMessage({
        sessionId: spec.parentSessionId, role: "assistant", status: "committed", dataClass: session.dataClass,
        content: `「${session.title}」这边暂停等你确认一下：${input.question}（直接回复我就自动接着跑）`,
        metadata: { workClarification: { workSessionId, requiresUser: true, question: input.question } },
      });
      this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message: msg });
    }
    return { status: "paused" };
  }

  public tryResumePendingClarification(parentSessionId: string, userReply: string) {
    const parent = this.db.getSession(parentSessionId);
    if (!parent || parent.kind !== "bot" || !userReply.trim() || userReply.trimStart().startsWith("[系统通知：")) return null;
    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") return null;
    const waiting = this.db.listSessions("work").filter((s) => s.status === "paused")
      .map((w) => ({ w, spec: parseTaskSpec(w.taskSpecJson) }))
      .filter(({ spec }) => spec.parentSessionId === parentSessionId && Boolean(spec.pendingClarification));
    if (!waiting.length) return null;
    // Direct reply resumes a lone waiting worker; when multiple wait, require explicit title/id match to avoid misrouting.
    const picked = waiting.length === 1 ? waiting[0]! : waiting.find(({ w }) => userReply.includes(w.id) || userReply.includes(w.title));
    if (!picked) return null;
    const { w, spec } = picked, question = spec.pendingClarification!.question;
    spec.pendingClarification = null;
    spec.pendingUpdates.push({ text: `用户已回复澄清问题「${question}」：${userReply.trim()}`, createdAt: new Date().toISOString() });
    this.db.updateSessionTaskSpec(w.id, JSON.stringify(spec));
    this.controlWorkSession(w.id, "resume");
    return { resumedWorkSessionId: w.id, title: w.title, question };
  }

  public deliverApprovedToolOutput(workSessionId: string, toolName: string, outputText: string, dataClass?: StoredDataClass) {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work" || session.status === "cancelled") return { resumed: false, status: session?.status ?? ("cancelled" as const) };
    const nextClass = resolveEffectiveDataClass([session.dataClass, dataClass ?? "public"]) as StoredDataClass;
    if (nextClass !== session.dataClass) this.db.updateSessionDataClass(workSessionId, nextClass);
    const prompt = `[系统通知：用户已批准并执行了工具 ${toolName}]\n执行结果：\n${outputText.slice(0, 24_000)}\n\n请基于上述内容继续完成当前事务目标。`;
    if (session.status === "paused" || session.status === "completed") {
      const spec = parseTaskSpec(session.taskSpecJson);
      spec.pendingUpdates.push({ text: prompt, createdAt: new Date().toISOString() });
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      this.controlWorkSession(workSessionId, "resume");
      return { resumed: true, status: "active" as const };
    }
    this.controlWorkSession(workSessionId, "update", prompt);
    return { resumed: true, status: session.status };
  }

  public controlWorkSession(workSessionId: string, action: "update" | "pause" | "cancel" | "resume", note?: string) {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error(`Work session not found: ${workSessionId}`);
    if (session.status === "cancelled" && action !== "cancel") throw new Error("已取消的事务不可再变更状态。");
    this.db.appendAuditEvent({ eventType: `work.control_${action}`, sessionId: workSessionId, actor: "user", dataClass: session.dataClass, payload: { note: note ?? null } });
    const disclosedSideEffects = this.sideEffects.listExecutions(workSessionId, 100)
      .filter((e) => e.sideEffect && (e.status === "completed" || e.status === "unknown" || e.status === "pending"))
      .map((e) => ({ id: e.id, toolName: e.toolName, status: e.status }));

    if (action === "update") {
      const spec = parseTaskSpec(session.taskSpecJson);
      const activeRun = this.running.get(workSessionId)?.token === this.runTokens.get(workSessionId);
      const dispatchNow = session.status === "active" && !activeRun && Boolean(note?.trim());
      if (note?.trim() && !dispatchNow) spec.pendingUpdates.push({ text: note.trim(), createdAt: new Date().toISOString() });
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      if (dispatchNow) this.startWorkPass(workSessionId, `用户补充要求（下一安全边界生效）：${note!.trim()}`).catch(() => undefined);
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: updated.status });
      return { session: updated, disclosedSideEffects, effectTiming: "已即时记录补充要求，将在下一个安全执行边界生效。" };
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

    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") {
      throw new Error("当前处于恢复暂停或全局后台暂停状态，请先解除暂停后再恢复事务。");
    }
    this.gateway?.rebindWorkerSessionIfChanged(workSessionId);
    this.db.updateSessionStatus(workSessionId, "active");
    const updated = this.db.getSession(workSessionId)!;
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });
    if (this.running.get(workSessionId)?.token !== this.runTokens.get(workSessionId)) {
      const spec = parseTaskSpec(updated.taskSpecJson);
      const batch = spec.pendingUpdates.splice(0);
      if (batch.length) this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      this.startWorkPass(workSessionId, batch.length ? `恢复执行事务，合并最新补充要求：${batch.map((u) => u.text).join("；")}` : `继续完成事务目标：${spec.goal}`).catch(() => undefined);
    }
    return { session: updated, disclosedSideEffects, effectTiming: "已恢复事务执行。" };
  }

  public getWorkSessionDetail(workSessionId: string) {
    const session = this.db.getSession(workSessionId);
    if (!session) throw new Error(`Work session not found: ${workSessionId}`);
    const executions = this.sideEffects.listExecutions(workSessionId, 100);
    const artifacts = this.listArtifacts(workSessionId);
    return { session, spec: parseTaskSpec(session.taskSpecJson), messages: this.db.listMessages(workSessionId), artifacts, executions, factCard: this.buildWorkFactCard(session, executions, artifacts) };
  }

  private async runWorkPass(workSessionId: string, prompt: string, token: number): Promise<void> {
    if (this.runTokens.get(workSessionId) !== token) return;
    const current = this.db.getSession(workSessionId);
    if (!current || current.status !== "active") return;
    const initSpec = parseTaskSpec(current.taskSpecJson);
    const result = await this.executor.execute({ workSession: current, prompt, dataClass: current.dataClass, allowRestrictedModelEgress: initSpec.allowRestrictedModelEgress === true || this.gateway?.getChannelDataScope("worker") === "full_trust" });
    if (this.runTokens.get(workSessionId) !== token) return;
    const latest = this.db.getSession(workSessionId);
    if (!latest || latest.status === "paused" || latest.status === "cancelled") return;

    const spec = parseTaskSpec(latest.taskSpecJson);
    const bgPaused = this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true";
    if (spec.pendingUpdates.length > 0 && !result.aborted && !result.error && !bgPaused) {
      const batch = spec.pendingUpdates.splice(0);
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      await this.runWorkPass(workSessionId, `请在安全边界上按用户补充要求修订结果：${batch.map((u) => u.text).join("；")}`, token);
      return;
    }

    const effectiveDataClass = resolveEffectiveDataClass([latest.dataClass, ...result.toolExecutions.map((e) => e.dataClass)]) as StoredDataClass;
    if (effectiveDataClass !== latest.dataClass) this.db.updateSessionDataClass(workSessionId, effectiveDataClass);
    const savedArtifact = !result.aborted && !result.error && result.outputText.trim()
      ? this.saveArtifact({ sessionId: workSessionId, title: `${latest.title} · 产出报告`, kind: "markdown", content: result.outputText, dataClass: effectiveDataClass })
      : null;
    const hasPendingApproval = this.sideEffects.listApprovals("pending").some((a) => a.sessionId === workSessionId && a.kind !== "unknown_side_effect");
    const finalStatus: SessionRecord["status"] = result.aborted || result.error || hasPendingApproval || (bgPaused && spec.pendingUpdates.length > 0) ? "paused" : "completed";
    const updated = { ...latest, status: finalStatus, dataClass: effectiveDataClass };
    const allExecs = this.sideEffects.listExecutions(workSessionId, 100), allArts = this.listArtifacts(workSessionId);
    const factCard = this.buildWorkFactCard(updated, allExecs, allArts);
    const parent = spec.parentSessionId ? this.db.getSession(spec.parentSessionId) : null;
    const digested = parent ? await this.digestForParent(parent, updated, spec, finalStatus, (savedArtifact?.content || result.outputText || "").trim(), savedArtifact, allExecs, result.error) : null;
    if (this.runTokens.get(workSessionId) !== token || this.db.getSession(workSessionId)?.status === "cancelled") return;
    this.db.updateSessionStatus(workSessionId, finalStatus);
    if (parent && digested) {
      const msg = this.db.insertMessage({
        sessionId: parent.id, role: "assistant", content: digested.text, status: "committed", dataClass: effectiveDataClass,
        metadata: { factCard, workSessionCard: { workSessionId: updated.id, title: updated.title, status: finalStatus }, workerDigest: { workSessionId: updated.id, artifactId: savedArtifact?.id ?? null, digestedByCompanion: digested.digestedByCompanion } },
      });
      this.runtime.emit({ type: "message.created", sessionId: parent.id, message: msg });
    }
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: finalStatus, factCard });
  }

  private async digestForParent(
    parent: SessionRecord, work: SessionRecord, spec: WorkTaskSpec, finalStatus: SessionRecord["status"],
    output: string, artifact: ArtifactRecord | null, execs: ReturnType<SideEffectLedger["listExecutions"]>, error?: string
  ): Promise<{ text: string; digestedByCompanion: boolean }> {
    const fallback = finalStatus === "completed"
      ? (output ? `「${work.title}」跑完了：\n\n${output.slice(0, 3600)}` : `「${work.title}」已完成，但本次没有生成额外正文输出。`)
      : `「${work.title}」暂时停下来了${error ? `（原因：${error}）` : ""}，需要你确认后再继续。`;
    if (!this.gateway) return { text: fallback, digestedByCompanion: false };
    try {
      const scope = this.gateway.getChannelDataScope("companion");
      if (scope === "public_only" && work.dataClass !== "public") return { text: fallback, digestedByCompanion: false };
      let instructions = this.identity ? this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot") : COMPANION_PROTOCOL_PREFIX;
      if (scope !== "full_trust") instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
      instructions += "\n\n[WORKER RESULT HANDOFF]\n你的后台 Worker 刚完成一项委派任务。请用你自己的口吻自然向用户汇报核心结论与产出，如实披露失败步骤或副作用，不要说机械模板句。";
      const recent: ModelInputMessage[] = this.db.listMessages(parent.id)
        .filter((m) => (m.role === "user" || m.role === "assistant") && m.status === "committed" && m.content.trim() && (scope !== "public_only" || m.dataClass === "public"))
        .slice(-6).map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 1200), dataClass: m.dataClass }));
      const execLines = execs.slice(0, 20).map((e) => `- ${e.toolName} [${e.status}]${e.sideEffect ? " (sideEffect)" : ""}${e.errorText ? ` error=${e.errorText.slice(0, 240)}` : ""}`);
      const body = [
        "[后台任务汇报素材]", `任务标题：${work.title}`, `任务目标：${spec.goal}`, `执行状态：${finalStatus}`,
        error ? `错误信息：${error}` : "", artifact ? `已保存产物：${artifact.title} (v${artifact.version})` : "",
        execLines.length ? `工具执行明细：\n${execLines.join("\n")}` : "", `Worker 完整输出：\n${output.slice(0, 14_000) || "（无正文输出）"}`,
      ].filter(Boolean).join("\n");
      let generated = "";
      for await (const chunk of this.gateway.streamModel({
        sessionId: parent.id, roleSlot: "companion", taskKind: "main_chat", identityHashes: this.identity?.getHashes(),
        instructions, messages: [...recent, { role: "user", content: body, dataClass: work.dataClass }], maxOutputTokens: 1200,
        queryPreview: `handoff:${work.title}`, allowRestrictedModelEgress: scope === "full_trust",
        metadata: { cacheLane: "digest", trustedConversation: true },
      })) {
        if (chunk.type === "delta") generated += chunk.text;
        if (chunk.type === "completed") generated = chunk.text || generated;
      }
      if (generated.trim()) return { text: generated.trim(), digestedByCompanion: true };
    } catch { /* Fallback cleanly to deterministic output summary */ }
    return { text: fallback, digestedByCompanion: false };
  }

  private buildWorkFactCard(session: SessionRecord, execs: ReturnType<SideEffectLedger["listExecutions"]>, artifacts: ArtifactRecord[]): StructuredFactCard {
    const succeededCount = execs.filter((e) => e.status === "completed").length, failedCount = execs.filter((e) => e.status === "failed" || e.status === "rejected").length;
    const pendingCount = execs.filter((e) => e.status === "awaiting_approval" || e.status === "pending").length, unknownCount = execs.filter((e) => e.status === "unknown").length;
    const status: StructuredFactCard["status"] = session.status === "cancelled" ? "cancelled"
      : session.status === "paused" ? "paused" : unknownCount > 0 ? "unknown" : pendingCount > 0 ? "awaiting_approval"
      : failedCount > 0 && succeededCount > 0 ? "partial" : failedCount > 0 ? "failed"
      : session.status === "active" ? "running" : "completed";
    return {
      kind: "work_session", title: `后台事务：${session.title}`, status, succeededCount, failedCount, pendingCount, unknownCount,
      items: execs.slice(0, 12).map((e) => ({ label: e.toolName, status: e.status, detail: e.errorText ?? undefined, sideEffect: e.sideEffect })),
      artifacts: artifacts.map((a) => ({ id: a.id, title: `${a.title} (v${a.version})`, kind: a.kind })),
    };
  }

  public createTools(): ToolHandler[] {
    return [
      {
        descriptor: {
          name: "work_session", description: "管理后台 Worker 事务：action=spawn 启动新任务；list 列出事务；update/pause/resume/cancel 控制事务。",
          parameters: { type: "object", properties: { action: { type: "string", enum: ["spawn", "list", "update", "pause", "resume", "cancel"] }, workSessionId: { type: "string", minLength: 3, maxLength: 80 }, title: { type: "string", minLength: 1, maxLength: 80 }, goal: { type: "string", minLength: 1, maxLength: 2000 }, note: { type: "string", maxLength: 1000 } }, required: ["action"], additionalProperties: false },
          defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const action = String(args.action);
          if (action === "list") {
            const workers = this.db.listSessions("work").map((w) => ({ id: w.id, title: w.title, status: w.status, updatedAt: w.updatedAt }));
            return { output: { count: workers.length, workers }, dataClass: "personal" };
          }
          if (action === "spawn") {
            const title = String(args.title ?? "").trim(), goal = String(args.goal ?? "").trim();
            if (!title || !goal) throw new Error("`title` and `goal` are required for action=spawn.");
            const { workSession, completion } = this.spawnWorkSession({ parentSessionId: ctx.sessionId, title, goal, dataClass: ctx.contextDataClass ?? "personal", fromCompanionTool: true });
            completion.catch(() => undefined);
            return { output: { workSessionId: workSession.id, title: workSession.title, status: workSession.status }, dataClass: "personal" };
          }
          const workerId = String(args.workSessionId ?? "").trim();
          if (!workerId) throw new Error("`workSessionId` is required.");
          return { output: this.controlWorkSession(workerId, action as "update" | "pause" | "resume" | "cancel", typeof args.note === "string" ? args.note : undefined), dataClass: "personal" };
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
