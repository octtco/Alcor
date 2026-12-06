import { DEFAULT_BOT_ID } from "../types.ts";
import type { KernelDatabase } from "../kernel/db.ts";
import type { SideEffectLedger } from "../kernel/side_effects.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";
import type { SessionRecord, StoredDataClass, StructuredFactCard } from "../types.ts";
import type { AssistantRuntime, TurnResult } from "./runtime.ts";
import type { KernelGateway } from "../kernel/gateway.ts";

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
  pendingUpdates: Array<{ text: string; createdAt: string; fastPath?: true }>;
  profile?: "general" | "coding";
  clarificationCount?: number;
}

interface SpawnThreadSubscription {
  source: string;
  threadKey: string;
  title?: string;
}

interface RawArtifactRow {
  id: string;
  session_id: string;
  title: string;
  kind: "markdown" | "text" | "json" | "file_ref";
  content: string;
  version: number;
  data_class: StoredDataClass;
  created_at: string;
  updated_at: string;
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
    };
  } catch {
    return { goal: "", parentSessionId: null, pendingUpdates: [] };
  }
}

/**
 * Manages isolated, neutral Work Sessions, versioned Artifacts, and safe control boundaries
 * (`update / pause / cancel / resume`) with honest disclosure of already-executed side effects (v5.4 Section 5 & 9.1).
 */
export class WorkSessionManager {
  private readonly inFlightPasses = new Map<string, boolean>();

  constructor(
    private readonly db: KernelDatabase,
    private readonly sideEffects: SideEffectLedger,
    private readonly runtime: AssistantRuntime,
    private readonly gateway?: KernelGateway,
    private readonly onSpawnSubscribe?: (input: SpawnThreadSubscription & { workSessionId: string; spaceId?: string | null }) => void,
  ) {}

  public saveArtifact(params: {
    sessionId: string;
    title: string;
    kind?: "markdown" | "text" | "json" | "file_ref";
    content: string;
    dataClass?: StoredDataClass;
  }): ArtifactRecord {
    const now = new Date().toISOString();
    const session = this.db.getSession(params.sessionId);
    const dataClass: StoredDataClass = params.dataClass ?? session?.dataClass ?? "personal";
    const safeTitle =
      dataClass === "restricted" ? `受限产物 #${params.sessionId.slice(-4)}` : params.title.trim().slice(0, 120);

    const existingVer = this.db.raw
      .query<{ max_ver: number | null }, [string, string]>(
        "SELECT MAX(version) AS max_ver FROM artifacts WHERE session_id = ? AND title = ?"
      )
      .get(params.sessionId, safeTitle);
    const version = (existingVer?.max_ver ?? 0) + 1;
    const id = `art_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

    this.db.raw
      .query(
        `INSERT INTO artifacts (id, session_id, title, kind, content, version, data_class, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, params.sessionId, safeTitle, params.kind ?? "markdown", params.content, version, dataClass, now, now);

    return this.getArtifact(id)!;
  }

  public getArtifact(id: string): ArtifactRecord | null {
    const row = this.db.raw
      .query<RawArtifactRow, [string]>("SELECT * FROM artifacts WHERE id = ?")
      .get(id);
    return row ? this.mapArtifact(row) : null;
  }

  public listArtifacts(sessionId?: string, botId?: string): ArtifactRecord[] {
    return this.db.raw.query<RawArtifactRow, string[]>(
      `SELECT a.* FROM artifacts a JOIN sessions s ON s.id=a.session_id
       WHERE 1=1 ${sessionId ? "AND a.session_id=?" : ""} ${botId === undefined ? "" : "AND s.bot_id=?"}
       ORDER BY a.updated_at DESC ${sessionId ? "" : "LIMIT 100"}`
    ).all(...(sessionId ? [sessionId] : []), ...(botId === undefined ? [] : [botId])).map((r) => this.mapArtifact(r));
  }

  public spawnWorkSession(params: {
    botId?: string;
    parentSessionId?: string | null;
    title: string;
    goal: string;
    dataClass?: StoredDataClass;
    profile?: "general" | "coding";
    spaceId?: string | null;
    subscribeThread?: SpawnThreadSubscription;
  }): { workSession: SessionRecord; completion: Promise<void> } {
    if (this.db.getState("restore_paused") === "true") {
      throw new Error("数据库恢复暂停期间禁止新建后台事务，请先核实并解除暂停。");
    }
    if (this.db.getState("pause_all_background") === "true") {
      throw new Error("全局后台暂停开关已开启，暂不启动新的后台事务。");
    }
    const parent = params.parentSessionId ? this.db.getSession(params.parentSessionId) : null;
    const botId = params.botId ?? parent?.botId ?? DEFAULT_BOT_ID;
    if (params.parentSessionId && parent?.botId !== botId) throw new Error("Parent session not found.");
    if (params.spaceId && !this.db.raw.query("SELECT 1 FROM spaces WHERE id=? AND bot_id=?").get(params.spaceId, botId))
      throw new Error("Space not found.");

    const dataClass: StoredDataClass = params.dataClass ?? "personal";
    const safeTitle =
      dataClass === "restricted" ? `受限事务 #${crypto.randomUUID().slice(0, 4)}` : params.title.trim().slice(0, 80);
    const spec: WorkTaskSpec = {
      goal: params.goal.trim(),
      parentSessionId: params.parentSessionId ?? null,
      pendingUpdates: [],
      profile: params.profile ?? "general",
      clarificationCount: 0,
    };

    const workSession = this.db.raw.transaction(() => {
      const session = this.db.createSession({
        kind: "work",
        botId,
        title: safeTitle,
        channel: "work",
        dataClass,
        taskSpecJson: JSON.stringify(spec),
      });
      if (params.spaceId) this.db.raw.query("UPDATE sessions SET space_id=? WHERE id=?").run(params.spaceId, session.id);
      if (params.subscribeThread) this.onSpawnSubscribe?.({
        ...params.subscribeThread, workSessionId: session.id, spaceId: params.spaceId,
      });
      return session;
    })();
    this.gateway?.pinWorkerSession(workSession.id);

    // Post an inline live progress card in parent Bot conversation
    if (params.parentSessionId && this.db.getSession(params.parentSessionId)) {
      const cardMsg = this.db.insertMessage({
        sessionId: params.parentSessionId,
        role: "assistant",
        content: `已为你开启独立后台事务「${safeTitle}」，你可以在这里继续聊别的事，或点击卡片展开工作台 / 随时暂停与修改要求。`,
        status: "committed",
        dataClass,
        metadata: {
          workSessionCard: {
            workSessionId: workSession.id,
            title: safeTitle,
            status: "active",
            profile: spec.profile ?? "general",
            spaceId: workSession.spaceId ?? params.spaceId ?? null,
          },
        },
      });
      this.runtime.emit({ type: "message.created", sessionId: params.parentSessionId, message: cardMsg });
    }

    this.runtime.emit({
      type: "work.updated",
      sessionId: workSession.id,
      status: "active",
    });

    const completion = this.runWorkPass(workSession.id, params.goal.trim());
    return { workSession: this.db.getSession(workSession.id)!, completion };
  }

  public deliverFastPathEvent(workSessionId: string, prompt: string): {
    accepted: boolean; queued: boolean; reason: string; completion?: Promise<void>;
  } {
    const session = this.db.getSession(workSessionId);
    if (session?.kind !== "work") return { accepted: false, queued: false, reason: "Worker session not found." };
    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true")
      return { accepted: false, queued: false, reason: "Global background pause or restore pause active." };
    if (session.status === "cancelled")
      return { accepted: false, queued: false, reason: "Worker session is cancelled." };

    if (session.status === "paused" || this.inFlightPasses.has(workSessionId) || this.runtime.isSessionActive(workSessionId)) {
      const spec = parseTaskSpec(session.taskSpecJson);
      const now = new Date().toISOString();
      spec.pendingUpdates.push({ text: prompt, createdAt: now, fastPath: true });
      this.db.raw.query("UPDATE sessions SET task_spec_json = ? WHERE id = ?").run(JSON.stringify(spec), workSessionId);
      if (session.status === "active" && !this.inFlightPasses.has(workSessionId))
        void this.drainUpdatesAfterManualTurn(workSessionId).catch(() => undefined);
      return { accepted: true, queued: true, reason: session.status === "paused"
        ? "Worker is paused; trigger queued for next resume." : "Worker busy; trigger queued for next safe boundary." };
    }

    this.db.updateSessionStatus(workSessionId, "active");
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });
    const completion = this.runWorkPass(workSessionId, prompt, { silentParent: true });
    return { accepted: true, queued: false, reason: "Delivered directly to subscribed Worker via Fast Path.", completion };
  }

  public isFastPathPassActive(workSessionId: string): boolean {
    return this.inFlightPasses.get(workSessionId) === true;
  }

  public requestClarification(workSessionId: string, input: { question: string; objective: boolean;
    reversible: boolean; introducesNewIntent?: boolean; answerFromContext?: string }): { status: "answered" | "paused"; answer?: string } {
    const session = this.db.getSession(workSessionId);
    if (!session || session.kind !== "work") throw new Error("Work session not found.");
    const spec = parseTaskSpec(session.taskSpecJson);
    const knownContext = spec.parentSessionId ? this.db.listMessages(spec.parentSessionId)
      .filter((m) => m.role === "user" && m.status === "committed")
      .some((m) => m.content.includes(input.answerFromContext?.trim() || "\u0000")) : false;
    const risky = /删除|覆盖|支付|提交|推送|授权|购买|发布|转账|不可逆|delete|overwrite|pay|publish|deploy/i.test(input.question);
    const safe = input.objective && input.reversible && !input.introducesNewIntent && !risky &&
      spec.clarificationCount === 0 && knownContext;
    spec.clarificationCount = (spec.clarificationCount ?? 0) + 1;
    this.db.raw.query("UPDATE sessions SET task_spec_json=?,updated_at=? WHERE id=?")
      .run(JSON.stringify(spec), new Date().toISOString(), workSessionId);
    this.db.appendAuditEvent({ eventType: safe ? "work.clarification_internal" : "work.clarification_user_required",
      sessionId: workSessionId, actor: "agent", dataClass: session.dataClass,
      payload: { question: input.question, count: spec.clarificationCount, objective: input.objective, reversible: input.reversible } });
    if (safe) return { status: "answered", answer: input.answerFromContext!.trim() };
    this.runtime.abortSession(workSessionId);
    this.db.updateSessionStatus(workSessionId, "paused");
    if (spec.parentSessionId && !this.isFastPathPassActive(workSessionId)) {
      const message = this.db.insertMessage({ sessionId: spec.parentSessionId, role: "assistant", status: "committed",
        content: `后台事务需要你确认：${input.question}`, dataClass: session.dataClass,
        metadata: { workClarification: { workSessionId, requiresUser: true } } });
      this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message });
    }
    return { status: "paused" };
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
    if (!session || session.kind !== "work") {
      throw new Error(`Work session not found: ${workSessionId}`);
    }

    const now = new Date().toISOString();
    this.db.raw
      .query(
        `INSERT INTO work_control_events (session_id, action, payload_json, applied_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`
      )
      .run(workSessionId, action, JSON.stringify({ note: note ?? null }), now);

    // Honest disclosure of already-executed side effects (v5.4 Section 9.1)
    const disclosedSideEffects = this.sideEffects
      .listExecutions(workSessionId, 100)
      .filter((e) => e.sideEffect && (e.status === "completed" || e.status === "unknown" || e.status === "pending"))
      .map((e) => ({ id: e.id, toolName: e.toolName, status: e.status }));

    if (action === "update") {
      const spec = parseTaskSpec(session.taskSpecJson);
      if (note?.trim()) {
        spec.pendingUpdates.push({ text: note.trim(), createdAt: now });
      }
      this.db.raw
        .query("UPDATE sessions SET task_spec_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(spec), now, workSessionId);

      // If idle & active, dispatch the update at safe boundary right away
      if (session.status === "active" && !this.runtime.isSessionActive(workSessionId) && note?.trim()) {
        this.runWorkPass(workSessionId, `用户补充要求（下一安全边界生效）：${note.trim()}`).catch(() => undefined);
      }

      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: updated.status });
      return {
        session: updated,
        disclosedSideEffects,
        effectTiming: "已即时记录补充要求，将在下一个安全执行边界生效。",
      };
    }

    if (action === "pause") {
      this.runtime.abortSession(workSessionId);
      this.db.updateSessionStatus(workSessionId, "paused");
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "paused" });
      return {
        session: updated,
        disclosedSideEffects,
        effectTiming: "已暂停事务执行；已发生的外部副作用已如实保留与披露。",
      };
    }

    if (action === "cancel") {
      this.runtime.abortSession(workSessionId);
      this.db.updateSessionStatus(workSessionId, "cancelled");
      const updated = this.db.getSession(workSessionId)!;
      this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "cancelled" });
      return {
        session: updated,
        disclosedSideEffects,
        effectTiming:
          disclosedSideEffects.length > 0
            ? `已取消后续步骤；注意此前已有 ${disclosedSideEffects.length} 项外部副作用发生或处于待核实状态，不会伪装成未发生。`
            : "已取消事务执行（此前未产生外部副作用）。",
      };
    }

    // resume
    if (this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") {
      throw new Error("当前处于恢复暂停或全局后台暂停状态，请先解除暂停后再恢复事务。");
    }
    this.db.updateSessionStatus(workSessionId, "active");
    const updated = this.db.getSession(workSessionId)!;
    this.runtime.emit({ type: "work.updated", sessionId: workSessionId, status: "active" });

    const spec = parseTaskSpec(updated.taskSpecJson);
    const batch = this.takePendingUpdates(workSessionId, spec);
    const hasTrigger = batch.some((update) => update.fastPath);
    const resumePrompt = hasTrigger ? batch.map((update) => update.text).join("\n\n")
      : batch.length ? `恢复执行事务，合并最新补充要求：${batch.map((update) => update.text).join("；")}`
        : `继续完成事务目标：${spec.goal}`;
    this.runWorkPass(workSessionId, resumePrompt, { silentParent: hasTrigger }).catch(() => undefined);

    return {
      session: updated,
      disclosedSideEffects,
      effectTiming: "已恢复事务执行。",
    };
  }

  public getWorkSessionDetail(workSessionId: string): {
    session: SessionRecord;
    spec: WorkTaskSpec;
    messages: ReturnType<KernelDatabase["listMessages"]>;
    artifacts: ArtifactRecord[];
    executions: ReturnType<SideEffectLedger["listExecutions"]>;
    factCard: StructuredFactCard;
  } {
    const session = this.db.getSession(workSessionId);
    if (!session) throw new Error(`Work session not found: ${workSessionId}`);
    const executions = this.sideEffects.listExecutions(workSessionId, 100);
    const artifacts = this.listArtifacts(workSessionId);
    const messages = this.db.listMessages(workSessionId);
    const factCard = this.buildWorkFactCard(session, executions, artifacts);
    return {
      session,
      spec: parseTaskSpec(session.taskSpecJson),
      messages,
      artifacts,
      executions,
      factCard,
    };
  }

  private takePendingUpdates(workSessionId: string, spec: WorkTaskSpec): WorkTaskSpec["pendingUpdates"] {
    const batch = spec.pendingUpdates.splice(0);
    if (batch.length) this.db.raw.query("UPDATE sessions SET task_spec_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(spec), new Date().toISOString(), workSessionId);
    return batch;
  }

  private async drainUpdatesAfterManualTurn(workSessionId: string): Promise<void> {
    await this.runtime.waitForSessionIdle(workSessionId);
    const session = this.db.getSession(workSessionId);
    if (session?.status !== "active" || this.inFlightPasses.has(workSessionId) ||
      this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true") return;
    const batch = this.takePendingUpdates(workSessionId, parseTaskSpec(session.taskSpecJson));
    if (batch.length) await this.runWorkPass(workSessionId, batch.map((update) => update.text).join("\n\n"), { silentParent: true });
  }

  private async runWorkPass(workSessionId: string, prompt: string, opts?: { silentParent?: boolean }): Promise<void> {
    const current = this.db.getSession(workSessionId);
    if (!current || current.status !== "active") return;

    this.inFlightPasses.set(workSessionId, opts?.silentParent === true);
    let result: TurnResult;
    try {
      result = await this.runtime.sendMessage({
        sessionId: workSessionId,
        content: prompt,
        dataClass: current.dataClass,
        allowRestrictedModelEgress: current.dataClass === "restricted",
      }).completion;
    } finally {
      this.inFlightPasses.delete(workSessionId);
      if (opts?.silentParent) this.markWorkDeltaSeen(workSessionId);
    }
    const latest = this.db.getSession(workSessionId);
    if (!latest) return;

    // Respect user pause/cancel issued mid-flight
    if (latest.status === "paused" || latest.status === "cancelled") {
      return;
    }

    // Apply any pending update that arrived while this pass was running (safe boundary!)
    const spec = parseTaskSpec(latest.taskSpecJson);
    const backgroundPaused = this.db.getState("restore_paused") === "true" || this.db.getState("pause_all_background") === "true";
    if (spec.pendingUpdates.length > 0 && !result.aborted && !result.error && !backgroundPaused) {
      const batch = this.takePendingUpdates(workSessionId, spec);
      const hasTrigger = batch.some((update) => update.fastPath);
      await this.runWorkPass(
        workSessionId,
        hasTrigger ? batch.map((update) => update.text).join("\n\n")
          : `请在安全边界上按用户补充要求修订结果：${batch.map((update) => update.text).join("；")}`,
        { silentParent: opts?.silentParent || hasTrigger },
      );
      return;
    }

    // Save non-empty final output as versioned Artifact
    let savedArtifact: ArtifactRecord | null = null;
    if (!result.aborted && !result.error && result.assistantMessage.content.trim()) {
      savedArtifact = this.saveArtifact({
        sessionId: workSessionId,
        title: `${latest.title} · 产出报告`,
        kind: "markdown",
        content: result.assistantMessage.content,
        dataClass: latest.dataClass,
      });
    }

    const finalStatus = result.aborted || result.error || (backgroundPaused && spec.pendingUpdates.length > 0) ? "paused" : "completed";
    this.db.updateSessionStatus(workSessionId, finalStatus);
    if (opts?.silentParent) this.markWorkDeltaSeen(workSessionId);

    const updatedSession = this.db.getSession(workSessionId)!;
    const allExecutions = this.sideEffects.listExecutions(workSessionId, 100);
    const allArtifacts = this.listArtifacts(workSessionId);
    const factCard = this.buildWorkFactCard(updatedSession, allExecutions, allArtifacts);

    // Post deterministic fact card + summary back to parent Bot chat
    if (!opts?.silentParent && spec.parentSessionId && this.db.getSession(spec.parentSessionId)) {
      const summaryMsg = this.db.insertMessage({
        sessionId: spec.parentSessionId,
        role: "assistant",
        content:
          finalStatus === "completed"
            ? `事务「${updatedSession.title}」已完成${savedArtifact ? `，已归档产物《${savedArtifact.title}》v${savedArtifact.version}` : ""}。详细真实状态见上方结构化事实卡片。`
            : `事务「${updatedSession.title}」当前状态：${finalStatus}${result.error ? `（原因：${result.error}）` : ""}。`,
        status: "committed",
        dataClass: updatedSession.dataClass,
        metadata: {
          factCard,
          workSessionCard: {
            workSessionId: updatedSession.id,
            title: updatedSession.title,
            status: finalStatus,
            profile: spec.profile ?? "general",
            spaceId: updatedSession.spaceId ?? null,
          },
        },
      });
      this.runtime.emit({ type: "message.created", sessionId: spec.parentSessionId, message: summaryMsg });
    }

    this.runtime.emit({
      type: "work.updated",
      sessionId: workSessionId,
      status: finalStatus,
      factCard,
    });
  }

  private markWorkDeltaSeen(workSessionId: string): void {
    const session = this.db.getSession(workSessionId);
    if (session) this.db.setState(`state_delta_seen:${workSessionId}`, session.updatedAt);
  }

  private buildWorkFactCard(
    session: SessionRecord,
    executions: ReturnType<SideEffectLedger["listExecutions"]>,
    artifacts: ArtifactRecord[]
  ): StructuredFactCard {
    let succeededCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let unknownCount = 0;
    for (const ex of executions) {
      if (ex.status === "completed") succeededCount += 1;
      else if (ex.status === "unknown") unknownCount += 1;
      else if (ex.status === "awaiting_approval" || ex.status === "pending" || ex.status === "planned") pendingCount += 1;
      else failedCount += 1;
    }

    const statusMap: Record<SessionRecord["status"], StructuredFactCard["status"]> = {
      active: "running",
      paused: "paused",
      completed: failedCount > 0 ? "partial" : "completed",
      cancelled: "cancelled",
    };

    return {
      kind: "work_session",
      title: `事务事实报告：${session.title}`,
      status: unknownCount > 0 ? "unknown" : statusMap[session.status],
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
          name: "work_session_spawn",
          description: "委派任务至后台 Work Session。编码任务选 profile=coding，可用 subscribeThread 订阅后续外部事件。",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", minLength: 1, maxLength: 80, description: "事务简短标题" },
              goal: { type: "string", minLength: 4, maxLength: 2000, description: "清晰的任务目标与产出要求" },
              profile: { type: "string", enum: ["general", "coding"] },
              spaceId: { type: "string" },
              subscribeThread: { type: "object", properties: {
                source: { type: "string", minLength: 1, maxLength: 60 },
                threadKey: { type: "string", minLength: 1, maxLength: 160 },
                title: { type: "string", maxLength: 200 },
              }, required: ["source", "threadKey"], additionalProperties: false },
            },
            required: ["title", "goal"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: false,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const parent = this.db.getSession(ctx.sessionId);
          const { workSession, completion } = this.spawnWorkSession({
            parentSessionId: ctx.sessionId,
            title: String(args.title),
            goal: String(args.goal),
            profile: args.profile === "coding" ? "coding" : "general",
            spaceId: typeof args.spaceId === "string" ? args.spaceId : null,
            dataClass: parent?.dataClass ?? "personal",
            subscribeThread: args.subscribeThread as SpawnThreadSubscription | undefined,
          });
          completion.catch(() => undefined);
          return {
            output: { workSessionId: workSession.id, title: workSession.title, status: workSession.status },
            dataClass: workSession.dataClass,
          };
        },
      },
      {
        descriptor: { name: "work_request_clarification", description: "最多一次可逆事实澄清；新意图或不可逆操作由用户确认。",
          parameters: { type: "object", properties: { question: { type: "string" }, objective: { type: "boolean" },
            reversible: { type: "boolean" }, introducesNewIntent: { type: "boolean" }, answerFromContext: { type: "string" } },
            required: ["question", "objective", "reversible"], additionalProperties: false },
          defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal" },
        execute: async (args, ctx) => ({ output: this.requestClarification(ctx.sessionId, {
          question: String(args.question), objective: args.objective === true, reversible: args.reversible === true,
          introducesNewIntent: args.introducesNewIntent === true,
          answerFromContext: typeof args.answerFromContext === "string" ? args.answerFromContext : undefined,
        }) }),
      },
      {
        descriptor: {
          name: "work_session_control",
          description: "控制已有后台 Work Session：补充要求（update）、暂停（pause）、取消（cancel）或恢复（resume）。",
          parameters: {
            type: "object",
            properties: {
              workSessionId: { type: "string", minLength: 4, maxLength: 64 },
              action: { type: "string", enum: ["update", "pause", "cancel", "resume"] },
              note: { type: "string", maxLength: 1000 },
            },
            required: ["workSessionId", "action"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: false,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const workerId = String(args.workSessionId);
          const botId = this.db.getSession(ctx.sessionId)?.botId ?? DEFAULT_BOT_ID;
          if (this.db.getSession(workerId)?.botId !== botId) throw new Error("Work session not found.");
          const res = this.controlWorkSession(
            workerId,
            args.action as "update" | "pause" | "cancel" | "resume",
            typeof args.note === "string" ? args.note : undefined
          );
          return { output: res, dataClass: res.session.dataClass };
        },
      },
    ];
  }

  private mapArtifact(row: RawArtifactRow): ArtifactRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      title: row.title,
      kind: row.kind,
      content: row.content,
      version: row.version,
      dataClass: row.data_class,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
