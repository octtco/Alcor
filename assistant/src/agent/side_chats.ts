import type { KernelDatabase } from "../kernel/db.ts";
import type { SideChatRecord } from "../types.ts";
import type { AssistantRuntime } from "./runtime.ts";
import type { MemoryStore } from "./memory.ts";
import type { SpaceStore } from "./spaces.ts";

interface RawSide {
  session_id: string; parent_session_id: string; anchor_message_id: string | null; space_id: string | null;
  topic: string; status: SideChatRecord["status"]; distilled_summary: string | null;
  distilled_refs_json: string; created_at: string; updated_at: string;
}
export class SideChatManager {
  constructor(private readonly db: KernelDatabase, private readonly runtime: AssistantRuntime,
    private readonly memory: MemoryStore, private readonly spaces: SpaceStore) {}
  private map(r: RawSide): SideChatRecord {
    return { sessionId: r.session_id, parentSessionId: r.parent_session_id, anchorMessageId: r.anchor_message_id,
      spaceId: r.space_id, topic: r.topic, status: r.status, distilledSummary: r.distilled_summary,
      distilledRefs: JSON.parse(r.distilled_refs_json), createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listSideChats(parentSessionId?: string): SideChatRecord[] {
    const rows = parentSessionId
      ? this.db.raw.query<RawSide, [string]>("SELECT * FROM side_chats WHERE parent_session_id=? ORDER BY created_at DESC").all(parentSessionId)
      : this.db.raw.query<RawSide, []>("SELECT * FROM side_chats ORDER BY created_at DESC LIMIT 100").all();
    return rows.map((r) => this.map(r));
  }
  getSideChat(id: string): SideChatRecord | null {
    const r = this.db.raw.query<RawSide, [string]>("SELECT * FROM side_chats WHERE session_id=?").get(id);
    return r ? this.map(r) : null;
  }
  createSideChat(input: { parentSessionId?: string; anchorMessageId?: string | null; spaceId?: string | null; topic: string }): SideChatRecord {
    const parentId = input.parentSessionId ?? this.db.getOrCreatePrimaryBotSession().id;
    const parent = this.db.getSession(parentId);
    if (!parent || parent.kind !== "bot" || !input.topic?.trim()) throw new Error("Valid bot parent and topic required.");
    if (input.anchorMessageId && this.db.getMessage(input.anchorMessageId)?.sessionId !== parentId)
      throw new Error("Anchor message does not belong to parent.");
    if (input.spaceId && !this.spaces.getSpace(input.spaceId)) throw new Error("Space not found.");
    const session = this.db.createSession({ kind: "bot", channel: "web_sidechat", title: input.topic.slice(0, 80),
      dataClass: parent.dataClass });
    const now = new Date().toISOString();
    this.db.raw.query(`INSERT INTO side_chats (session_id,parent_session_id,anchor_message_id,space_id,topic,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run(session.id, parentId, input.anchorMessageId ?? null, input.spaceId ?? null,
        input.topic.trim().slice(0, 200), now, now);
    this.db.appendAuditEvent({ eventType: "side_chat.created", sessionId: parentId, actor: "user", dataClass: parent.dataClass,
      payload: { sessionId: session.id, anchorMessageId: input.anchorMessageId ?? null } });
    const side = this.getSideChat(session.id)!;
    this.runtime.emit({ type: "side_chat.updated", sideChat: side });
    return side;
  }
  distillSideChat(id: string, input: { summary: string; toMemory?: boolean; spaceId?: string | null }): SideChatRecord {
    const side = this.getSideChat(id), summary = input.summary?.trim();
    if (!side || !summary || summary.length > 5000) throw new Error("Side chat or summary invalid.");
    const parent = this.db.getSession(side.parentSessionId)!;
    const spaceId = input.spaceId ?? side.spaceId;
    if (spaceId && !this.spaces.getSpace(spaceId)) throw new Error("Space not found.");
    const refs = this.db.listMessages(id).filter((m) => m.status === "committed").map((m) => m.id);
    const message = this.db.insertMessage({ sessionId: side.parentSessionId, role: "assistant", status: "committed",
      content: `支线「${side.topic}」结论：${summary}`, dataClass: parent.dataClass,
      metadata: { sideChatDistillation: { sessionId: id, anchorMessageId: side.anchorMessageId, messageRefs: refs, spaceId } } });
    this.runtime.emit({ type: "message.created", sessionId: parent.id, message });
    if (input.toMemory) this.memory.addMemory({ kind: "hypothesis", content: summary, sourceRefs: [`side_chat:${id}`, ...refs],
      dataClass: parent.dataClass });
    if (spaceId) {
      const space = this.spaces.getSpace(spaceId)!;
      this.spaces.updateSpace(spaceId, { briefMarkdown: `${space.briefMarkdown}\n\n### ${side.topic}\n${summary}`.trim() });
    }
    this.db.raw.query(`UPDATE side_chats SET status='distilled',distilled_summary=?,distilled_refs_json=?,
      space_id=?,updated_at=? WHERE session_id=?`).run(summary, JSON.stringify([...refs, message.id]), spaceId ?? null,
        new Date().toISOString(), id);
    this.db.appendAuditEvent({ eventType: "side_chat.distilled", sessionId: parent.id, actor: "user", dataClass: parent.dataClass,
      payload: { id, messageId: message.id, toMemory: !!input.toMemory, spaceId } });
    const updated = this.getSideChat(id)!;
    this.runtime.emit({ type: "side_chat.updated", sideChat: updated });
    return updated;
  }
}
