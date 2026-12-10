import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import type { SideEffectLedger } from "../kernel/tool_gateway.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";
import type { ModelInputMessage, SessionRecord, StoredDataClass, StructuredFactCard } from "../types.ts";
import type { TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "./extensions/types.ts";
import type { IdentityStore } from "./identity.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "./runtime.ts";

export interface ArtifactRecord {
  id: string;
  sessionId: string;
  title: string;
  kind: "markdown" | "text" | "json" | "file_ref";
  content: string;
  version: number;
  dataClass: StoredDataClass;
  createdAt: string;
  updatedAt: string;
}

export interface WorkTaskSpec {
  goal: string;
  parentSessionId: string | null;
  pendingUpdates: Array<{ text: string; createdAt: string }>;
  profile?: "general" | "coding";
  clarificationCount?: number;
  pendingClarification?: { question: string; requestedAt: string } | null;
}

function parseTaskSpec(raw: string | null): WorkTaskSpec {
  if (!raw) return { goal: "", parentSessionId: null, pendingUpdates: [] };
  try {
    const p = JSON.parse(raw) as Partial<WorkTaskSpec>;
    return {
      goal: typeof p.goal === "string" ? p.goal : "",
      parentSessionId: typeof p.parentSessionId === "string" ? p.parentSessionId : null,
      pendingUpdates: Array.isArray(p.pendingUpdates) ? p.pendingUpdates : [],
      profile: p.profile === "coding" ? "coding" : "general",
      clarificationCount: p.clarificationCount ?? 0,
      pendingClarification:
        p.pendingClarification && typeof p.pendingClarification.question === "string"
          ? { question: p.pendingClarification.question, requestedAt: String(p.pendingClarification.requestedAt ?? "") }
          : null,
    };
  } catch {
    return { goal: "", parentSessionId: null, pendingUpdates: [] };
  }
}

/** Default built-in TaskExecutor backed by AssistantRuntime (swappable with external Coding Agents). */
export class RuntimeTaskExecutor implements TaskExecutor {
  public readonly name = "runtime_worker";
  constructor(private readonly runtime: AssistantRuntime) {}

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    const res = await this.runtime.sendMessage({
      sessionId: request.workSession.id,
      content: request.prompt,
      dataClass: request.dataClass,
      allowRestrictedModelEgress: request.allowRestrictedModelEgress,
    }).completion;
    return {
      outputText: res.assistantMessage.content,
      toolExecutions: res.toolExecutions,
      aborted: res.aborted,
      error: res.error,
    };
  }

  public cancel(sessionId: string): boolean {
    return this.runtime.abortSession(sessionId);
  }
}

/**
 * Manages isolated background Work Sessions directly on top of the `TaskExecutor` extension slot,
 * with disk-backed versioned artifacts and safe control boundaries (`update / pause / cancel / resume`).
 */
export class WorkSessionManager {
  private readonly artifactsPath: string;
  private artifacts: ArtifactRecord[] = [];
  private executor: TaskExecutor;

  constructor(
    private readonly db: KernelDatabase,
    private readonly sideEffects: SideEffectLedger,
    private readonly runtime: AssistantRuntime,
    private readonly gateway?: KernelGateway,
    private readonly identity?: IdentityStore,
    executor?: TaskExecutor,
  ) {
    this.executor = executor ?? new RuntimeTaskExecutor(runtime);
    this.artifactsPath = path.join(db.dataDir, "work_artifacts", "index.json");
    this.loadArtifacts();
  }

  public setTaskExecutor(executor: TaskExecutor): void {
    this.executor = executor;
  }

  private loadArtifacts(): void {
    if (!fs.existsSync(this.artifactsPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.artifactsPath, "utf8"));
      if (Array.isArray(parsed)) this.artifacts = parsed as ArtifactRecord[];
    } catch {
      this.artifacts = [];
    }
  }

  private saveArtifacts(): void {
    const tmp = `${this.artifactsPath}.${randomUUID()}.tmp`;
    fs.mkdirSync(path.dirname(this.artifactsPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(this.artifacts, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.artifactsPath);
  }

  public saveArtifact(params: {
    sessionId: string;
    title: string;
    kind?: ArtifactRecord["kind"];
    content: string;
    dataClass?: StoredDataClass;
  }): ArtifactRecord {
    const now = new Date().toISOString();
    const session = this.db.getSession(params.sessionId);
    const dataClass: StoredDataClass = params.dataClass ?? session?.dataClass ?? "personal";
    const safeTitle =
      dataClass === "restricted" ? `受限产物 #${params.sessionId.slice(-4)}` : params.title.trim().slice(0, 120);
    const version =
      this.artifacts
        .filter((a) => a.sessionId === params.sessionId && a.title === safeTitle)
        .reduce((max, a) => Math.max(max, a.version), 0) + 1;
    const record: ArtifactRecord = {
      id: `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      sessionId: params.sessionId,
      title: safeTitle,
      kind: params.kind ?? "markdown",
      content: params.content,
      version,
      dataClass,
      createdAt: now,
      updatedAt: now,
    };
    this.artifacts.unshift(record);
    this.saveArtifacts();
    return record;
  }

  public listArtifacts(sessionId?: string): ArtifactRecord[] {
    return sessionId ? this.artifacts.filter((a) => a.sessionId === sessionId) : this.artifacts.slice(0, 100);
  }

  public spawnWorkSession(params: {
    parentSessionId?: string | null;
    title: string;
    goal: string;
    dataClass?: StoredDataClass;
    profile?: "general" | "coding";
    fromCompanionTool?: boolean;
  }): { workSession: SessionRecord; completion: Promise<void> } {
    if (this.db.getState("restore_paused") === "true") {
      throw new Error("数据库恢复暂停期间禁止新建后台事务，请先核实并解除暂停。");
    }
    if (this.db.getState("pause_all_background") === "true") {
      throw new Error("全局后台暂停开关已开启，暂不启动新的后台事务。");
    }

    const dataClass: StoredDataClass = params.dataClass ?? "personal";
    const safeTitle =
      dataClass === "restricted" ? `受限事务 #${randomUUID().slice(0, 4)}` : params.title.trim().slice(0, 80);
    const spec: WorkTaskSpec = {
      goal: params.goal.trim(),
      parentSessionId: params.parentSessionId ?? null,
      pendingUpdates: [],
      profile: params.profile ?? "general",
      clarificationCount: 0,
    };

    const workSession = this.db.createSession({
      kind: "work",
      title: safeTitle,
      channel: "work",
      dataClass,
      taskSpecJson: JSON.stringify(spec),
    });

    this.gateway?.pinWorkerSession(workSession.id);
    const lockedSession = this.db.getSession(workSession.id) ?? workSession;
    this.runtime.emit({ type: "work.updated", sessionId: lockedSession.id, status: "active" });

    if (params.parentSessionId && !params.fromCompanionTool) {
      const msg = this.db.insertMessage({
        sessionId: params.parentSessionId,
        role: "assistant",
        content: `已为你开启后台事务「${safeTitle}」，完成后我会把结果和产物汇总给你。`,
        status: "committed",
        dataClass,
        metadata: { workSessionCard: { workSessionId: lockedSession.id, title: safeTitle, status: "active" } },
      });
      this.runtime.emit({ type: "message.created", sessionId: params.parentSessionId, message: msg });
    }

    const completion = this.runWorkPass(lockedSession.id, `任务目标：${spec.goal}`);
    return { workSession: lockedSession, completion };
  }

  public requestClarification(
    workSessionId: string,
    input: { question: string; objective: boolean; reversible: boolean; introducesNewIntent?: boolean; answerFromContext?: string }
  ): { status: "answered" | "paused"; answer?: string } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error("Work session not found.");
    const spec = parseTaskSpec(session.taskSpecJson);
    const knownContext = spec.parentSessionId
      ? this.db
          .listMessages(spec.parentSessionId)
          .filter((m) => m.role === "user" && m.status === "committed")
          .some((m) => m.content.includes(input.answerFromContext?.trim() || "\u0000"))
      : false;
    const risky = /删除|覆盖|支付|提交|推送|授权|购买|发布|转账|不可逆|delete|overwrite|pay|publish|deploy/i.test(input.question);
    const safe =
      input.objective && input.reversible && !input.introducesNewIntent && !risky && spec.clarificationCount === 0 && knownContext;
    spec.clarificationCount = (spec.clarificationCount ?? 0) + 1;
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.db.appendAuditEvent({
      eventType: safe ? "work.clarification_internal" : "work.clarification_user_required",
      sessionId: workSessionId,
      actor: "agent",
      dataClass: session.dataClass,
      payload: { question: input.question, count: spec.clarificationCount },
    });
    if (safe) return { status: "answered", answer: input.answerFromContext!.trim() };

    spec.pendingClarification = { question: input.question.trim(), requestedAt: new Date().toISOString() };
    this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    this.executor.cancel?.(workSessionId);
    this.db.updateSessionStatus(workSessionId, "paused");
    if (spec.parentSessionId) {
      const message = this.db.insertMessage({
        sessionId: spec.parentSessionId,
        role: "assistant",
        status: "committed",
        content: `「${session.title}」这边暂停等你确认一下：${input.question}（直接回复我就自动接着跑）`,
        dataClass: session.dataClass,
        metadata: { workClarification: { workSessionId, requiresUser: true, question: input.question } },
      });
      this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message });
    }
    return { status: "paused" };
  }

  public tryResumePendingClarification(parentSessionId: string, userReply: string): {
    resumedWorkSessionId: string;
    title: string;
    question: string;
  } | null {
    const parent = this.db.getSession(parentSessionId);
    if (!parent || parent.kind !== "bot" || !userReply.trim()) return null;
    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") return null;

    for (const worker of this.db.listSessions("work").filter((w) => w.status === "paused")) {
      const spec = parseTaskSpec(worker.taskSpecJson);
      if (spec.parentSessionId !== parentSessionId || !spec.pendingClarification) continue;
      const question = spec.pendingClarification.question;
      spec.pendingClarification = null;
      spec.pendingUpdates.push({
        text: `用户已回复澄清问题「${question}」：${userReply.trim()}`,
        createdAt: new Date().toISOString(),
      });
      this.db.updateSessionTaskSpec(worker.id, JSON.stringify(spec));
      this.controlWorkSession(worker.id, "resume");
      return { resumedWorkSessionId: worker.id, title: worker.title, question };
    }
    return null;
  }

  public deliverApprovedToolOutput(workSessionId: string, toolName: string, outputText: string): {
    resumed: boolean;
    status: SessionRecord["status"];
  } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work" || session.status === "cancelled") {
      return { resumed: false, status: session?.status ?? "cancelled" };
    }
    const prompt = `[系统通知：用户已批准并执行了工具 ${toolName}]\n执行结果：\n${outputText.slice(0, 24_000)}\n\n请基于上述已批准获取的内容，继续完成当前事务目标。`;
    if (session.status === "paused" || session.status === "completed") {
      const spec = parseTaskSpec(session.taskSpecJson);
      spec.pendingUpdates.push({ text: prompt, createdAt: new Date().toISOString() });
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      this.controlWorkSession(workSessionId, "resume");
      return { resumed: true, status: "active" };
    }
    this.controlWorkSession(workSessionId, "update", prompt);
    return { resumed: true, status: session.status };
  }

  public controlWorkSession(
    workSessionId: string,
    action: "update" | "pause" | "cancel" | "resume",
    note?: string
  ): {
    session: SessionRecord;
    disclosedSideEffects: Array<{ id: string; toolName: string; status: string }>;
    effectTiming: string;
  } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error(`Work session not found: ${workSessionId}`);

    const now = new Date().toISOString();
    this.db.appendAuditEvent({
      eventType: `work.control_${action}`,
      sessionId: workSessionId,
      actor: "user",
      dataClass: session.dataClass,
      payload: { note: note ?? null },
    });

    const disclosedSideEffects = this.sideEffects
      .listExecutions(workSessionId, 100)
      .filter((e) => e.sideEffect && (e.status === "completed" || e.status === "unknown" || e.status === "pending"))
      .map((e) => ({ id: e.id, toolName: e.toolName, status: e.status }));

    if (action === "update") {
      const spec = parseTaskSpec(session.taskSpecJson);
      const dispatchNow = session.status === "active" && !this.runtime.isSessionActive(workSessionId) && Boolean(note?.trim());
      if (note?.trim() && !dispatchNow) spec.pendingUpdates.push({ text: note.trim(), createdAt: now });
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      if (dispatchNow) {
        this.runWorkPass(workSessionId, `用户补充要求（下一安全边界生效）：${note!.trim()}`).catch(() => undefined);
      }
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: updated.status });
      return { session: updated, disclosedSideEffects, effectTiming: "已即时记录补充要求，将在下一个安全执行边界生效。" };
    }

    if (action === "pause" || action === "cancel") {
      this.executor.cancel?.(workSessionId);
      const nextStatus = action === "pause" ? "paused" : "cancelled";
      this.db.updateSessionStatus(workSessionId, nextStatus);
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: nextStatus });
      return {
        session: updated,
        disclosedSideEffects,
        effectTiming:
          action === "pause"
            ? "已暂停事务执行；已发生的外部副作用已如实保留与披露。"
            : disclosedSideEffects.length > 0
              ? `已取消后续步骤；注意此前已有 ${disclosedSideEffects.length} 项外部副作用发生或处于待核实状态，不会伪装成未发生。`
              : "已取消事务执行（此前未产生外部副作用）。",
      };
    }

    // resume
    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") {
      throw new Error("当前处于恢复暂停或全局后台暂停状态，请先解除暂停后再恢复事务。");
    }
    this.gateway?.rebindWorkerSessionIfChanged(workSessionId);
    this.db.updateSessionStatus(workSessionId, "active");
    const updated = this.db.getSession(workSessionId)!;
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });

    const spec = parseTaskSpec(updated.taskSpecJson);
    const batch = spec.pendingUpdates.splice(0);
    if (batch.length) this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
    const resumePrompt = batch.length
      ? `恢复执行事务，合并最新补充要求：${batch.map((u) => u.text).join("；")}`
      : `继续完成事务目标：${spec.goal}`;
    this.runWorkPass(workSessionId, resumePrompt).catch(() => undefined);

    return { session: updated, disclosedSideEffects, effectTiming: "已恢复事务执行。" };
  }

  public getWorkSessionDetail(workSessionId: string) {
    const session = this.db.getSession(workSessionId);
    if (!session) throw new Error(`Work session not found: ${workSessionId}`);
    const executions = this.sideEffects.listExecutions(workSessionId, 100);
    const artifacts = this.listArtifacts(workSessionId);
    const messages = this.db.listMessages(workSessionId);
    return {
      session,
      spec: parseTaskSpec(session.taskSpecJson),
      messages,
      artifacts,
      executions,
      factCard: this.buildWorkFactCard(session, executions, artifacts),
    };
  }

  private async runWorkPass(workSessionId: string, prompt: string): Promise<void> {
    const current = this.db.getSession(workSessionId);
    if (!current || current.status !== "active") return;

    const result = await this.executor.execute({
      workSession: current,
      prompt,
      dataClass: current.dataClass,
      allowRestrictedModelEgress: current.dataClass === "restricted",
    });

    const latest = this.db.getSession(workSessionId);
    if (!latest || latest.status === "paused" || latest.status === "cancelled") return;

    const spec = parseTaskSpec(latest.taskSpecJson);
    const backgroundPaused =
      this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true";
    if (spec.pendingUpdates.length > 0 && !result.aborted && !result.error && !backgroundPaused) {
      const batch = spec.pendingUpdates.splice(0);
      this.db.updateSessionTaskSpec(workSessionId, JSON.stringify(spec));
      await this.runWorkPass(workSessionId, `请在安全边界上按用户补充要求修订结果：${batch.map((u) => u.text).join("；")}`);
      return;
    }

    let savedArtifact: ArtifactRecord | null = null;
    if (!result.aborted && !result.error && result.outputText.trim()) {
      savedArtifact = this.saveArtifact({
        sessionId: workSessionId,
        title: `${latest.title} · 产出报告`,
        kind: "markdown",
        content: result.outputText,
        dataClass: latest.dataClass,
      });
    }

    const finalStatus = result.aborted || result.error || (backgroundPaused && spec.pendingUpdates.length > 0) ? "paused" : "completed";
    this.db.updateSessionStatus(workSessionId, finalStatus);

    const updatedSession = this.db.getSession(workSessionId)!;
    const allExecutions = this.sideEffects.listExecutions(workSessionId, 100);
    const allArtifacts = this.listArtifacts(workSessionId);
    const factCard = this.buildWorkFactCard(updatedSession, allExecutions, allArtifacts);

    if (spec.parentSessionId) {
      const parentSession = this.db.getSession(spec.parentSessionId);
      if (parentSession) {
        const digested = await this.digestWorkerResultForParent({
          parentSession,
          workSession: updatedSession,
          spec,
          finalStatus,
          workerOutput: (savedArtifact?.content || result.outputText || "").trim(),
          savedArtifact,
          executions: allExecutions,
          error: result.error,
        });
        const summaryMsg = this.db.insertMessage({
          sessionId: spec.parentSessionId,
          role: "assistant",
          content: digested.text,
          status: "committed",
          dataClass: updatedSession.dataClass,
          metadata: {
            factCard,
            workSessionCard: { workSessionId: updatedSession.id, title: updatedSession.title, status: finalStatus },
            workerDigest: { workSessionId: updatedSession.id, artifactId: savedArtifact?.id ?? null, digestedByCompanion: digested.digestedByCompanion },
          },
        });
        this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message: summaryMsg });
      }
    }

    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: finalStatus, factCard });
  }

  private async digestWorkerResultForParent(params: {
    parentSession: SessionRecord;
    workSession: SessionRecord;
    spec: WorkTaskSpec;
    finalStatus: SessionRecord["status"];
    workerOutput: string;
    savedArtifact: ArtifactRecord | null;
    executions: ReturnType<SideEffectLedger["listExecutions"]>;
    error?: string;
  }): Promise<{ text: string; digestedByCompanion: boolean }> {
    const { parentSession, workSession, spec, finalStatus, workerOutput, savedArtifact, executions, error } = params;
    const fallbackText =
      finalStatus === "completed"
        ? workerOutput
          ? `「${workSession.title}」跑完了：\n\n${workerOutput.slice(0, 3600)}`
          : `「${workSession.title}」已完成，但本次没有生成额外正文输出。`
        : `「${workSession.title}」暂时停下来了${error ? `（原因：${error}）` : ""}，需要你确认后再继续。`;

    if (!this.gateway) return { text: fallbackText, digestedByCompanion: false };

    try {
      const scope = this.gateway.getChannelDataScope("companion");
      if (scope === "public_only" && workSession.dataClass !== "public") {
        return { text: fallbackText, digestedByCompanion: false };
      }
      let instructions = this.identity
        ? this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot")
        : COMPANION_PROTOCOL_PREFIX;
      if (scope === "work_only" || scope === "public_only") {
        instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
      }
      instructions +=
        "\n\n[WORKER RESULT HANDOFF]\n你的后台 Worker 刚完成一项委派任务。请用你自己的口吻与人设自然向用户汇报结果：\n- 直接给出核心结论、关键细节与实际产出，不要说「请见上方结构化事实卡片」之类的机械模板句；\n- 如实披露失败步骤、待审批项、副作用或遗留问题，绝不隐瞒或编造；\n- 如果产物较长，提炼完整重点并告知已归档的产物名称。";

      const recentParent: ModelInputMessage[] = this.db
        .listMessages(parentSession.id)
        .filter((m) => (m.role === "user" || m.role === "assistant") && m.status === "committed" && m.content.trim())
        .filter((m) => scope !== "public_only" || m.dataClass === "public")
        .slice(-6)
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 1200), dataClass: m.dataClass }));

      const execLines = executions.slice(0, 20).map((e) =>
        `- ${e.toolName} [${e.status}]${e.sideEffect ? " (sideEffect)" : ""}${e.errorText ? ` error=${e.errorText.slice(0, 240)}` : ""}`
      );
      const handoffBody = [
        `[后台任务汇报素材]`,
        `任务标题：${workSession.title}`,
        `任务目标：${spec.goal}`,
        `执行状态：${finalStatus}`,
        error ? `错误信息：${error}` : "",
        savedArtifact ? `已保存产物：${savedArtifact.title} (v${savedArtifact.version})` : "",
        execLines.length > 0 ? `工具执行明细：\n${execLines.join("\n")}` : "",
        `Worker 完整输出：\n${workerOutput.slice(0, 14_000) || "（无正文输出）"}`,
      ]
        .filter(Boolean)
        .join("\n");

      let generated = "";
      for await (const chunk of this.gateway.streamModel({
        sessionId: parentSession.id,
        roleSlot: "companion",
        taskKind: "main_chat",
        identityHashes: this.identity?.getHashes(),
        instructions,
        messages: [...recentParent, { role: "user", content: handoffBody, dataClass: workSession.dataClass }],
        maxOutputTokens: 1200,
        queryPreview: `handoff:${workSession.title}`,
        allowRestrictedModelEgress: workSession.dataClass === "restricted",
        metadata: { cacheLane: "digest", trustedConversation: true },
      })) {
        if (chunk.type === "delta") generated += chunk.text;
        if (chunk.type === "completed") generated = chunk.text || generated;
      }
      const cleaned = generated.trim();
      if (cleaned) return { text: cleaned, digestedByCompanion: true };
    } catch {
      // Fallback cleanly to deterministic worker output summary if budget/egress/provider fails
    }

    return { text: fallbackText, digestedByCompanion: false };
  }

  private buildWorkFactCard(
    session: SessionRecord,
    executions: ReturnType<SideEffectLedger["listExecutions"]>,
    artifacts: ArtifactRecord[]
  ): StructuredFactCard {
    const succeededCount = executions.filter((e) => e.status === "completed").length;
    const failedCount = executions.filter((e) => e.status === "failed" || e.status === "rejected").length;
    const pendingCount = executions.filter((e) => e.status === "awaiting_approval" || e.status === "pending").length;
    const unknownCount = executions.filter((e) => e.status === "unknown").length;

    const status: StructuredFactCard["status"] =
      session.status === "cancelled"
        ? "cancelled"
        : session.status === "paused"
          ? "paused"
          : unknownCount > 0
            ? "unknown"
            : pendingCount > 0
              ? "awaiting_approval"
              : failedCount > 0 && succeededCount > 0
                ? "partial"
                : failedCount > 0
                  ? "failed"
                  : session.status === "active"
                    ? "running"
                    : "completed";

    return {
      kind: "work_session",
      title: `后台事务：${session.title}`,
      status,
      succeededCount,
      failedCount,
      pendingCount,
      unknownCount,
      items: executions.slice(0, 12).map((e) => ({
        label: e.toolName,
        status: e.status,
        detail: e.errorText ?? undefined,
        sideEffect: e.sideEffect,
      })),
      artifacts: artifacts.map((a) => ({ id: a.id, title: `${a.title} (v${a.version})`, kind: a.kind })),
    };
  }

  public createTools(): ToolHandler[] {
    return [
      {
        descriptor: {
          name: "work_session",
          description: "统一管理后台 Worker 事务：action=spawn 启动新任务；list 列出事务；update/pause/resume/cancel 控制指定事务。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["spawn", "list", "update", "pause", "resume", "cancel"] },
              workSessionId: { type: "string", minLength: 3, maxLength: 80 },
              title: { type: "string", minLength: 1, maxLength: 80 },
              goal: { type: "string", minLength: 1, maxLength: 2000 },
              note: { type: "string", maxLength: 1000 },
            },
            required: ["action"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: true,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const action = String(args.action);
          if (action === "list") {
            const workers = this.db.listSessions("work").map((w) => ({
              id: w.id,
              title: w.title,
              status: w.status,
              updatedAt: w.updatedAt,
            }));
            return { output: { count: workers.length, workers }, dataClass: "personal" };
          }
          if (action === "spawn") {
            const title = String(args.title ?? "").trim();
            const goal = String(args.goal ?? "").trim();
            if (!title || !goal) throw new Error("`title` and `goal` are required for action=spawn.");
            const { workSession, completion } = this.spawnWorkSession({
              parentSessionId: ctx.sessionId,
              title,
              goal,
              fromCompanionTool: true,
            });
            completion.catch(() => undefined);
            return { output: { workSessionId: workSession.id, title: workSession.title, status: workSession.status }, dataClass: "personal" };
          }
          const workerId = String(args.workSessionId ?? "").trim();
          if (!workerId) throw new Error("`workSessionId` is required.");
          const res = this.controlWorkSession(workerId, action as "update" | "pause" | "resume" | "cancel", typeof args.note === "string" ? args.note : undefined);
          return { output: res, dataClass: "personal" };
        },
      },
      {
        descriptor: {
          name: "work_request_clarification",
          description: "当后台任务存在模糊点且无法从已知上下文安全推导时，暂停当前任务并向主对话发起澄清。",
          parameters: {
            type: "object",
            properties: {
              question: { type: "string", minLength: 3, maxLength: 400 },
              objective: { type: "boolean" },
              reversible: { type: "boolean" },
              introducesNewIntent: { type: "boolean" },
              answerFromContext: { type: "string", maxLength: 400 },
            },
            required: ["question", "objective", "reversible"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: false,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const res = this.requestClarification(ctx.sessionId, {
            question: String(args.question ?? ""),
            objective: Boolean(args.objective),
            reversible: Boolean(args.reversible),
            introducesNewIntent: Boolean(args.introducesNewIntent),
            answerFromContext: typeof args.answerFromContext === "string" ? args.answerFromContext : undefined,
          });
          return { output: res, dataClass: "personal" };
        },
      },
    ];
  }
}
