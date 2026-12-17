import type { KernelDatabase } from "../../kernel/db.ts";
import { resolveEffectiveDataClass } from "../../kernel/gateway.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";
import type { MessageRecord, StoredDataClass } from "../../types.ts";
import type { CognitiveIndex } from "../cognition/cognitive_index.ts";

const MAX_READ_CHARS = 16_000;

function snippetAround(content: string, query: string): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= 240) return clean;
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const lower = clean.toLowerCase();
  const idx = terms.map((t) => lower.indexOf(t)).find((i) => i >= 0) ?? 0;
  const start = Math.max(0, idx - 60);
  const end = Math.min(clean.length, start + 240);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

/**
 * UX1: Read-only same-session history search & verbatim message retrieval tool.
 * Strictly isolated to `ctx.sessionId`, automatically excluding superseded, deleted, revoked,
 * and unauthorized restricted messages.
 */
export function createConversationHistoryTools(deps: {
  db: KernelDatabase;
  cognitiveIndex: CognitiveIndex;
}): ToolHandler[] {
  const isAccessible = (msg: MessageRecord | null, sessionId: string, allowRestricted: boolean): msg is MessageRecord => {
    if (!msg || msg.sessionId !== sessionId) return false;
    if (msg.status !== "committed" && msg.status !== "interrupted") return false;
    if (msg.metadata.superseded === true) return false;
    if (msg.dataClass === "restricted" && !allowRestricted) return false;
    if (deps.cognitiveIndex.vault.isRevoked({ sourceRefs: [`message:${msg.id}`], matchItemDerivedSources: true })) return false;
    return true;
  };

  return [
    {
      descriptor: {
        name: "conversation_history",
        description: "只读检索或按 ID 读取当前会话早先已滑出上下文窗口的历史消息与草稿原文（严格限于当前会话，自动排除已撤销、已替换或未授权受限消息）。当用户提及「刚才那版」「之前写的短稿」「其他不变」时用于精准取回原文。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["search", "read", "recent_drafts"] },
            query: { type: "string", minLength: 1, maxLength: 300 },
            messageId: { type: "string", minLength: 1, maxLength: 120 },
            contextMessages: { type: "integer", minimum: 0, maximum: 4 },
            limit: { type: "integer", minimum: 1, maximum: 20 },
          },
          required: ["action"],
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      execute: async (args, ctx) => {
        const action = String(args.action ?? "search");
        const allowRestricted = ctx.contextDataClass === "restricted";
        const limit = typeof args.limit === "number" ? Math.min(Math.max(1, Math.floor(args.limit)), 20) : 8;

        if (action === "read") {
          const messageId = typeof args.messageId === "string" ? args.messageId.trim() : "";
          if (!messageId) throw new Error("`messageId` is required for conversation_history(action=read).");
          const target = deps.db.getMessage(messageId);
          if (!isAccessible(target, ctx.sessionId, allowRestricted)) {
            return { output: { found: false, reason: "Message not found, superseded, revoked, or inaccessible in this session." }, dataClass: "personal" };
          }
          const aroundN = typeof args.contextMessages === "number" ? Math.min(Math.max(0, Math.floor(args.contextMessages)), 4) : 1;
          const nearby = aroundN > 0
            ? deps.db.listMessagesAround(ctx.sessionId, [target.id], { before: aroundN, after: aroundN })
                .filter((m) => m.id !== target.id && isAccessible(m, ctx.sessionId, allowRestricted))
                .map((m) => ({ messageId: m.id, role: m.role, createdAt: m.createdAt, content: m.content.slice(0, 1200) }))
            : [];
          const truncated = target.content.length > MAX_READ_CHARS;
          const dataClass = resolveEffectiveDataClass([target.dataClass]) as StoredDataClass;
          return {
            output: {
              found: true,
              message: {
                messageId: target.id,
                role: target.role,
                createdAt: target.createdAt,
                charCount: target.content.length,
                truncated,
                content: target.content.slice(0, MAX_READ_CHARS),
              },
              context: nearby,
            },
            dataClass,
          };
        }

        if (action === "recent_drafts") {
          const session = deps.db.getSession(ctx.sessionId);
          const anchor = session?.windowAnchorMessageId
            ? deps.db.raw.query<{ created_at: string; rowid: number }, [string, string]>(
                "SELECT created_at, rowid FROM messages WHERE id = ? AND session_id = ?",
              ).get(session.windowAnchorMessageId, ctx.sessionId)
            : null;
          const rows = anchor
            ? deps.db.raw.query<{ id: string }, (string | number)[]>(
                `SELECT id FROM messages
                 WHERE session_id = ? AND role = 'assistant' AND status = 'committed'
                   AND (created_at < ? OR (created_at = ? AND rowid <= ?))
                   AND (metadata_json IS NULL OR metadata_json NOT LIKE '%"superseded":true%')
                   AND (data_class != 'restricted' OR ? = 1)
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 60`,
              ).all(ctx.sessionId, anchor.created_at, anchor.created_at, anchor.rowid, allowRestricted ? 1 : 0)
            : deps.db.raw.query<{ id: string }, (string | number)[]>(
                `SELECT id FROM messages
                 WHERE session_id = ? AND role = 'assistant' AND status = 'committed'
                   AND (metadata_json IS NULL OR metadata_json NOT LIKE '%"superseded":true%')
                   AND (data_class != 'restricted' OR ? = 1)
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 60`,
              ).all(ctx.sessionId, allowRestricted ? 1 : 0);

          const drafts: Array<{ messageId: string; createdAt: string; charCount: number; preview: string }> = [];
          for (const r of rows) {
            const m = deps.db.getMessage(r.id);
            if (!isAccessible(m, ctx.sessionId, allowRestricted)) continue;
            if (m.metadata.systemError === true || m.content.trim().length < 18) continue;
            drafts.push({
              messageId: m.id,
              createdAt: m.createdAt,
              charCount: m.content.length,
              preview: m.content.trim().split(/\r?\n/)[0]?.slice(0, 140) ?? "",
            });
            if (drafts.length >= limit) break;
          }
          return { output: { count: drafts.length, drafts }, dataClass: "personal" };
        }

        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) throw new Error("`query` is required for conversation_history(action=search).");

        const seen = new Set<string>();
        const matches: Array<{ messageId: string; role: string; createdAt: string; charCount: number; snippet: string }> = [];
        const indexed = deps.cognitiveIndex.searchMessagesIndexed({
          sessionId: ctx.sessionId,
          query,
          includeSideChats: false,
          limit: limit * 2,
        });
        for (const msg of indexed.messages) {
          if (seen.has(msg.id) || !isAccessible(msg, ctx.sessionId, allowRestricted)) continue;
          seen.add(msg.id);
          matches.push({
            messageId: msg.id,
            role: msg.role,
            createdAt: msg.createdAt,
            charCount: msg.content.length,
            snippet: snippetAround(msg.content, query),
          });
          if (matches.length >= limit) break;
        }
        if (matches.length < limit && !deps.cognitiveIndex.isMessageIndexComplete()) {
          const fallback = deps.db.searchMessages(ctx.sessionId, query, { includeSideChats: false, limit: limit * 2 });
          for (const hit of fallback) {
            if (seen.has(hit.message.id) || !isAccessible(hit.message, ctx.sessionId, allowRestricted)) continue;
            seen.add(hit.message.id);
            matches.push({
              messageId: hit.message.id,
              role: hit.message.role,
              createdAt: hit.message.createdAt,
              charCount: hit.message.content.length,
              snippet: hit.snippet,
            });
            if (matches.length >= limit) break;
          }
        }
        return { output: { count: matches.length, matches }, dataClass: "personal" };
      },
    },
  ];
}
