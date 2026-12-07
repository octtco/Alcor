import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { SideChatRecord } from "../types.ts";
import type { IdentityStore } from "./identity.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "./runtime.ts";
import type { MemoryStore } from "./memory.ts";
import type { SpaceStore } from "./spaces.ts";

interface RawSide {
  session_id: string; parent_session_id: string; anchor_message_id: string | null; space_id: string | null;
  topic: string; status: SideChatRecord["status"]; distilled_summary: string | null;
  distilled_refs_json: string; created_at: string; updated_at: string;
}
export class SideChatManager {
  constructor(private readonly db: KernelDatabase, private readonly runtime: AssistantRuntime,
    private readonly memory: MemoryStore, private readonly spaces: SpaceStore,
    private readonly gateway?: KernelGateway, private readonly identity?: IdentityStore) {}
  private map(r: RawSide): SideChatRecord {
    return { sessionId: r.session_id, parentSessionId: r.parent_session_id, anchorMessageId: r.anchor_message_id,
      spaceId: r.space_id, topic: r.topic, status: r.status, distilledSummary: r.distilled_summary,
      distilledRefs: JSON.parse(r.distilled_refs_json), createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listSideChats(parentSessionId?: string, botId?: string): SideChatRecord[] {
    const rows = this.db.raw.query<RawSide, string[]>(
      `SELECT c.* FROM side_chats c JOIN sessions s ON s.id=c.parent_session_id
       WHERE 1=1 ${parentSessionId ? "AND c.parent_session_id=?" : ""} ${botId === undefined ? "" : "AND s.bot_id=?"}
       ORDER BY c.created_at DESC ${parentSessionId ? "" : "LIMIT 100"}`
    ).all(...(parentSessionId ? [parentSessionId] : []), ...(botId === undefined ? [] : [botId]));
    return rows.map((r) => this.map(r));
  }
  getSideChat(id: string): SideChatRecord | null {
    const r = this.db.raw.query<RawSide, [string]>("SELECT * FROM side_chats WHERE session_id=?").get(id);
    return r ? this.map(r) : null;
  }
  createSideChat(input: { botId?: string; parentSessionId?: string; anchorMessageId?: string | null; spaceId?: string | null; topic: string }): SideChatRecord {
    const parentId = input.parentSessionId ?? this.db.getOrCreatePrimaryBotSession(input.botId ?? DEFAULT_BOT_ID).id;
    const parent = this.db.getSession(parentId);
    if (input.botId !== undefined && parent?.botId !== input.botId) throw new Error("Parent session not found.");
    if (!parent || parent.kind !== "bot" || !input.topic?.trim()) throw new Error("Valid bot parent and topic required.");
    if (input.anchorMessageId && this.db.getMessage(input.anchorMessageId)?.sessionId !== parentId)
      throw new Error("Anchor message does not belong to parent.");
    if (input.spaceId && !this.spaces.getSpace(input.spaceId, parent.botId)) throw new Error("Space not found.");
    const session = this.db.createSession({ kind: "bot", channel: "web_sidechat", title: input.topic.slice(0, 80),
      dataClass: parent.dataClass, botId: parent.botId });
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
  distillSideChat(id: string, input: { summary: string; toMemory?: boolean; spaceId?: string | null; parentMessageText?: string }, botId?: string): SideChatRecord {
    const side = this.getSideChat(id), summary = input.summary?.trim();
    if (!side || !summary || summary.length > 5000) throw new Error("Side chat or summary invalid.");
    const parent = this.db.getSession(side.parentSessionId);
    if (!parent || this.db.getSession(id)?.botId !== parent.botId ||
      (botId !== undefined && parent.botId !== botId)) throw new Error("Side chat not found.");
    this.db.assertActiveBot(parent.botId);
    const spaceId = input.spaceId ?? side.spaceId;
    if (spaceId && !this.spaces.getSpace(spaceId, parent.botId)) throw new Error("Space not found.");
    const refs = this.db.listMessages(id).filter((m) => m.status === "committed").map((m) => m.id);
    const message = this.db.insertMessage({ sessionId: side.parentSessionId, role: "assistant", status: "committed",
      content: input.parentMessageText?.trim() || `支线「${side.topic}」结论：${summary}`, dataClass: parent.dataClass,
      metadata: { sideChatDistillation: { sessionId: id, anchorMessageId: side.anchorMessageId, messageRefs: refs, spaceId } } });
    this.runtime.emit({ type: "message.created", sessionId: parent.id, message });
    if (input.toMemory) this.memory.addMemory({ botId: parent.botId, originSource: "side_chat", kind: "hypothesis", content: summary, sourceRefs: [`side_chat:${id}`, ...refs],
      dataClass: parent.dataClass });
    if (spaceId) {
      const space = this.spaces.getSpace(spaceId, parent.botId)!;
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

  /**
   * Auto-distills a side chat using the Companion model when `summary` is omitted/empty,
   * and crafts a natural handoff message into the parent thread while keeping `sideChatDistillation` metadata.
   */
  async distillSideChatAuto(
    id: string,
    input: { summary?: string; toMemory?: boolean; spaceId?: string | null },
    botId?: string,
  ): Promise<SideChatRecord> {
    const side = this.getSideChat(id);
    if (!side) throw new Error("Side chat or summary invalid.");
    const parent = this.db.getSession(side.parentSessionId);
    if (!parent || this.db.getSession(id)?.botId !== parent.botId ||
      (botId !== undefined && parent.botId !== botId)) throw new Error("Side chat not found.");
    const manualSummary = input.summary?.trim() ?? "";
    const committed = this.db.listMessages(id).filter((m) => m.status === "committed" && m.content.trim());
    let summary = manualSummary;
    let parentMessageText: string | undefined;

    if (!summary && committed.length === 0) {
      throw new Error("Side chat has no messages to summarize; please provide a summary.");
    }

    if (this.gateway && committed.length > 0 && (!summary || !this.gateway.getSlotInfo("companion").isMock)) {
      try {
        const scope = this.gateway.getChannelDataScope("companion");
        if (scope !== "public_only" || parent.dataClass === "public") {
          const transcript = committed
            .filter((m) => scope !== "public_only" || m.dataClass === "public")
            .slice(-24)
            .map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content.slice(0, 600)}`)
            .join("\n");
          let instructions = this.identity
            ? this.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot", parent.botId)
            : COMPANION_PROTOCOL_PREFIX;
          if (scope === "work_only" || scope === "public_only") {
            instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
          }
          const prompt = manualSummary
            ? `旁聊主题「${side.topic}」已完成，用户确认的结论是：\n${manualSummary}\n\n请用你自己的自然口吻写一段承接回主对话的话（1-3 句，直接说结论与下一步，不要生硬套模板）。`
            : `请将以下关于「${side.topic}」的旁聊记录提炼成清晰、简洁的结论要点（2-5 句，保留关键决策、结论与遗留问题），用你自然的口吻直接输出结论正文：\n\n${transcript}`;
          let generated = "";
          for await (const chunk of this.gateway.streamModel({
            sessionId: parent.id,
            roleSlot: "companion",
            taskKind: "side_chat",
            identityHashes: this.identity?.getHashes(parent.botId),
            instructions,
            messages: [{ role: "user", content: prompt, dataClass: parent.dataClass }],
            maxOutputTokens: 500,
            metadata: { cacheLane: "side_distill", trustedConversation: true },
            queryPreview: `distill:${side.topic}`,
            allowRestrictedModelEgress: parent.dataClass === "restricted",
          })) {
            if (chunk.type === "delta") generated += chunk.text;
            if (chunk.type === "completed") generated = chunk.text || generated;
          }
          const cleaned = generated.trim();
          if (cleaned) {
            if (!summary) {
              summary = cleaned.slice(0, 4000);
              parentMessageText = cleaned.slice(0, 4500);
            } else {
              parentMessageText = cleaned.slice(0, 4500);
            }
          }
        }
      } catch {
        // Fall through to deterministic summary below
      }
    }

    if (!summary) {
      const lastAssistant = [...committed].reverse().find((m) => m.role === "assistant")?.content.trim();
      const lastUser = [...committed].reverse().find((m) => m.role === "user")?.content.trim();
      summary = (lastAssistant || lastUser || side.topic).slice(0, 1200);
    }

    return this.distillSideChat(id, { ...input, summary, parentMessageText }, botId);
  }
}
