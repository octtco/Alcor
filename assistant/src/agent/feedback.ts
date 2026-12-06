import type { KernelDatabase } from "../kernel/db.ts";
import type { MessageRecord } from "../types.ts";

export type FeedbackKind = "factual_correction" | "context_mismatch" | "preference_feedback" | "disagreement" |
  "requirement_change" | "retry_request" | "positive_adoption";
export class FeedbackAnalyzer {
  constructor(private readonly db: KernelDatabase) {}
  classify(content: string): FeedbackKind | null {
    if (/我不同意|我觉得另(?:一|种)|不同看法|另一个观点|I disagree/i.test(content)) return "disagreement";
    if (/改成|需求变了|现在改为|换个要求|instead|change (?:the )?requirement/i.test(content)) return "requirement_change";
    if (/你说错了|事实是|实际上是|搞错了|答错了|incorrect|factually wrong/i.test(content)) return "factual_correction";
    if (/没看清|理解错|不是我的意思|忽略了.*上下文|misunderstood/i.test(content)) return "context_mismatch";
    if (/再试一次|重试|重新来|try again/i.test(content)) return "retry_request";
    if (/以后请|我更喜欢|偏好|prefer/i.test(content)) return "preference_feedback";
    if (/采纳|就按这个|这样很好|同意这个方案|adopted|works great/i.test(content)) return "positive_adoption";
    return null;
  }
  analyze(message: MessageRecord): void {
    const kind = this.classify(message.content);
    const botId = this.db.getSession(message.sessionId)?.botId;
    if (!kind || !botId) return;
    const target = this.db.listTurnTraces(30, message.sessionId)
      .find((trace) => trace.messageId && trace.messageId !== message.id &&
        this.db.getMessage(trace.messageId)?.role === "assistant");
    const now = new Date().toISOString();
    this.db.raw.transaction(() => {
      const inserted = this.db.raw.query(`INSERT OR IGNORE INTO feedback_events
        (id,session_id,source_message_id,target_turn_trace_id,kind,evidence,created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(`feedback_${crypto.randomUUID()}`, message.sessionId, message.id, target?.id ?? null,
          kind, message.content.slice(0, 500), now);
      if (!target || inserted.changes === 0) return;
      if (["factual_correction", "context_mismatch", "retry_request"].includes(kind))
        this.db.updateTurnTraceSignal(target.id, "user_corrected");
      const used = Array.isArray(target.metadata.usedSkills) ? target.metadata.usedSkills.filter((s): s is string => typeof s === "string") : [];
      const field = kind === "positive_adoption" ? "helpful_count" :
        ["factual_correction", "context_mismatch", "retry_request"].includes(kind) ? "unhelpful_count" : null;
      if (field) for (const slug of used) this.db.raw.query(`UPDATE skills_index SET ${field}=${field}+1 WHERE bot_id=? AND slug=?`).run(botId, slug);
    })();
  }
  list(limit = 50, botId?: string) { return this.db.raw.query<Record<string, unknown>, (string | number)[]>(
    `SELECT f.* FROM feedback_events f ${botId === undefined ? "" : "JOIN sessions s ON s.id=f.session_id WHERE s.bot_id=?"}
     ORDER BY f.created_at DESC,f.rowid DESC LIMIT ?`).all(...(botId === undefined ? [] : [botId]), Math.min(500, Math.max(1, limit)))
    .map((r) => ({ id: r.id, sessionId: r.session_id, sourceMessageId: r.source_message_id,
      targetTurnTraceId: r.target_turn_trace_id, kind: r.kind, evidence: r.evidence, createdAt: r.created_at })); }
}
