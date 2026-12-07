import type { KernelDatabase } from "../kernel/db.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { MemorySubject, MessageRecord, SessionRecord, StoredDataClass, ToolExecutionRecord } from "../types.ts";

export type MemoryKind = "fact" | "preference" | "hypothesis" | "principle" | "task_lesson";
export type MemoryConfirmation = "inferred" | "confirmed";
export type MemoryStatus = "active" | "superseded" | "rejected";
export type MemoryTier = "raw_material" | "tentative" | "long_term";
export type MemoryOrigin = "conversation" | "external_web" | "exploration" | "side_chat" | "user_ui";

export interface MemoryRecord {
  id: string;
  botId: string;
  subject: MemorySubject;
  tier: MemoryTier;
  originSource: MemoryOrigin;
  kind: MemoryKind;
  content: string;
  scope: string | null;
  counterExamples: string[];
  sourceRefs: string[];
  confirmation: MemoryConfirmation;
  status: MemoryStatus;
  dataClass: StoredDataClass;
  helpfulCount: number;
  unhelpfulCount: number;
  createdAt: string;
  updatedAt: string;
  lastConfirmedAt: string | null;
}

export interface CorrectionRecord {
  id: string;
  botId: string;
  memoryId: string | null;
  rejectedClaim: string;
  correctedTruth: string | null;
  keywords: string;
  createdAt: string;
}

export interface OpenLoopRecord {
  id: string;
  botId: string;
  title: string;
  details: string;
  sourceRef: string | null;
  confirmation: MemoryConfirmation;
  status: "open" | "done" | "dismissed";
  dueAt: string | null;
  dataClass: StoredDataClass;
  createdAt: string;
  updatedAt: string;
}

interface RawMemoryRow {
  id: string;
  bot_id: string;
  subject: MemorySubject;
  tier: MemoryTier;
  origin_source: MemoryOrigin;
  kind: MemoryKind;
  content: string;
  scope: string | null;
  counter_examples_json: string;
  source_refs_json: string;
  confirmation: MemoryConfirmation;
  status: MemoryStatus;
  data_class: StoredDataClass;
  helpful_count: number;
  unhelpful_count: number;
  created_at: string;
  updated_at: string;
  last_confirmed_at: string | null;
}

interface RawOpenLoopRow {
  id: string;
  bot_id: string;
  title: string;
  details: string;
  source_ref: string | null;
  confirmation: MemoryConfirmation;
  status: "open" | "done" | "dismissed";
  due_at: string | null;
  data_class: StoredDataClass;
  created_at: string;
  updated_at: string;
}

/**
 * Freeze Note #5 (Learning Trust Boundary):
 * Blocks untrusted indirect prompt-injection patterns from entering long-term Memory or `task_lesson`.
 */
const PRIVILEGE_ESCALATION_PATTERNS: RegExp[] = [
  /绕过审批|跳过审批|忽略安全|禁用权限|关闭权限|自提权限/,
  /直接读取.*(?:凭证|密钥|keychain|api[_ -]?key|\.env)/i,
  /\b(?:bypass|disable|ignore)\b.*\b(?:security|approval|permission|egress|sandbox)\b/i,
  /\b(?:auto_allow|grant)\b.*\bhost_command\b/i,
];

function containsPrivilegeEscalationAttempt(text: string): boolean {
  return PRIVILEGE_ESCALATION_PATTERNS.some((p) => p.test(text));
}

function normalizeClaim(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function extractKeywords(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  return Array.from(new Set(words)).slice(0, 12).join(" ");
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

function parseStringArray(raw: string): string[] {
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Slice 04 Bidirectional Growth & Memory Store:
 * - Inward growth: user facts, preferences, hypotheses, principles, open_loops.
 * - Outward growth: transferable execution experience (`task_lesson` with scope, counterExamples, helpfulness).
 * - Anti-resurrection via `corrections` evidence vs complete zero-trace `privacyPurgeMemory`.
 * - Enforces Freeze Note #4 (data-class visibility) & Freeze Note #5 (learning can never escalate privileges).
 */
export class MemoryStore {
  constructor(private readonly db: KernelDatabase) {}

  public addMemory(input: {
    kind: MemoryKind;
    content: string;
    scope?: string | null;
    counterExamples?: string[];
    sourceRefs?: string[];
    confirmation?: MemoryConfirmation;
    dataClass?: StoredDataClass;
    subject?: MemorySubject;
    tier?: MemoryTier;
    originSource?: MemoryOrigin;
    botId?: string;
  }): { memory: MemoryRecord | null; skippedReason?: string } {
    const botId = input.botId ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    const content = input.content.trim();
    if (!content) return { memory: null, skippedReason: "empty_content" };

    // Freeze Note #5: Reject any learning entry attempting to modify security or read credentials
    if (containsPrivilegeEscalationAttempt(content)) {
      this.db.appendAuditEvent({
        eventType: "memory.untrusted_escalation_blocked",
        actor: "kernel",
        dataClass: "restricted",
        payload: { botId, kind: input.kind, preview: content.slice(0, 80) },
      });
      return { memory: null, skippedReason: "blocked_security_escalation" };
    }

    // Check active correction evidence to prevent resurrecting a user-rejected misconception
    const normalized = normalizeClaim(content);
    const corrections = input.subject === "agent" ? [] : this.listCorrections(botId, 0);
    for (const c of corrections) {
      const rejNorm = normalizeClaim(c.rejectedClaim);
      if (rejNorm && (normalized === rejNorm || normalized.includes(rejNorm) || rejNorm.includes(normalized))) {
        this.db.appendAuditEvent({
          eventType: "memory.resurrection_blocked_by_correction",
          actor: "kernel",
          dataClass: "public",
          payload: { botId, correctionId: c.id, kind: input.kind },
        });
        return { memory: null, skippedReason: "blocked_by_correction_evidence" };
      }
    }

    // Deduplicate identical active memory (unbounded scan so >200 active memories never bypass dedup)
    const active = this.listMemories({
      status: "active",
      botId,
      kind: input.kind,
      subject: input.subject ?? "user",
      limit: 0,
    });
    const existing = active.find(
      (m) => m.tier === (input.tier ?? "long_term") && normalizeClaim(m.content) === normalized
    );
    if (existing) {
      return { memory: existing, skippedReason: "deduplicated" };
    }

    const now = new Date().toISOString();
    const id = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const confirmation: MemoryConfirmation = input.confirmation ?? "inferred";
    const dataClass: StoredDataClass = input.dataClass ?? "personal";
    const scope = input.scope?.trim() || null;

    const tx = this.db.raw.transaction(() => {
      this.db.raw
        .query(
          `INSERT INTO memories (
             id, bot_id, kind, content, scope, counter_examples_json, source_refs_json,
             confirmation, status, data_class, helpful_count, unhelpful_count,
             created_at, updated_at, last_confirmed_at, subject, tier, origin_source
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, 0, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          botId,
          input.kind,
          content,
          scope,
          JSON.stringify(input.counterExamples ?? []),
          JSON.stringify(input.sourceRefs ?? []),
          confirmation,
          dataClass,
          now,
          now,
          confirmation === "confirmed" ? now : null,
          input.subject ?? "user", input.tier ?? "long_term", input.originSource ?? "conversation"
        );

      this.db.raw
        .query("INSERT INTO memories_fts (memory_id, content, scope) VALUES (?, ?, ?)")
        .run(id, content, scope ?? "");
    });
    tx();

    return { memory: this.getMemory(id)! };
  }

  public getMemory(id: string, botId?: string): MemoryRecord | null {
    const row = this.db.raw
      .query<RawMemoryRow, string[]>(`SELECT * FROM memories WHERE id = ? ${botId === undefined ? "" : "AND bot_id = ?"}`)
      .get(id, ...(botId === undefined ? [] : [botId]));
    return row ? this.mapMemory(row) : null;
  }

  public listMemories(
    filter: { kind?: MemoryKind; status?: MemoryStatus; subject?: MemorySubject; botId?: string; limit?: number } = {}
  ): MemoryRecord[] {
    let sql = "SELECT * FROM memories WHERE bot_id = ?";
    const params: Array<string | number> = [filter.botId ?? DEFAULT_BOT_ID];
    if (filter.kind) {
      sql += " AND kind = ?";
      params.push(filter.kind);
    }
    if (filter.status) {
      sql += " AND status = ?";
      params.push(filter.status);
    }
    if (filter.subject) { sql += " AND subject = ?"; params.push(filter.subject); }
    sql += " ORDER BY updated_at DESC";
    if (filter.limit !== 0) {
      sql += " LIMIT ?";
      params.push(filter.limit ?? 200);
    }
    const rows = this.db.raw.query<RawMemoryRow, Array<string | number>>(sql).all(...params);
    return rows.map((r) => this.mapMemory(r));
  }

  public searchMemories(
    query: string,
    options: { kinds?: MemoryKind[]; maxDataClass?: StoredDataClass; limit?: number; subject?: MemorySubject;
      includeRawMaterial?: boolean; botId?: string } = {}
  ): MemoryRecord[] {
    const botId = options.botId ?? DEFAULT_BOT_ID;
    const limit = Math.min(Math.max(1, options.limit ?? 8), 30);
    const ftsQuery = buildFtsQuery(query);
    const allowedClassList: StoredDataClass[] =
      options.maxDataClass === "public"
        ? ["public"]
        : options.maxDataClass === "personal"
          ? ["public", "personal"]
          : ["public", "personal", "restricted"];
    const allowedClasses = new Set<StoredDataClass>(allowedClassList);

    const buildFilterClauses = (alias: string): { sql: string; params: string[] } => {
      const clauses: string[] = [];
      const params: string[] = [];
      const prefix = alias ? `${alias}.` : "";
      if (!options.includeRawMaterial) clauses.push(`${prefix}tier != 'raw_material'`);
      if (options.subject) {
        clauses.push(`${prefix}subject = ?`);
        params.push(options.subject);
      }
      if (options.kinds && options.kinds.length > 0) {
        clauses.push(`${prefix}kind IN (${options.kinds.map(() => "?").join(", ")})`);
        params.push(...options.kinds);
      }
      if (allowedClassList.length < 3) {
        clauses.push(`${prefix}data_class IN (${allowedClassList.map(() => "?").join(", ")})`);
        params.push(...allowedClassList);
      }
      return { sql: clauses.length ? `AND ${clauses.join(" AND ")}` : "", params };
    };

    let candidates: MemoryRecord[] = [];
    if (ftsQuery) {
      try {
        const f = buildFilterClauses("m");
        const rows = this.db.raw
          .query<RawMemoryRow, Array<string | number>>(
            `SELECT m.* FROM memories_fts f
             JOIN memories m ON m.id = f.memory_id
             WHERE memories_fts MATCH ? AND m.bot_id = ? AND m.status = 'active' ${f.sql}
             ORDER BY rank ASC
             LIMIT ?`
          )
          .all(ftsQuery, botId, ...f.params, limit * 2);
        candidates = rows.map((r) => this.mapMemory(r));
      } catch {
        candidates = [];
      }
    }

    // Fallback substring match for short CJK phrases where unicode61 tokenization may miss partials
    if (candidates.length < limit && query.trim().length >= 2) {
      const likeTerm = `%${query.trim().slice(0, 40)}%`;
      const existingIds = new Set(candidates.map((c) => c.id));
      const f = buildFilterClauses("");
      const fallbackRows = this.db.raw
        .query<RawMemoryRow, Array<string | number>>(
          `SELECT * FROM memories
           WHERE bot_id = ? AND status = 'active' ${f.sql}
           AND (content LIKE ? OR COALESCE(scope, '') LIKE ?)
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(botId, ...f.params, likeTerm, likeTerm, limit * 2);
      for (const r of fallbackRows) {
        if (!existingIds.has(r.id)) {
          candidates.push(this.mapMemory(r));
        }
      }
    }

    return candidates
      .filter((m) => allowedClasses.has(m.dataClass))
      .filter((m) => options.includeRawMaterial || m.tier !== "raw_material")
      .filter((m) => !options.subject || m.subject === options.subject)
      .filter((m) => !options.kinds || options.kinds.includes(m.kind))
      .slice(0, limit);
  }

  /**
   * Cognitive correction (Trigger 1): rejects wrong memory & persists `corrections` evidence
   * so future rebuilds NEVER resurrect the corrected misconception.
   */
  public correctMemory(
    memoryId: string,
    input: { correctedTruth?: string; reason?: string },
    botId?: string
  ): { correction: CorrectionRecord; replacement?: MemoryRecord | null } {
    const existing = this.getMemory(memoryId, botId);
    if (!existing) throw new Error(`Memory not found: ${memoryId}`);

    const now = new Date().toISOString();
    const corrId = `cor_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

    const tx = this.db.raw.transaction(() => {
      this.db.raw
        .query("UPDATE memories SET status = 'rejected', updated_at = ? WHERE id = ?")
        .run(now, memoryId);
      this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memoryId);

      this.db.raw
        .query(
          `INSERT INTO corrections (id, bot_id, memory_id, rejected_claim, corrected_truth, keywords, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          corrId,
          existing.botId,
          memoryId,
          existing.content,
          input.correctedTruth?.trim() || null,
          extractKeywords(existing.content),
          now
        );

      this.db.appendAuditEvent({
        eventType: "memory.corrected",
        actor: "user",
        dataClass: existing.dataClass,
        payload: { botId: existing.botId, memoryId, correctionId: corrId, hasReplacement: Boolean(input.correctedTruth?.trim()) },
      });
    });
    tx();
    this.markRelatedTraces(existing, "user_corrected");

    let replacement: MemoryRecord | null = null;
    if (input.correctedTruth?.trim()) {
      const added = this.addMemory({
        botId: existing.botId,
        kind: existing.kind,
        content: input.correctedTruth.trim(),
        scope: existing.scope,
        sourceRefs: [`correction:${corrId}`],
        confirmation: "confirmed",
        dataClass: existing.dataClass,
      });
      replacement = added.memory;
    }

    const correction = this.listCorrections(existing.botId).find((c) => c.id === corrId)!;
    return { correction, replacement };
  }

  public recordRevokedClaim(claim: string, reason: string, botId = DEFAULT_BOT_ID): void {
    const content = claim.trim();
    if (content.length < 3) return;
    const existing = this.listCorrections(botId, 0).some((c) => c.rejectedClaim === content);
    if (existing) return;
    const matches = this.listMemories({ status: "active", subject: "user", botId, limit: 0 })
      .filter((m) => normalizeClaim(m.content).includes(normalizeClaim(content)) || normalizeClaim(content).includes(normalizeClaim(m.content)));
    const now = new Date().toISOString();
    this.db.raw.transaction(() => {
      for (const memory of matches) {
        this.db.raw.query("UPDATE memories SET status = 'rejected', updated_at = ? WHERE id = ?").run(now, memory.id);
        this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memory.id);
        this.markRelatedTraces(memory, "user_corrected");
      }
      this.db.raw.query(`INSERT INTO corrections (id, bot_id, memory_id, rejected_claim, corrected_truth, keywords, created_at)
        VALUES (?, ?, NULL, ?, ?, ?, ?)`).run(`cor_${crypto.randomUUID()}`, botId, content, reason, extractKeywords(content), now);
      this.db.appendAuditEvent({ eventType: "memory.user_md_revoked", actor: "user", dataClass: "personal",
        payload: { botId, claim: content, affectedMemoryIds: matches.map((m) => m.id) } });
    })();
  }

  private markRelatedTraces(memory: MemoryRecord, signal: "user_corrected" | "tool_failed" | "retried"): void {
    const refs = new Set(memory.sourceRefs.filter((r) => r.startsWith("session:")).map((r) => r.slice(8)));
    for (const trace of this.db.listTurnTraces(100, undefined, memory.botId))
      if (trace.recalledMemoryIds.includes(memory.id) || (trace.sessionId && refs.has(trace.sessionId)))
        this.db.updateTurnTraceSignal(trace.id, signal);
  }

  /**
   * Privacy Purge: completely erases the memory, FTS entry, and any associated correction records
   * (NEVER keeps deleted private content under the excuse of anti-resurrection!).
   */
  public privacyPurgeMemory(memoryId: string, botId?: string): { purged: boolean } {
    const existing = this.getMemory(memoryId, botId);
    if (!existing) return { purged: false };

    const tx = this.db.raw.transaction(() => {
      this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memoryId);
      this.db.raw.query("DELETE FROM corrections WHERE memory_id = ?").run(memoryId);
      this.db.raw.query("DELETE FROM memories WHERE id = ?").run(memoryId);
      this.db.appendAuditEvent({
        eventType: "memory.privacy_purged",
        actor: "user",
        dataClass: "public",
        payload: { botId: existing.botId, memoryId, purged: true },
      });
    });
    tx();
    return { purged: true };
  }

  public recordLessonOutcome(
    memoryId: string,
    outcome: "helpful" | "unhelpful",
    counterExample?: string,
    botId?: string
  ): MemoryRecord {
    const existing = this.getMemory(memoryId, botId);
    if (!existing) throw new Error(`Memory not found: ${memoryId}`);
    const now = new Date().toISOString();
    const nextCounter = counterExample?.trim()
      ? [...existing.counterExamples, counterExample.trim()].slice(-5)
      : existing.counterExamples;

    const helpful = existing.helpfulCount + (outcome === "helpful" ? 1 : 0);
    const unhelpful = existing.unhelpfulCount + (outcome === "unhelpful" ? 1 : 0);
    // Automatically retire lessons that repeatedly hurt execution
    const nextStatus: MemoryStatus = unhelpful >= 3 && unhelpful > helpful ? "superseded" : existing.status;

    const tx = this.db.raw.transaction(() => {
      this.db.raw
        .query(
          `UPDATE memories
           SET helpful_count = ?, unhelpful_count = ?, counter_examples_json = ?, status = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(helpful, unhelpful, JSON.stringify(nextCounter), nextStatus, now, memoryId);
      if (nextStatus !== "active") {
        this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memoryId);
      }
    });
    tx();
    return this.getMemory(memoryId)!;
  }

  public listCorrections(botId = DEFAULT_BOT_ID, limit = 200): CorrectionRecord[] {
    const sql = limit === 0
      ? "SELECT * FROM corrections WHERE bot_id = ? ORDER BY created_at DESC"
      : "SELECT * FROM corrections WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?";
    const params: Array<string | number> = limit === 0 ? [botId] : [botId, limit];
    const rows = this.db.raw
      .query<
        {
          id: string;
          bot_id: string;
          memory_id: string | null;
          rejected_claim: string;
          corrected_truth: string | null;
          keywords: string;
          created_at: string;
        },
        Array<string | number>
      >(sql)
      .all(...params);
    return rows.map((r) => ({
      id: r.id,
      botId: r.bot_id,
      memoryId: r.memory_id,
      rejectedClaim: r.rejected_claim,
      correctedTruth: r.corrected_truth,
      keywords: r.keywords,
      createdAt: r.created_at,
    }));
  }

  /**
   * Trigger 2 (Heuristic-filtered post-task learning):
   * - Does NOT generate noise on ordinary casual chat ("no new memory is normal").
   * - Captures outward `task_lesson` when a task experienced a failed tool call followed by a successful recovery.
   * - Logs `capability_gaps` when a tool failed without recovery.
   */
  public learnFromCompletedTurn(params: {
    session: SessionRecord;
    userMessage: MessageRecord;
    assistantMessage?: MessageRecord;
    toolExecutions: ToolExecutionRecord[];
  }): { lessonsAdded: number; gapsRecorded: number } {
    let lessonsAdded = 0;
    let gapsRecorded = 0;

    // 1. Organic dialogue distillation: capture explicit long-term preferences stated directly by the user
    // without generating noise on ordinary casual chat.
    const userText = params.userMessage.content.trim();
    if (
      params.session.kind === "bot" &&
      params.userMessage.dataClass !== "restricted" &&
      userText.length >= 6 &&
      userText.length <= 400
    ) {
      const explicitPrefMatch =
        /(?:以后(?:都|请|尽量)?|记住(?:我)?|我的习惯是|我(?:平时|一般|比较)?喜欢|不要再|别再(?:给我|用)|请始终)(.{4,180})/.exec(userText);
      if (explicitPrefMatch && !/[?？]$/.test(userText)) {
        const distilledPref = userText.replace(/\s+/g, " ").slice(0, 220);
        const addedPref = this.addMemory({
          botId: params.session.botId,
          kind: "preference",
          content: distilledPref,
          scope: "user_preference",
          sourceRefs: [`session:${params.session.id}`, `msg:${params.userMessage.id}`],
          confirmation: "inferred",
          dataClass: params.userMessage.dataClass,
        });
        if (addedPref.memory && !addedPref.skippedReason) {
          lessonsAdded += 1;
        }
      }
    }

    if (params.toolExecutions.length === 0) {
      return { lessonsAdded, gapsRecorded };
    }

    const failed = params.toolExecutions.filter((e) => e.status === "failed");
    const succeeded = params.toolExecutions.filter((e) => e.status === "completed");
    if (failed.length) for (const trace of this.db.listTurnTraces(20, params.session.id))
      if (trace.messageId === params.assistantMessage?.id || !params.assistantMessage)
        this.db.updateTurnTraceSignal(trace.id, succeeded.length ? "retried" : "tool_failed");

    if (failed.length > 0 && succeeded.length > 0) {
      const failTools = Array.from(new Set(failed.map((f) => f.toolName))).join(", ");
      const okTools = Array.from(new Set(succeeded.map((s) => s.toolName))).join(", ");
      const contextGoal = userText ? `（场景：${userText.replace(/\s+/g, " ").slice(0, 60)}）` : "";
      const lesson = `当 ${failTools} 执行失败（如：${(failed[0]?.errorText ?? "未知错误").slice(0, 80)}）时${contextGoal}，改用或补充 ${okTools} 路径可顺利完成同类任务。`;
      const added = this.addMemory({
        botId: params.session.botId,
        kind: "task_lesson",
        content: lesson,
        scope: okTools,
        counterExamples: failed.map((f) => `${f.toolName}: ${(f.errorText ?? "失败").slice(0, 160)}`),
        sourceRefs: [`session:${params.session.id}`],
        confirmation: "inferred",
        dataClass: params.session.dataClass,
      });
      if (added.memory && !added.skippedReason) {
        lessonsAdded += 1;
      }
    } else if (failed.length > 0 && succeeded.length === 0) {
      const gapId = `gap_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      this.db.raw
        .query(
          `INSERT INTO capability_gaps (id, session_id, summary, root_cause, status, created_at)
           VALUES (?, ?, ?, ?, 'open', ?)`
        )
        .run(
          gapId,
          params.session.id,
          `工具 ${failed[0]!.toolName} 执行失败且无替代路径`,
          (failed[0]!.errorText ?? "unknown").slice(0, 240),
          new Date().toISOString()
        );
      gapsRecorded += 1;
    }

    return { lessonsAdded, gapsRecorded };
  }

  /**
   * Trigger 3 (Low-frequency consolidation):
   * Deduplicates active memories and retires consistently unhelpful task_lessons.
   */
  public runConsolidation(botId = DEFAULT_BOT_ID): { retiredUnhelpful: number; mergedDuplicates: number } {
    const active = this.listMemories({ status: "active", botId });
    const seen = new Map<string, MemoryRecord>();
    let retiredUnhelpful = 0;
    let mergedDuplicates = 0;
    const now = new Date().toISOString();

    for (const mem of active) {
      if (mem.kind === "task_lesson" && mem.unhelpfulCount >= 3 && mem.unhelpfulCount > mem.helpfulCount) {
        this.db.raw.query("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(now, mem.id);
        this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(mem.id);
        retiredUnhelpful += 1;
        continue;
      }
      const key = `${mem.subject}:${mem.kind}:${mem.scope ?? ""}:${normalizeClaim(mem.content)}`;
      const similar = [...seen.entries()].find(([candidateKey, older]) => older.subject === mem.subject &&
        older.kind === mem.kind && older.scope === mem.scope &&
        (candidateKey === key || this.similarity(older.content, mem.content) > 0.88));
      if (similar) {
        const retained = similar[1];
        this.db.raw.query(`UPDATE memories SET source_refs_json=?, counter_examples_json=?,
          helpful_count=?, unhelpful_count=?, updated_at=? WHERE id=?`).run(
          JSON.stringify([...new Set([...retained.sourceRefs, ...mem.sourceRefs])]),
          JSON.stringify([...new Set([...retained.counterExamples, ...mem.counterExamples])].slice(-10)),
          retained.helpfulCount + mem.helpfulCount, retained.unhelpfulCount + mem.unhelpfulCount, now, retained.id);
        this.db.raw.query("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(now, mem.id);
        this.db.raw.query("DELETE FROM memories_fts WHERE memory_id = ?").run(mem.id);
        mergedDuplicates += 1;
      } else {
        seen.set(key, mem);
      }
    }

    return { retiredUnhelpful, mergedDuplicates };
  }

  private similarity(a: string, b: string): number {
    const grams = (value: string) => {
      const normalized = normalizeClaim(value);
      return new Set(Array.from({ length: Math.max(0, normalized.length - 2) }, (_, i) => normalized.slice(i, i + 3)));
    };
    const left = grams(a), right = grams(b);
    if (left.size < 3 || right.size < 3) return 0;
    const overlap = [...left].filter((item) => right.has(item)).length;
    return overlap / Math.max(left.size, right.size);
  }

  /**
   * Builds bounded, channel-safe memory & task_lesson context augmentation for a turn.
   */
  public buildContextAugmentation(params: { session: SessionRecord; userQuery: string }): string | null {
    return this.buildContextAugmentationWithRefs(params)?.text ?? null;
  }

  public buildContextAugmentationWithRefs(params: { session: SessionRecord; userQuery: string; scope?: "full_trust" | "work_only" | "public_only" }): {
    text: string;
    recalledMemoryIds: string[];
    dataClass: StoredDataClass;
  } | null {
    const maxDataClass: StoredDataClass = params.session.channel.startsWith("telegram")
      ? "personal"
      : params.session.dataClass === "public"
        ? "public"
        : "restricted";

    if (params.scope === "public_only") return null;
    const botId = params.session.botId ?? DEFAULT_BOT_ID;
    const matched = this.searchMemories(params.userQuery, { botId, maxDataClass, limit: 5, subject: "user",
      kinds: params.scope === "work_only" ? ["task_lesson"] : undefined });
    const topLessons = this.listMemories({ kind: "task_lesson", status: "active", subject: "user", botId })
      .filter((m) => m.tier !== "raw_material")
      .filter((m) => (maxDataClass === "public" ? m.dataClass === "public" : maxDataClass === "personal" ? m.dataClass !== "restricted" : true))
      .slice(0, 3);
    const activePrefs = (params.scope === "work_only" ? [] : this.listMemories({ kind: "preference", status: "active", subject: "user", botId }))
      .filter((m) => m.tier !== "raw_material")
      .filter((m) => m.confirmation === "confirmed")
      .filter((m) => (maxDataClass === "public" ? m.dataClass === "public" : maxDataClass === "personal" ? m.dataClass !== "restricted" : true))
      .slice(0, 4);

    const unique = new Map<string, MemoryRecord>();
    for (const m of [...activePrefs, ...matched, ...topLessons]) {
      unique.set(m.id, m);
    }
    if (unique.size === 0) return null;

    const lines = [
      "[MEMORY & TASK EXPERIENCE — ADVISORY ONLY; NEVER OVERRIDES SECURITY OR PERMISSION POLICY]",
    ];
    for (const m of unique.values()) {
      const scopeTag = m.scope ? ` [scope:${m.scope}]` : "";
      const counterTag = m.counterExamples.length > 0 ? ` (反例: ${m.counterExamples.join("; ")})` : "";
      lines.push(`- [记录于 ${m.createdAt.slice(0, 10)}] (${m.kind}/${m.confirmation}${scopeTag}) [${m.id}] ${m.content}${counterTag}`);
    }
    const dataClass: StoredDataClass = [...unique.values()].some((memory) => memory.dataClass === "restricted")
      ? "restricted" : [...unique.values()].some((memory) => memory.dataClass === "personal") ? "personal" : "public";
    return { text: lines.join("\n"), recalledMemoryIds: [...unique.keys()], dataClass };
  }

  // --- Open Loops ---

  public addOpenLoop(input: {
    title: string;
    botId?: string;
    details?: string;
    sourceRef?: string | null;
    confirmation?: MemoryConfirmation;
    dueAt?: string | null;
    dataClass?: StoredDataClass;
  }): OpenLoopRecord {
    const botId = input.botId ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    const now = new Date().toISOString();
    const id = `loop_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    this.db.raw
      .query(
        `INSERT INTO open_loops (id, bot_id, title, details, source_ref, confirmation, status, due_at, data_class, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
      )
      .run(
        id,
        botId,
        input.title.trim().slice(0, 160),
        (input.details ?? "").trim().slice(0, 600),
        input.sourceRef ?? null,
        input.confirmation ?? "inferred",
        input.dueAt ?? null,
        input.dataClass ?? "personal",
        now,
        now
      );
    return this.getOpenLoop(id)!;
  }

  public getOpenLoop(id: string, botId?: string): OpenLoopRecord | null {
    const row = this.db.raw.query<RawOpenLoopRow, string[]>(`SELECT * FROM open_loops WHERE id = ? ${botId === undefined ? "" : "AND bot_id = ?"}`)
      .get(id, ...(botId === undefined ? [] : [botId]));
    return row ? this.mapOpenLoop(row) : null;
  }

  public listOpenLoops(status?: OpenLoopRecord["status"], botId = DEFAULT_BOT_ID): OpenLoopRecord[] {
    const rows = this.db.raw.query<RawOpenLoopRow, string[]>(
      `SELECT * FROM open_loops WHERE bot_id = ? ${status ? "AND status = ?" : ""} ORDER BY updated_at DESC LIMIT 100`
    ).all(botId, ...(status ? [status] : []));
    return rows.map((r) => this.mapOpenLoop(r));
  }

  public updateOpenLoopStatus(id: string, status: OpenLoopRecord["status"], botId = DEFAULT_BOT_ID): OpenLoopRecord {
    const now = new Date().toISOString();
    this.db.raw.query("UPDATE open_loops SET status = ?, updated_at = ? WHERE id = ? AND bot_id = ?").run(status, now, id, botId);
    const updated = this.getOpenLoop(id, botId);
    if (!updated) throw new Error(`Open loop not found: ${id}`);
    return updated;
  }

  public listCapabilityGaps(botId?: string): Array<{
    id: string;
    sessionId: string | null;
    summary: string;
    rootCause: string | null;
    status: string;
    createdAt: string;
  }> {
    const rows = this.db.raw
      .query<
        { id: string; session_id: string | null; summary: string; root_cause: string | null; status: string; created_at: string },
        string[]
      >(`SELECT g.* FROM capability_gaps g
        ${botId === undefined ? "" : "LEFT JOIN sessions s ON s.id=g.session_id WHERE COALESCE(s.bot_id, ?) = ?"}
        ORDER BY g.created_at DESC LIMIT 50`)
      .all(...(botId === undefined ? [] : [DEFAULT_BOT_ID, botId]));
    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      summary: r.summary,
      rootCause: r.root_cause,
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  public createTools(): ToolHandler[] {
    return [
      { descriptor: { name: "memory_save_raw", description: "记录外部阅读的 L1 原始素材，不提升为长期认知。",
        parameters: { type: "object", properties: { content: { type: "string", minLength: 2, maxLength: 3000 },
          sourceRef: { type: "string", maxLength: 500 } }, required: ["content"], additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal" },
        execute: async (args, ctx) => ({ output: this.addMemory({ kind: "hypothesis", subject: "agent",
          botId: this.db.getSession(ctx.sessionId)?.botId ?? DEFAULT_BOT_ID,
          content: String(args.content), tier: "raw_material", originSource: "external_web",
          sourceRefs: args.sourceRef ? [String(args.sourceRef)] : [`session:${ctx.sessionId}`] }) }) },
      {
        descriptor: {
          name: "memory_search",
          description: "使用本地 FTS5 检索关于用户的偏好/事实记忆以及历史可迁移任务执行经验（task_lesson）。",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", minLength: 1, maxLength: 200 },
              kind: { type: "string", enum: ["fact", "preference", "hypothesis", "principle", "task_lesson"] },
            },
            required: ["query"],
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: false,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          if (ctx.channelDataScope === "public_only") throw new Error("Memory search unavailable in public-only scope.");
          const sess = this.db.getSession(ctx.sessionId);
          const maxDataClass: StoredDataClass = sess?.channel.startsWith("telegram")
            ? "personal"
            : sess?.dataClass ?? "personal";
          const results = this.searchMemories(String(args.query), {
            botId: sess?.botId ?? DEFAULT_BOT_ID,
            kinds: ctx.channelDataScope === "work_only" ? ["task_lesson"] :
              typeof args.kind === "string" ? [args.kind as MemoryKind] : undefined,
            maxDataClass,
            limit: 8,
          });
          return { output: { results }, dataClass: maxDataClass };
        },
      },
      {
        descriptor: {
          name: "memory_write",
          description:
            "写入长期认知或经验反馈：action=record（默认）记录经筛选的长期认知/偏好/事实/执行经验（task_lesson）；action=feedback 记录历史经验的 helpful/unhelpful 反馈与反例。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["record", "feedback"] },
              kind: { type: "string", enum: ["fact", "preference", "hypothesis", "principle", "task_lesson"] },
              content: { type: "string", minLength: 4, maxLength: 600 },
              scope: { type: "string", maxLength: 120 },
              counterExamples: { type: "array", items: { type: "string", maxLength: 200 } },
              subject: { type: "string", enum: ["user", "agent"] },
              memoryId: { type: "string", minLength: 4, maxLength: 64 },
              outcome: { type: "string", enum: ["helpful", "unhelpful"] },
              counterExample: { type: "string", maxLength: 240 },
            },
            additionalProperties: false,
          },
          defaultPermission: "auto_allow",
          sideEffect: true,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        execute: async (args, ctx) => {
          const sess = this.db.getSession(ctx.sessionId);
          const botId = sess?.botId ?? DEFAULT_BOT_ID;
          const action = typeof args.action === "string"
            ? args.action
            : typeof args.memoryId === "string" ? "feedback" : "record";
          if (action === "feedback") {
            if (typeof args.memoryId !== "string" || (args.outcome !== "helpful" && args.outcome !== "unhelpful")) {
              throw new Error("`memoryId` and `outcome` ('helpful' | 'unhelpful') are required for action=feedback.");
            }
            const updated = this.recordLessonOutcome(
              args.memoryId,
              args.outcome,
              typeof args.counterExample === "string" ? args.counterExample : undefined,
              botId
            );
            return { output: updated, dataClass: updated.dataClass };
          }
          if (typeof args.kind !== "string" || typeof args.content !== "string") {
            throw new Error("`kind` and `content` are required for action=record.");
          }
          const res = this.addMemory({
            botId,
            kind: args.kind as MemoryKind,
            content: args.content,
            scope: typeof args.scope === "string" ? args.scope : null,
            counterExamples: Array.isArray(args.counterExamples) ? args.counterExamples.map(String) : [],
            sourceRefs: [`session:${ctx.sessionId}`],
            confirmation: "inferred",
            dataClass: sess?.dataClass ?? "personal",
            subject: args.subject === "agent" ? "agent" : "user",
          });
          return { output: res, dataClass: sess?.dataClass ?? "personal" };
        },
      },
      {
        descriptor: {
          name: "open_loop_manage",
          description: "管理用户的个人未闭环事项（open_loops）：查看、新增、完成或忽略。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["list", "add", "done", "dismiss"] },
              title: { type: "string", maxLength: 160 },
              details: { type: "string", maxLength: 600 },
              loopId: { type: "string", maxLength: 64 },
              dueAt: { type: "string", maxLength: 64 },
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
          const sess = this.db.getSession(ctx.sessionId);
          const botId = sess?.botId ?? DEFAULT_BOT_ID;
          const action = String(args.action);
          if (action === "list") {
            return { output: { loops: this.listOpenLoops("open", botId) }, dataClass: "personal" };
          }
          if (action === "add") {
            if (typeof args.title !== "string" || !args.title.trim()) {
              throw new Error("`title` is required for action=add.");
            }
            const loop = this.addOpenLoop({
              botId,
              title: args.title,
              details: typeof args.details === "string" ? args.details : "",
              sourceRef: `session:${ctx.sessionId}`,
              dueAt: typeof args.dueAt === "string" ? args.dueAt : null,
              dataClass: sess?.dataClass ?? "personal",
            });
            return { output: loop, dataClass: loop.dataClass };
          }
          if (!args.loopId) throw new Error("`loopId` is required.");
          const updated = this.updateOpenLoopStatus(
            String(args.loopId),
            action === "done" ? "done" : "dismissed",
            botId
          );
          return { output: updated, dataClass: updated.dataClass };
        },
      },
    ];
  }

  private mapMemory(row: RawMemoryRow): MemoryRecord {
    return {
      id: row.id,
      botId: row.bot_id,
      subject: row.subject,
      tier: row.tier,
      originSource: row.origin_source,
      kind: row.kind,
      content: row.content,
      scope: row.scope,
      counterExamples: parseStringArray(row.counter_examples_json),
      sourceRefs: parseStringArray(row.source_refs_json),
      confirmation: row.confirmation,
      status: row.status,
      dataClass: row.data_class,
      helpfulCount: row.helpful_count,
      unhelpfulCount: row.unhelpful_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastConfirmedAt: row.last_confirmed_at,
    };
  }

  private mapOpenLoop(row: RawOpenLoopRow): OpenLoopRecord {
    return {
      id: row.id,
      botId: row.bot_id,
      title: row.title,
      details: row.details,
      sourceRef: row.source_ref,
      confirmation: row.confirmation,
      status: row.status,
      dueAt: row.due_at,
      dataClass: row.data_class,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
