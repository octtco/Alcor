import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import type { MomentRecord, WakeDecision, WakeTraceRecord } from "../types.ts";
import type { IdentityStore } from "./identity.ts";
import type { MemoryStore } from "./memory.ts";
import type { SideChatManager } from "./side_chats.ts";
import type { SpaceStore } from "./spaces.ts";
import type { WakeQueue } from "./wake_scheduler.ts";
import type { KernelToolGateway } from "../kernel/tool_gateway.ts";
import type { ModelConversationItem } from "../types.ts";
import type { TrialGuard } from "../kernel/trial_guard.ts";
import { EXECUTION_PROTOCOL_PREFIX, type AssistantRuntime } from "./runtime.ts";

interface RawMoment {
  id: string; category: MomentRecord["category"]; title: string; content: string; origin_refs_json: string;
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
export class MomentsManager {
  constructor(private readonly db: KernelDatabase, private readonly gateway: KernelGateway,
    private readonly memory: MemoryStore, private readonly sides: SideChatManager,
    private readonly spaces: SpaceStore, private readonly identity: IdentityStore,
    private readonly runtime: AssistantRuntime, private readonly wakes?: WakeQueue,
    private readonly tools?: KernelToolGateway, private readonly trialGuard?: TrialGuard,
    private readonly isSilentWorker?: (sessionId: string) => boolean) {}
  private map(r: RawMoment): MomentRecord {
    return { id: r.id, category: r.category, title: r.title, content: r.content,
      originRefs: JSON.parse(r.origin_refs_json), semanticTokens: r.semantic_tokens, reaction: r.reaction,
      linkedSideChatId: r.linked_side_chat_id, linkedSpaceId: r.linked_space_id, dataClass: r.data_class,
      createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listMoments(limit = 50): MomentRecord[] {
    return this.db.raw.query<RawMoment, [number]>("SELECT * FROM moments ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(Math.min(200, Math.max(1, limit))).map((r) => this.map(r));
  }
  getMoment(id: string): MomentRecord | null {
    const row = this.db.raw.query<RawMoment, [string]>("SELECT * FROM moments WHERE id=?").get(id);
    return row ? this.map(row) : null;
  }
  createMoment(input: { title: string; content: string; category?: MomentRecord["category"];
    originRefs?: string[]; dataClass?: MomentRecord["dataClass"] }): MomentRecord {
    const content = input.content?.trim(), title = input.title?.trim();
    if (!content || !title || content.length > 3000 || title.length > 120 || embodied.test(content))
      throw new Error("Moment invalid or fabricated embodied experience.");
    if (!Array.isArray(input.originRefs) || input.originRefs.length === 0) throw new Error("Moment requires genuine origin references.");
    const sourceTables = ["sessions", "messages", "memories", "spaces", "open_loops", "artifacts", "turn_traces", "wake_events"];
    if (!input.originRefs.some((ref) => sourceTables.some((table) =>
      Boolean(this.db.raw.query<{ id: string }, [string]>(`SELECT id FROM ${table} WHERE id=?`).get(ref)))))
      throw new Error("Moment origin references must point to recorded experience.");
    const signature = tokens(`${title} ${content}`), set = new Set(signature);
    for (const previous of this.listMoments(20)) {
      const prior = new Set(previous.semanticTokens.split(" ").filter(Boolean));
      const intersection = signature.filter((t) => prior.has(t)).length;
      if (intersection / Math.max(1, Math.min(set.size, prior.size)) >= 0.72)
        throw new Error("Moment overlaps a recent post.");
    }
    const id = `moment_${crypto.randomUUID()}`, now = new Date().toISOString();
    this.db.raw.query(`INSERT INTO moments (id,category,title,content,origin_refs_json,semantic_tokens,
      data_class,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(id, input.category ?? "thought", title,
        content, JSON.stringify(input.originRefs), signature.join(" "), input.dataClass ?? "personal", now, now);
    this.db.appendAuditEvent({ eventType: "moment.posted", actor: "agent", dataClass: input.dataClass ?? "personal",
      payload: { id, originRefs: input.originRefs } });
    const moment = this.getMoment(id)!;
    this.runtime.emit({ type: "moment.updated", moment });
    return moment;
  }
  react(id: string, reaction: "resonated" | "indifferent"): MomentRecord {
    const moment = this.getMoment(id);
    if (!moment || !["resonated", "indifferent"].includes(reaction)) throw new Error("Invalid reaction.");
    this.db.raw.query("UPDATE moments SET reaction=?, updated_at=? WHERE id=?")
      .run(reaction, new Date().toISOString(), id);
    const topic = moment.category;
    const weight = Number(this.db.getState(`moment_topic_weight:${topic}`) ?? "0") + (reaction === "resonated" ? 1 : -1);
    this.db.setState(`moment_topic_weight:${topic}`, String(weight));
    this.db.appendAuditEvent({ eventType: "moment.reacted", actor: "user", dataClass: moment.dataClass,
      payload: { id, reaction, topic, weight } });
    const updated = this.getMoment(id)!;
    this.runtime.emit({ type: "moment.updated", moment: updated });
    return updated;
  }
  toSideChat(id: string, parentSessionId?: string) {
    const moment = this.getMoment(id);
    if (!moment) throw new Error("Moment not found.");
    const side = this.sides.createSideChat({ parentSessionId, topic: moment.title, spaceId: moment.linkedSpaceId });
    this.db.raw.query("UPDATE moments SET linked_side_chat_id=? WHERE id=?").run(side.sessionId, id);
    return side;
  }
  toSpace(id: string, spaceId?: string) {
    const moment = this.getMoment(id);
    if (!moment) throw new Error("Moment not found.");
    const space = spaceId ? this.spaces.getSpace(spaceId) : this.spaces.createSpace({ title: moment.title, owner: "agent" });
    if (!space) throw new Error("Space not found.");
    this.spaces.updateSpace(space.id, { briefMarkdown: `${space.briefMarkdown}\n\n${moment.content}`.trim() });
    this.db.raw.query("UPDATE moments SET linked_space_id=? WHERE id=?").run(space.id, id);
    return this.spaces.getSpaceDetail(space.id);
  }
  private trace(kind: "event_driven" | "free_wake", decision: WakeDecision, reason: string,
    now: Date, channelTopic: string | null = null, backoffLevel = 0, seedRefs: string[] = [],
    outputRef: string | null = null, costUsd = 0): WakeTraceRecord {
    // Keep the caller's observed time for deterministic backoff tests and reproducible wake order.
    const trace = this.db.insertWakeTrace({ wakeKind: kind, decision, channelTopic, backoffLevel,
      seedRefs, reason, outputRef, costUsd });
    if (now.toISOString() !== trace.createdAt)
      this.db.raw.query("UPDATE wake_traces SET created_at=? WHERE id=?").run(now.toISOString(), trace.id);
    const observed = { ...trace, createdAt: now.toISOString() };
    this.runtime.emit({ type: "wake.completed", trace: observed });
    return observed;
  }
  public resetOutreachBackoff(): void {
    for (const key of this.db.raw.query<{ key: string }, []>(
      "SELECT key FROM system_state WHERE key LIKE 'outreach:%'").all()) this.db.setState(key.key, "");
  }
  public getBackoffState(topic: string, now = new Date()): { level: number; nextAt: string | null; blocked: boolean } {
    const saved = JSON.parse(this.db.getState(`outreach:${topic}`) || "null") as { level: number; lastAt: string } | null;
    if (!saved) return { level: 0, nextAt: null, blocked: false };
    const nextAt = new Date(Date.parse(saved.lastAt) + 6 * 3600_000 * 2 ** Math.min(saved.level - 1, 8)).toISOString();
    return { level: saved.level, nextAt, blocked: now < new Date(nextAt) };
  }
  public runEventDrivenWake(now = new Date()): WakeTraceRecord {
    if (this.db.getState("pause_all_background") === "true" || this.db.getState("restore_paused") === "true")
      return this.trace("event_driven", "skipped_paused", "Background paused", now);
    const primary = this.db.getOrCreatePrimaryBotSession();
    const rows = [
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, []>(
        "SELECT id,updated_at,title FROM open_loops WHERE status='open' ORDER BY updated_at DESC").all(),
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, []>(
        "SELECT id,updated_at,title FROM spaces WHERE status='active' ORDER BY updated_at DESC").all(),
      ...this.db.raw.query<{ id: string; updated_at: string; title: string }, []>(
        "SELECT id,updated_at,title FROM sessions WHERE kind='work' ORDER BY updated_at DESC").all()
        .filter((worker) => !this.isSilentWorker?.(worker.id)),
    ];
    const previous = this.db.getState("event_wake_cursor");
    for (const row of rows) if (this.wakes && this.db.getState(`state_delta_seen:${row.id}`) !== row.updated_at) {
      this.wakes.enqueueWakeEvent({ kind: "state_delta", dueAt: now.toISOString(), reason: row.title,
        dedupeKey: `state:${row.id}:${row.updated_at}`, payload: { sourceId: row.id, title: row.title } }, now);
      this.db.setState(`state_delta_seen:${row.id}`, row.updated_at);
    }
    if (!this.wakes && rows.length) this.db.setState("event_wake_cursor", now.toISOString());
    const groups = this.wakes?.leaseDueEvents(now, ["state_delta", "followup_timer"]) ?? [];
    const timers = groups.flat().filter((event) => event.kind === "followup_timer");
    for (const timer of timers) void this.runFreeWake(now, { reason: timer.reason,
      spaceId: timer.spaceId, targetSessionId: timer.targetSessionId })
      .then(() => this.wakes?.complete([timer.id]), () => this.wakes?.complete([timer.id], "failed"));
    const deltas = groups.flat().filter((event) => event.kind === "state_delta");
    const changed = deltas
      .map((e) => ({ id: String(e.payload.sourceId ?? e.id), title: String(e.payload.title ?? e.reason) }));
    const finish = (trace: WakeTraceRecord) => { this.wakes?.complete(deltas.map((e) => e.id)); return trace; };
    if (!this.wakes) changed.push(...rows.filter((r) => !previous || r.updated_at > previous));
    if (!changed.length) return finish(this.trace("event_driven", "silent", "No state delta; zero model tokens.", now));
    const selected = changed[0]!, refs = [...new Set(changed.map((item) => item.id))];
    const summary = changed.slice(0, 10).map((item) => item.title).join("、");
    const topic = `event:${selected.id}`, backoff = this.getBackoffState(topic, now);
    const enabled = this.db.getState("proactive_outreach_enabled") === "true";
    const hour = now.getHours();
    const quiet = hour >= 22 || hour < 8;
    const today = now.toISOString().slice(0, 10);
    const sent = this.db.raw.query<{ count: number }, [string]>(
      "SELECT COUNT(*) AS count FROM wake_traces WHERE decision='chat_outreach' AND created_at LIKE ?").get(`${today}%`)!.count;
    const cap = Number(this.db.getState("proactive_daily_cap") ?? "2");
    if (enabled && !quiet && !backoff.blocked && sent < cap) {
      const msg = this.db.insertMessage({ sessionId: primary.id, role: "assistant", status: "committed",
        content: `「${summary}」有新进展，要不要一起看看？`, dataClass: primary.dataClass,
        metadata: { proactive: true, channelTopic: topic, sourceRefs: refs } });
      this.runtime.emit({ type: "message.created", sessionId: primary.id, message: msg });
      this.db.setState(`outreach:${topic}`, JSON.stringify({ level: backoff.level + 1, lastAt: now.toISOString() }));
      return finish(this.trace("event_driven", "chat_outreach", "State delta passed outreach gate.", now,
        topic, backoff.level + 1, refs, msg.id));
    }
    const reason = !enabled ? "Outreach disabled" : quiet ? "Quiet hours" : backoff.blocked ? "Unanswered-topic backoff" : "Daily cap";
    try {
      const moment = this.createMoment({ title: selected.title, content: `关于「${summary}」的状态有新变化，留在这里备查。`,
        category: "follow_up", originRefs: refs });
      return finish(this.trace("event_driven", "moment_posted", reason, now, topic, backoff.level, refs, moment.id));
    } catch { return finish(this.trace("event_driven", backoff.blocked ? "skipped_backoff" : quiet ? "skipped_quiet_hours" : "silent",
      reason, now, topic, backoff.level, refs)); }
  }
  public async runFreeWake(now = new Date(), focus?: { reason: string; spaceId: string | null;
    targetSessionId: string | null }): Promise<WakeTraceRecord> {
    const primary = this.db.getOrCreatePrimaryBotSession();
    const scope = this.gateway.getChannelDataScope("companion");
    const notes = scope === "public_only" ? [] : this.memory.listMemories({ subject: "agent", status: "active" }).slice(0, 5);
    const recent = scope !== "full_trust" ? [] : this.db.listMessages(primary.id).filter((m) => m.status === "committed" && m.dataClass !== "restricted")
      .slice(-4).map((m) => m.content.slice(0, 160));
    let decision: WakeDecision = "silent", reason = "Chose to rest", outputRef: string | null = null, cost = 0;
    let crashed = false, usedWebTool = false;
    try {
      if (this.db.getState("pause_all_background") === "true" || this.db.getState("restore_paused") === "true") {
        decision = "skipped_paused"; reason = "Background paused";
      } else {
        let output = "";
        const allowed = new Set(["web_search", "web_fetch", "space_manage", "memory_save_raw", "skill_upsert", "schedule_wakeup"]);
        const descriptors = this.tools?.listDescriptors().filter((tool) => allowed.has(tool.name));
        const items: ModelConversationItem[] = [];
        const prompt = `自主探索。${scope === "public_only" ? "" : `近期札记：${notes.map((n) => n.content).join("；").slice(0, 1000)}。`}${scope === "full_trust" ? `近期对话：${recent.join("；").slice(0, 500)}。` : ""}${focus && scope !== "public_only" ? `本次焦点：${JSON.stringify(focus)}。` : ""}可以用工具查证、研究、记录阅读素材或安排后续唤醒。完成后只输出 JSON: {"decision":"silent|note|moment|style|soul","text":"...","title":"..."}。没有真实灵感就 silent。`;
        const promptClass = scope === "public_only" ? "public" : "personal";
        items.push({ type: "message", role: "user", content: prompt, dataClass: promptClass });
        let callsRemaining = 4, rounds = 0;
        while (!output && rounds < 5) {
          rounds++;
          let calls: import("../types.ts").ModelToolCall[] = [];
          let instructions = this.identity.compileSystemInstructions(EXECUTION_PROTOCOL_PREFIX, "bot");
          if (scope === "work_only" || scope === "public_only")
            instructions = instructions.replace(/\n\[USER\.md\][\s\S]*?(?=\n\[(?:SOUL|STYLE|AGENTS)\.md\]|$)/, "");
          for await (const chunk of this.gateway.streamModel({ sessionId: primary.id, roleSlot: "companion",
            pool: "background_research", taskKind: "moment_wake", stepIndex: rounds,
            identityHashes: this.identity.getHashes(), instructions,
            messages: [{ role: "user", content: prompt, dataClass: promptClass }], items,
            tools: callsRemaining > 0 && descriptors?.length ? descriptors : undefined, maxOutputTokens: 400,
            metadata: { trustedConversation: true }, queryPreview: "free wake" })) {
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
                if (args.action === "update" && this.spaces.getSpace(String(args.spaceId ?? ""))?.owner !== "agent")
                  throw new Error("Exploration can update only agent-owned Spaces.");
              }
              const result = await this.tools.invoke(call.name, args, {
                sessionId: primary.id, channel: "exploration", contextDataClasses: [promptClass], channelDataScope: scope });
              response = result.outputText;
              responseClass = result.execution.dataClass;
            } catch (error) { response = error instanceof Error ? error.message : String(error); }
            items.push({ type: "function_call_output", callId: call.callId, output: response, dataClass: responseClass });
          }
          output = "";
        }
        this.tools?.clearTurn(primary.id);
        let parsed: { decision?: string; text?: string; title?: string };
        try { parsed = JSON.parse(output.replace(/^```(?:json)?\s*|\s*```$/g, "")); }
        catch { parsed = { decision: "silent" }; reason = "Invalid exploration JSON"; }
        if (parsed.text?.trim() && parsed.decision === "note") {
          const result = this.memory.addMemory({ kind: "hypothesis", subject: "agent", content: parsed.text,
            sourceRefs: notes.map((n) => n.id), dataClass: "personal",
            ...(usedWebTool ? { tier: "raw_material" as const, originSource: "external_web" as const } : {}) });
          if (result.memory) { decision = "note_recorded"; outputRef = result.memory.id; }
        } else if (parsed.text?.trim() && parsed.decision === "moment") {
          const moment = this.createMoment({ title: parsed.title || "一则随想", content: parsed.text,
            originRefs: notes.map((n) => n.id).length ? notes.map((n) => n.id) : [primary.id] });
          decision = "moment_posted"; outputRef = moment.id;
        } else if (parsed.text?.trim() && parsed.decision === "style") {
          const revision = this.identity.update("STYLE.md", parsed.text, "agent_auto", "Free wake reflection", notes.map((n) => n.id));
          decision = "style_updated"; outputRef = revision.id;
        } else if (parsed.text?.trim() && parsed.decision === "soul") {
          const revision = this.identity.propose("SOUL.md", parsed.text, primary.id, "Free wake reflection", notes.map((n) => n.id));
          decision = "soul_proposed"; outputRef = revision.id;
        }
      }
    } catch (err) { reason = err instanceof Error ? err.message : String(err);
      crashed = true;
      if (!/budget|egress/i.test(reason))
        try { this.trialGuard?.recordRuntimeException(err); } catch { /* keep wake trace available */ }
      if (/budget/i.test(reason)) decision = "skipped_budget"; }
    finally { this.tools?.clearTurn(primary.id); }
    if (!crashed) this.trialGuard?.recordRuntimeSuccess();
    const trace = this.trace("free_wake", decision, reason, now, null, 0, notes.map((n) => n.id), outputRef, cost);
    if (crashed) throw new Error(reason);
    return trace;
  }
}
