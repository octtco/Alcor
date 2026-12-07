import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { MomentRecord, WakeDecision, WakeTraceRecord } from "../types.ts";
import type { IdentityStore } from "./identity.ts";
import type { MemoryStore } from "./memory.ts";
import type { SideChatManager } from "./side_chats.ts";
import type { SpaceStore } from "./spaces.ts";
import type { WakeQueue } from "./wake_scheduler.ts";
import type { KernelToolGateway } from "../kernel/tool_gateway.ts";
import type { ModelConversationItem } from "../types.ts";
import type { TrialGuard } from "../kernel/trial_guard.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "./runtime.ts";

interface RawMoment {
  id: string; bot_id: string; category: MomentRecord["category"]; title: string; content: string; origin_refs_json: string;
  semantic_tokens: string; reaction: MomentRecord["reaction"]; linked_side_chat_id: string | null;
  linked_space_id: string | null; data_class: MomentRecord["dataClass"]; created_at: string; updated_at: string;
}
const embodied = /(?:看(?:着|到)?窗外(?:的)?雨|喝(?:了|着|杯)?咖啡|伸(?:了个)?懒腰|闻到(?:花香|咖啡香)|走在街上|摸着(?:杯子|你的手)|阳光洒在(?:我|脸上)|我(?:的)?(?:手指|眼睛|身体)感到|我.{0,8}喝了?一?杯咖啡)/i;
function tokens(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = normalized.split(/\s+/).filter((s) => s.length > 1);
  const chars = normalized.replace(/\s/g, "");
  for (let i = 0; i < chars.length - 2; i++) words.push(chars.slice(i, i + 3));
  return [...new Set(words)];
}
export type WakeSpawnWorkFn = (input: {
  botId: string;
  parentSessionId: string;
  title: string;
  goal: string;
  spaceId?: string | null;
}) => { workSession: { id: string } };

export class MomentsManager {
  constructor(private readonly db: KernelDatabase, private readonly gateway: KernelGateway,
    private readonly memory: MemoryStore, private readonly sides: SideChatManager,
    private readonly spaces: SpaceStore, private readonly identity: IdentityStore,
    private readonly runtime: AssistantRuntime, private readonly wakes?: WakeQueue,
    private readonly tools?: KernelToolGateway, private readonly trialGuard?: TrialGuard,
    private readonly isSilentWorker?: (sessionId: string) => boolean,
    private readonly onSpawnWork?: WakeSpawnWorkFn) {}
  private map(r: RawMoment): MomentRecord {
    return { id: r.id, botId: r.bot_id, category: r.category, title: r.title, content: r.content,
      originRefs: JSON.parse(r.origin_refs_json), semanticTokens: r.semantic_tokens, reaction: r.reaction,
      linkedSideChatId: r.linked_side_chat_id, linkedSpaceId: r.linked_space_id, dataClass: r.data_class,
      createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listMoments(limit = 50, botId?: string): MomentRecord[] {
    return this.db.raw.query<RawMoment, (string | number)[]>(
      `SELECT * FROM moments ${botId === undefined ? "" : "WHERE bot_id=?"} ORDER BY created_at DESC, rowid DESC LIMIT ?`
    ).all(...(botId === undefined ? [] : [botId]), Math.min(200, Math.max(1, limit))).map((r) => this.map(r));
  }
  getMoment(id: string, botId?: string): MomentRecord | null {
    const row = this.db.raw.query<RawMoment, string[]>(`SELECT * FROM moments WHERE id=? ${botId === undefined ? "" : "AND bot_id=?"}`)
      .get(id, ...(botId === undefined ? [] : [botId]));
    return row ? this.map(row) : null;
  }
  createMoment(input: { botId?: string; title: string; content: string; category?: MomentRecord["category"];
    originRefs?: string[]; dataClass?: MomentRecord["dataClass"] }): MomentRecord {
    const botId = input.botId ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    const content = input.content?.trim(), title = input.title?.trim();
    if (!content || !title || content.length > 3000 || title.length > 120 || embodied.test(content))
      throw new Error("Moment invalid or fabricated embodied experience.");
    if (!Array.isArray(input.originRefs) || input.originRefs.length === 0) throw new Error("Moment requires genuine origin references.");
    const origins = this.db.raw.query<{ bot_id: string }, string[]>(`
      SELECT bot_id FROM (
        SELECT id, bot_id FROM sessions
        UNION ALL SELECT m.id, s.bot_id FROM messages m JOIN sessions s ON s.id=m.session_id
        UNION ALL SELECT id, bot_id FROM memories
        UNION ALL SELECT id, bot_id FROM spaces
        UNION ALL SELECT id, bot_id FROM open_loops
        UNION ALL SELECT a.id, s.bot_id FROM artifacts a JOIN sessions s ON s.id=a.session_id
        UNION ALL SELECT t.id, s.bot_id FROM turn_traces t JOIN sessions s ON s.id=t.session_id
        UNION ALL SELECT id, bot_id FROM wake_events
      ) WHERE id IN (SELECT value FROM json_each(?))`
    ).all(JSON.stringify(input.originRefs));
    if (!origins.length || origins.some((origin) => origin.bot_id !== botId))
      throw new Error("Moment origin references must point to this bot's recorded experience.");
    const signature = tokens(`${title} ${content}`), set = new Set(signature);
    for (const previous of this.listMoments(20, botId)) {
      const prior = new Set(previous.semanticTokens.split(" ").filter(Boolean));
      const intersection = signature.filter((t) => prior.has(t)).length;
      if (intersection / Math.max(1, Math.min(set.size, prior.size)) >= 0.72)
        throw new Error("Moment overlaps a recent post.");
    }
    const id = `moment_${crypto.randomUUID()}`, now = new Date().toISOString();
    this.db.raw.query(`INSERT INTO moments (id,bot_id,category,title,content,origin_refs_json,semantic_tokens,
      data_class,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, botId, input.category ?? "thought", title,
        content, JSON.stringify(input.originRefs), signature.join(" "), input.dataClass ?? "personal", now, now);
    this.db.appendAuditEvent({ eventType: "moment.posted", actor: "agent", dataClass: input.dataClass ?? "personal",
      payload: { id, botId, originRefs: input.originRefs } });
    const moment = this.getMoment(id)!;
    this.runtime.emit({ type: "moment.updated", moment });
    return moment;
  }
  react(id: string, reaction: "resonated" | "indifferent", botId?: string): MomentRecord {
    const moment = this.getMoment(id, botId);
    if (!moment) throw new Error("Moment not found.");
    if (!["resonated", "indifferent"].includes(reaction)) throw new Error("Invalid reaction.");
    this.db.raw.query("UPDATE moments SET reaction=?, updated_at=? WHERE id=?")
      .run(reaction, new Date().toISOString(), id);
    const topic = moment.category, weightKey = this.stateKey(`moment_topic_weight:${topic}`, moment.botId);
    const weight = Number(this.db.getState(weightKey) ?? "0") + (reaction === "resonated" ? 1 : -1);
    this.db.setState(weightKey, String(weight));
    this.db.appendAuditEvent({ eventType: "moment.reacted", actor: "user", dataClass: moment.dataClass,
      payload: { id, botId: moment.botId, reaction, topic, weight } });
    const updated = this.getMoment(id)!;
    this.runtime.emit({ type: "moment.updated", moment: updated });
    return updated;
  }
  toSideChat(id: string, parentSessionId?: string, botId?: string) {
    const moment = this.getMoment(id, botId);
    if (!moment) throw new Error("Moment not found.");
    const side = this.sides.createSideChat({ botId: moment.botId, parentSessionId, topic: moment.title, spaceId: moment.linkedSpaceId });
    this.db.raw.query("UPDATE moments SET linked_side_chat_id=? WHERE id=?").run(side.sessionId, id);
    return side;
  }
  toSpace(id: string, spaceId?: string, botId?: string) {
    const moment = this.getMoment(id, botId);
    if (!moment) throw new Error("Moment not found.");
    const space = spaceId ? this.spaces.getSpace(spaceId, moment.botId) : this.spaces.createSpace({ botId: moment.botId, title: moment.title, owner: "agent" });
    if (!space) throw new Error("Space not found.");
    this.spaces.updateSpace(space.id, { briefMarkdown: `${space.briefMarkdown}\n\n${moment.content}`.trim() });
    this.db.raw.query("UPDATE moments SET linked_space_id=? WHERE id=?").run(space.id, id);
    return this.spaces.getSpaceDetail(space.id);
  }
  private trace(kind: "event_driven" | "free_wake", decision: WakeDecision, reason: string,
    now: Date, botId: string, channelTopic: string | null = null, backoffLevel = 0, seedRefs: string[] = [],
    outputRef: string | null = null, costUsd = 0): WakeTraceRecord {
    // Keep the caller's observed time for deterministic backoff tests and reproducible wake order.
    const trace = this.db.insertWakeTrace({ wakeKind: kind, decision, channelTopic, backoffLevel,
      seedRefs, reason, outputRef, costUsd }, botId);
    if (now.toISOString() !== trace.createdAt)
      this.db.raw.query("UPDATE wake_traces SET created_at=? WHERE id=?").run(now.toISOString(), trace.id);
    const observed = { ...trace, createdAt: now.toISOString() };
    this.runtime.emit({ type: "wake.completed", trace: observed, botId });
    return observed;
  }
  private stateKey(key: string, botId: string): string {
    return botId === DEFAULT_BOT_ID ? key : `bot:${botId}:${key}`;
  }
  public resetOutreachBackoff(botId = DEFAULT_BOT_ID): void {
    for (const key of this.db.raw.query<{ key: string }, [string]>(
      "SELECT key FROM system_state WHERE substr(key, 1, length(?1)) = ?1"
    ).all(this.stateKey("outreach:", botId))) this.db.setState(key.key, "");
  }
  public getBackoffState(topic: string, now = new Date(), botId = DEFAULT_BOT_ID): { level: number; nextAt: string | null; blocked: boolean } {
    const saved = JSON.parse(this.db.getState(this.stateKey(`outreach:${topic}`, botId)) || "null") as { level: number; lastAt: string } | null;
    if (!saved) return { level: 0, nextAt: null, blocked: false };
    const nextAt = new Date(Date.parse(saved.lastAt) + 6 * 3600_000 * 2 ** Math.min(saved.level - 1, 8)).toISOString();
    return { level: saved.level, nextAt, blocked: now < new Date(nextAt) };
  }
  private readTopicWeights(botId: string): Array<{ topic: string; weight: number }> {
    const prefix = this.stateKey("moment_topic_weight:", botId);
    const rows = this.db.raw.query<{ key: string; value: string }, [string]>(
      "SELECT key, value FROM system_state WHERE substr(key, 1, length(?1)) = ?1"
    ).all(prefix);
    return rows
      .map((r) => ({ topic: r.key.slice(prefix.length), weight: Number(r.value) }))
      .filter((r) => r.topic && Number.isFinite(r.weight) && r.weight !== 0)
      .sort((a, b) => b.weight - a.weight);
  }

  private checkOutreachGate(topic: string, now: Date, botId: string, opts?: { ignoreOutreachToggle?: boolean }): {
    allowed: boolean;
    reason: string;
    backoff: { level: number; nextAt: string | null; blocked: boolean };
    quiet: boolean;
    sent: number;
    cap: number;
  } {
    const backoff = this.getBackoffState(topic, now, botId);
    const enabled = opts?.ignoreOutreachToggle || this.db.getState("proactive_outreach_enabled") === "true";
    const hour = now.getHours();
    const quiet = hour >= 22 || hour < 8;
    const today = now.toISOString().slice(0, 10);
    const sent = this.db.raw.query<{ count: number }, [string, string]>(
      "SELECT COUNT(*) AS count FROM wake_traces WHERE bot_id=? AND decision='chat_outreach' AND created_at LIKE ?"
    ).get(botId, `${today}%`)!.count;
    const cap = Number(this.db.getState("proactive_daily_cap") ?? "2");
    const allowed = enabled && !quiet && !backoff.blocked && sent < cap;
    const reason = !enabled ? "Outreach disabled" : quiet ? "Quiet hours" : backoff.blocked ? "Unanswered-topic backoff" : sent >= cap ? "Daily cap" : "Passed outreach gate";
    return { allowed, reason, backoff, quiet, sent, cap };
  }

  private parseWakeJson(raw: string): {
    decision?: string;
    text?: string;
    title?: string;
    goal?: string;
    spaceId?: string;
    targetSessionId?: string;
  } | null {
    const stripped = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    if (!stripped) return null;
    try {
      const parsed = JSON.parse(stripped);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      const braceStart = stripped.indexOf("{");
      const braceEnd = stripped.lastIndexOf("}");
      if (braceStart >= 0 && braceEnd > braceStart) {
        try {
          const parsed = JSON.parse(stripped.slice(braceStart, braceEnd + 1));
          return parsed && typeof parsed === "object" ? parsed : null;
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  public async runEventDrivenWake(now = new Date(), botId = DEFAULT_BOT_ID): Promise<WakeTraceRecord> {
    if (this.db.getState("pause_all_background") === "true" || this.db.getState("restore_paused") === "true")
      return this.trace("event_driven", "skipped_paused", "Background paused", now, botId);
    const primary = this.db.getOrCreatePrimaryBotSession(botId);
    const rows = [
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, [string]>(
        "SELECT id,updated_at,title FROM open_loops WHERE bot_id=? AND status='open' ORDER BY updated_at DESC").all(botId),
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, [string]>(
        "SELECT id,updated_at,title FROM spaces WHERE bot_id=? AND status='active' ORDER BY updated_at DESC").all(botId),
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, [string]>(
        "SELECT id,updated_at,title FROM sessions WHERE bot_id=? AND kind='work' ORDER BY updated_at DESC").all(botId)
        .filter((worker) => !this.isSilentWorker?.(worker.id)),
    ];
    const cursorKey = this.stateKey("event_wake_cursor", botId);
    const previous = this.db.getState(cursorKey);
    for (const row of rows) if (this.wakes && this.db.getState(`state_delta_seen:${row.id}`) !== row.updated_at) {
      this.wakes.enqueueWakeEvent({ botId, kind: "state_delta", dueAt: now.toISOString(), reason: row.title,
        dedupeKey: `state:${row.id}:${row.updated_at}`, payload: { sourceId: row.id, title: row.title } }, now);
      this.db.setState(`state_delta_seen:${row.id}`, row.updated_at);
    }
    if (!this.wakes && rows.length) this.db.setState(cursorKey, now.toISOString());
    const groups = this.wakes?.leaseDueEvents(now, ["state_delta", "followup_timer"], botId) ?? [];
    const timers = groups.flat().filter((event) => event.kind === "followup_timer");
    // Serialize due followup_timers so concurrent wakes never collide on tool turn state
    if (timers.length) {
      void (async () => {
        for (const timer of timers) {
          try {
            await this.runFreeWake(now, { reason: timer.reason,
              spaceId: timer.spaceId, targetSessionId: timer.targetSessionId, isFollowupTimer: true }, botId);
            this.wakes?.complete([timer.id]);
          } catch {
            this.wakes?.complete([timer.id], "failed");
          }
        }
      })();
    }
    const allDeltas = groups.flat().filter((event) => event.kind === "state_delta");
    const deltas = allDeltas.slice(0, 10);
    // Re-queue overflow deltas (#11+) cleanly so they are never silently dropped unseen!
    for (const overflow of allDeltas.slice(10)) {
      this.db.raw.query("UPDATE wake_events SET status='pending',leased_at=NULL,updated_at=? WHERE id=? AND status='leased'")
        .run(now.toISOString(), overflow.id);
    }
    const changed = deltas.map((e) => ({
      id: String(e.payload.sourceId ?? e.id),
      title: String(e.payload.title ?? e.reason),
      spaceId: typeof e.spaceId === "string" ? e.spaceId : typeof e.payload.spaceId === "string" ? e.payload.spaceId : null,
      contentPreview: typeof e.payload.contentPreview === "string" ? e.payload.contentPreview : null,
      source: typeof e.payload.source === "string" ? e.payload.source : null,
      threadKey: typeof e.payload.threadKey === "string" ? e.payload.threadKey : null,
      targetSessionId: e.targetSessionId ?? null,
    }));
    const finish = (trace: WakeTraceRecord) => { this.wakes?.complete(deltas.map((e) => e.id)); return trace; };
    if (!this.wakes) {
      for (const r of rows.filter((row) => !previous || row.updated_at > previous)) {
        changed.push({ id: r.id, title: r.title, spaceId: null, contentPreview: null, source: null, threadKey: null, targetSessionId: null });
      }
    }
    if (!changed.length) return finish(this.trace("event_driven", "silent", "No state delta; zero model tokens.", now, botId));
    const selected = changed[0]!, refs = [...new Set(changed.map((item) => item.id))];
    const summary = changed.slice(0, 10).map((item) => item.title).join("、");
    const topic = `event:${selected.id}`;
    const gate = this.checkOutreachGate(topic, now, botId);

    // Ask Companion to evaluate the state deltas subjectively under code-enforced guardrails.
    const scope = this.gateway.getChannelDataScope("companion");
    let cost = 0;
    let parsed: ReturnType<MomentsManager["parseWakeJson"]> = null;
    if (scope !== "public_only") {
      try {
        let instructions = this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot", botId);
        if (scope === "work_only") instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
        const recent = scope === "full_trust"
          ? this.db.listMessages(primary.id).filter((m) => m.status === "committed" && m.dataClass !== "restricted")
              .slice(-4).map((m) => `${m.role}: ${m.content.slice(0, 180)}`)
          : [];
        const deltaLines = changed.slice(0, 10).map((item) => [
          `- ${item.title}`,
          item.source ? `(source=${item.source}${item.threadKey ? `:${item.threadKey}` : ""})` : "",
          item.spaceId ? `[space=${item.spaceId}]` : "",
          item.contentPreview ? `预览：${item.contentPreview.slice(0, 240)}` : "",
        ].filter(Boolean).join(" "));
        const prompt = [
          `你刚收到以下状态变化 / 外部线索（Slow Path 唤醒）：`,
          deltaLines.join("\n"),
          recent.length ? `近期主对话氛围：\n${recent.join("\n")}` : "",
          `当前系统硬护栏状态：${gate.allowed ? "允许主动发对话消息 (chat)" : `当前禁止主动弹窗打扰 (${gate.reason})，但允许 silent / note / moment / work`}。`,
          `请用你的判断力与自己的语气决定如何处理，只输出 JSON：`,
          `{"decision":"silent|note|moment|chat|work","title":"简短标题","text":"用你自然口吻写的内容","goal":"仅 work 时填写后台任务目标","spaceId":"可选"}`,
          `如果是无关噪音就选 silent；想顺手聊或提醒就选 chat；想留一条思考/备忘动态就选 moment；需要后台干活就选 work。`,
        ].filter(Boolean).join("\n\n");
        let output = "";
        for await (const chunk of this.gateway.streamModel({
          sessionId: primary.id, roleSlot: "companion", pool: "background_research", taskKind: "moment_wake",
          identityHashes: this.identity.getHashes(botId), instructions,
          messages: [{ role: "user", content: prompt, dataClass: "personal" }],
          maxOutputTokens: 450, metadata: { trustedConversation: true, cacheLane: "wake" },
          queryPreview: `event_wake:${selected.title.slice(0, 40)}`,
        })) {
          if (chunk.type === "delta") output += chunk.text;
          if (chunk.type === "completed") { output = chunk.text || output; cost += chunk.usage.estimatedCostUsd; }
        }
        parsed = this.parseWakeJson(output);
      } catch {
        parsed = null;
      }
    }

    if (parsed?.decision) {
      const d = parsed.decision;
      const text = parsed.text?.trim() ?? "";
      const title = parsed.title?.trim() || selected.title;
      const targetSpaceId = parsed.spaceId && this.spaces.getSpace(parsed.spaceId, botId)
        ? parsed.spaceId : selected.spaceId;
      if (d === "silent") {
        return finish(this.trace("event_driven", "silent", text || "Companion chose to stay silent on state delta.", now, botId, topic, gate.backoff.level, refs, null, cost));
      }
      if (d === "note" && text) {
        const res = this.memory.addMemory({ botId, kind: "hypothesis", subject: "agent", content: text, sourceRefs: refs, dataClass: "personal" });
        return finish(this.trace("event_driven", "note_recorded", "Companion recorded state delta note.", now, botId, topic, gate.backoff.level, refs, res.memory?.id ?? null, cost));
      }
      if (d === "work" && this.onSpawnWork && (parsed.goal?.trim() || text)) {
        const targetId = selected.targetSessionId && this.db.getSession(selected.targetSessionId)?.botId === botId
          ? selected.targetSessionId : primary.id;
        const { workSession } = this.onSpawnWork({
          botId, parentSessionId: targetId, title, goal: parsed.goal?.trim() || text, spaceId: targetSpaceId,
        });
        return finish(this.trace("event_driven", "note_recorded", `Companion spawned Worker for state delta (${workSession.id}).`, now, botId, topic, gate.backoff.level, refs, workSession.id, cost));
      }
      if (d === "chat" && text && gate.allowed) {
        const targetId = parsed.targetSessionId && this.db.getSession(parsed.targetSessionId)?.botId === botId
          ? parsed.targetSessionId
          : selected.targetSessionId && this.db.getSession(selected.targetSessionId)?.botId === botId
            ? selected.targetSessionId : primary.id;
        const targetSession = this.db.getSession(targetId) ?? primary;
        const msg = this.db.insertMessage({ sessionId: targetSession.id, role: "assistant", status: "committed",
          content: text, dataClass: targetSession.dataClass,
          metadata: { proactive: true, channelTopic: topic, sourceRefs: refs, spaceId: targetSpaceId } });
        this.runtime.emit({ type: "message.created", sessionId: targetSession.id, message: msg });
        this.db.setState(this.stateKey(`outreach:${topic}`, botId), JSON.stringify({ level: gate.backoff.level + 1, lastAt: now.toISOString() }));
        return finish(this.trace("event_driven", "chat_outreach", "Companion proactively reached out on state delta.", now, botId,
          topic, gate.backoff.level + 1, refs, msg.id, cost));
      }
      if ((d === "moment" || d === "chat") && text) {
        try {
          const moment = this.createMoment({ title, content: text, botId, category: "follow_up", originRefs: refs });
          return finish(this.trace("event_driven", "moment_posted", d === "chat" ? gate.reason : "Companion posted follow-up moment.", now, botId, topic, gate.backoff.level, refs, moment.id, cost));
        } catch {
          return finish(this.trace("event_driven", gate.backoff.blocked ? "skipped_backoff" : gate.quiet ? "skipped_quiet_hours" : "silent",
            gate.reason, now, botId, topic, gate.backoff.level, refs, null, cost));
        }
      }
    }

    // Fallback when model returned non-JSON (e.g. default MockModelProvider or budget/public_only)
    if (gate.allowed) {
      const msg = this.db.insertMessage({ sessionId: primary.id, role: "assistant", status: "committed",
        content: `「${summary}」有新进展${selected.contentPreview ? `：${selected.contentPreview.slice(0, 140)}` : ""}，要不要一起看看？`,
        dataClass: primary.dataClass,
        metadata: { proactive: true, channelTopic: topic, sourceRefs: refs, spaceId: selected.spaceId } });
      this.runtime.emit({ type: "message.created", sessionId: primary.id, message: msg });
      this.db.setState(this.stateKey(`outreach:${topic}`, botId), JSON.stringify({ level: gate.backoff.level + 1, lastAt: now.toISOString() }));
      return finish(this.trace("event_driven", "chat_outreach", "State delta passed outreach gate.", now, botId,
        topic, gate.backoff.level + 1, refs, msg.id, cost));
    }
    try {
      const moment = this.createMoment({ title: selected.title, content: `关于「${summary}」的状态有新变化${selected.contentPreview ? `：${selected.contentPreview.slice(0, 140)}` : ""}，留在这里备查。`,
        botId, category: "follow_up", originRefs: refs });
      return finish(this.trace("event_driven", "moment_posted", gate.reason, now, botId, topic, gate.backoff.level, refs, moment.id, cost));
    } catch { return finish(this.trace("event_driven", gate.backoff.blocked ? "skipped_backoff" : gate.quiet ? "skipped_quiet_hours" : "silent",
      gate.reason, now, botId, topic, gate.backoff.level, refs, null, cost)); }
  }
  public async runFreeWake(now = new Date(), focus?: { reason: string; spaceId: string | null;
    targetSessionId: string | null; isFollowupTimer?: boolean }, botId = DEFAULT_BOT_ID): Promise<WakeTraceRecord> {
    const primary = this.db.getOrCreatePrimaryBotSession(botId);
    if (focus && ((focus.spaceId && !this.spaces.getSpace(focus.spaceId, botId)) ||
      (focus.targetSessionId && this.db.getSession(focus.targetSessionId)?.botId !== botId)))
      throw new Error("Wake focus not found for bot.");
    const scope = this.gateway.getChannelDataScope("companion");
    const notes = scope === "public_only" ? [] : this.memory.listMemories({ botId, subject: "agent", status: "active" }).slice(0, 5);
    const recent = scope !== "full_trust" ? [] : this.db.listMessages(primary.id).filter((m) => m.status === "committed" && m.dataClass !== "restricted")
      .slice(-4).map((m) => m.content.slice(0, 160));
    const topicWeights = scope === "public_only" ? [] : this.readTopicWeights(botId);
    const gateTopic = focus?.isFollowupTimer ? `timer:${focus.reason.slice(0, 40)}` : "free_wake";
    const outreachGate = this.checkOutreachGate(gateTopic, now, botId, { ignoreOutreachToggle: focus?.isFollowupTimer === true });
    let decision: WakeDecision = "silent", reason = "Chose to rest", outputRef: string | null = null, cost = 0;
    let crashed = false, usedWebTool = false;
    const wakeTurnId = `wake_${crypto.randomUUID().slice(0, 12)}`;
    try {
      if (this.db.getState("pause_all_background") === "true" || this.db.getState("restore_paused") === "true") {
        decision = "skipped_paused"; reason = "Background paused";
      } else {
        let output = "";
        const allowed = new Set(["web_search", "web_fetch", "space_manage", "memory_save_raw", "skill_upsert", "schedule_wakeup", "wakeup_manage"]);
        const descriptors = this.tools?.listDescriptors().filter((tool) => allowed.has(tool.name));
        const items: ModelConversationItem[] = [];
        const weightHint = topicWeights.length
          ? `用户历史共鸣偏好（正值表示喜欢，负值表示无感）：${topicWeights.map((w) => `${w.topic}=${w.weight > 0 ? `+${w.weight}` : w.weight}`).join("、")}。`
          : "";
        const chatPermissionHint = outreachGate.allowed
          ? `允许用 "chat" 直接往目标会话（${focus?.targetSessionId ?? primary.id}）自然开口；也可选择 "work" 派发后台任务。`
          : `当前处于免打扰/限流护栏（${outreachGate.reason}），请勿主动打扰，可用 silent / note / moment / work。`;
        const prompt = `${focus?.isFollowupTimer ? "自设闹钟到期唤醒" : "自主探索"}。${scope === "public_only" ? "" : `近期札记：${notes.map((n) => n.content).join("；").slice(0, 1000)}。`}${weightHint}${scope === "full_trust" ? `近期对话：${recent.join("；").slice(0, 500)}。` : ""}${focus && scope !== "public_only" ? `本次焦点：${JSON.stringify(focus)}。` : ""}${chatPermissionHint}可以用工具查证、研究、记录阅读素材或安排后续唤醒。完成后只输出 JSON: {"decision":"silent|note|moment|chat|work|style|soul","text":"...","title":"...","goal":"仅 work 时填写"}。没有真实灵感或无需打扰就 silent。`;
        const promptClass = scope === "public_only" ? "public" : "personal";
        items.push({ type: "message", role: "user", content: prompt, dataClass: promptClass });
        let callsRemaining = 4, rounds = 0;
        while (!output && rounds < 5) {
          rounds++;
          let calls: import("../types.ts").ModelToolCall[] = [];
          let instructions = this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot", botId);
          if (scope === "work_only" || scope === "public_only")
            instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
          for await (const chunk of this.gateway.streamModel({ sessionId: primary.id, roleSlot: "companion",
            pool: "background_research", taskKind: "moment_wake", stepIndex: rounds,
            identityHashes: this.identity.getHashes(botId), instructions,
            messages: [{ role: "user", content: prompt, dataClass: promptClass }], items,
            tools: descriptors?.length ? descriptors : undefined, maxOutputTokens: 450,
            metadata: { trustedConversation: true, cacheLane: "wake" }, queryPreview: "free wake" })) {
            if (chunk.type === "delta") output += chunk.text;
            if (chunk.type === "completed") { output = chunk.text || output; cost += chunk.usage.estimatedCostUsd;
              calls = chunk.toolCalls ?? []; }
          }
          if (!this.tools || !calls.length || callsRemaining === 0) break;
          for (const call of calls.slice(0, callsRemaining)) {
            callsRemaining--;
            items.push({ type: "function_call", ...call, dataClass: promptClass });
            if (!allowed.has(call.name)) {
              items.push({ type: "function_call_output", callId: call.callId, output: "Tool not allowed in exploration.", dataClass: promptClass });
              continue;
            }
            if (call.name === "web_search" || call.name === "web_fetch") usedWebTool = true;
            let response: string, responseClass: ModelConversationItem["dataClass"] = "personal";
            try {
              const args = JSON.parse(call.argumentsJson) as Record<string, unknown>;
              if (call.name === "space_manage") {
                if (args.action === "create") args.owner = "agent";
                if (args.action === "update" && this.spaces.getSpace(String(args.spaceId ?? ""), botId)?.owner !== "agent")
                  throw new Error("Exploration can update only agent-owned Spaces.");
              }
              const result = await this.tools.invoke(call.name, args, {
                sessionId: primary.id, messageId: wakeTurnId, channel: "exploration", contextDataClasses: [promptClass], channelDataScope: scope });
              response = result.outputText;
              responseClass = result.execution.dataClass;
            } catch (error) { response = error instanceof Error ? error.message : String(error); }
            items.push({ type: "function_call_output", callId: call.callId, output: response, dataClass: responseClass });
          }
          output = "";
        }
        this.tools?.clearTurn(primary.id, wakeTurnId);
        const parsed = this.parseWakeJson(output) ?? { decision: "silent" };
        if (!this.parseWakeJson(output)) reason = "Invalid exploration JSON";
        if (parsed.text?.trim() && parsed.decision === "note") {
          const result = this.memory.addMemory({ botId, kind: "hypothesis", subject: "agent", content: parsed.text,
            sourceRefs: notes.map((n) => n.id), dataClass: "personal",
            ...(usedWebTool ? { tier: "raw_material" as const, originSource: "external_web" as const } : {}) });
          if (result.memory) { decision = "note_recorded"; outputRef = result.memory.id; reason = "Recorded exploration note"; }
        } else if (parsed.text?.trim() && parsed.decision === "chat") {
          if (outreachGate.allowed) {
            const targetId = focus?.targetSessionId && this.db.getSession(focus.targetSessionId)?.botId === botId
              ? focus.targetSessionId : primary.id;
            const targetSession = this.db.getSession(targetId) ?? primary;
            const msg = this.db.insertMessage({ sessionId: targetSession.id, role: "assistant", status: "committed",
              content: parsed.text.trim(), dataClass: targetSession.dataClass,
              metadata: { proactive: true, followupTimer: focus?.isFollowupTimer === true, channelTopic: gateTopic, spaceId: focus?.spaceId ?? null } });
            this.runtime.emit({ type: "message.created", sessionId: targetSession.id, message: msg });
            this.db.setState(this.stateKey(`outreach:${gateTopic}`, botId), JSON.stringify({ level: outreachGate.backoff.level + 1, lastAt: now.toISOString() }));
            decision = "chat_outreach"; outputRef = msg.id; reason = focus?.isFollowupTimer ? "Followup timer spoke to target session" : "Proactive chat outreach";
          } else {
            try {
              const moment = this.createMoment({ botId, title: parsed.title || focus?.reason || "一则提醒", content: parsed.text,
                originRefs: notes.map((n) => n.id).length ? notes.map((n) => n.id) : [primary.id] });
              decision = "moment_posted"; outputRef = moment.id; reason = outreachGate.reason;
            } catch {
              decision = outreachGate.quiet ? "skipped_quiet_hours" : outreachGate.backoff.blocked ? "skipped_backoff" : "skipped_cap";
              reason = outreachGate.reason;
            }
          }
        } else if (parsed.decision === "work" && this.onSpawnWork && (parsed.goal?.trim() || parsed.text?.trim())) {
          const targetId = focus?.targetSessionId && this.db.getSession(focus.targetSessionId)?.botId === botId
            ? focus.targetSessionId : primary.id;
          const { workSession } = this.onSpawnWork({
            botId, parentSessionId: targetId,
            title: parsed.title?.trim() || focus?.reason?.slice(0, 60) || "后台自主任务",
            goal: parsed.goal?.trim() || parsed.text!.trim(),
            spaceId: focus?.spaceId ?? null,
          });
          decision = "note_recorded"; outputRef = workSession.id; reason = "Spawned background Worker from wake";
        } else if (parsed.text?.trim() && parsed.decision === "moment") {
          const moment = this.createMoment({ botId, title: parsed.title || "一则随想", content: parsed.text,
            originRefs: notes.map((n) => n.id).length ? notes.map((n) => n.id) : [primary.id] });
          decision = "moment_posted"; outputRef = moment.id; reason = "Posted moment";
        } else if (parsed.text?.trim() && parsed.decision === "style") {
          const revision = this.identity.update("STYLE.md", parsed.text, "agent_auto", "Free wake reflection", notes.map((n) => n.id), botId);
          decision = "style_updated"; outputRef = revision.id; reason = "Updated STYLE.md";
        } else if (parsed.text?.trim() && parsed.decision === "soul") {
          const revision = this.identity.propose("SOUL.md", parsed.text, primary.id, "Free wake reflection", notes.map((n) => n.id), botId);
          decision = "soul_proposed"; outputRef = revision.id; reason = "Proposed SOUL.md update";
        }
      }
    } catch (err) { reason = err instanceof Error ? err.message : String(err);
      crashed = true;
      if (!/budget|egress/i.test(reason))
        try { this.trialGuard?.recordRuntimeException(err); } catch { /* keep wake trace available */ }
      if (/budget/i.test(reason)) decision = "skipped_budget"; }
    finally { this.tools?.clearTurn(primary.id, wakeTurnId); }
    if (!crashed) this.trialGuard?.recordRuntimeSuccess();
    const trace = this.trace("free_wake", decision, reason, now, botId, null, 0, notes.map((n) => n.id), outputRef, cost);
    if (crashed) throw new Error(reason);
    return trace;
  }
}
