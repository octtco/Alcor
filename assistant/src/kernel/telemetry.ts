import { randomUUID } from "node:crypto";
import type { ModelRoleSlot, TelemetryTaskKind } from "../types.ts";
import type { KernelDatabase } from "./db.ts";
import { detectInlineSecretPattern } from "./egress.ts";

export type ExecutionSpanKind =
  | "turn"
  | "context_assemble"
  | "model_call"
  | "tool_search"
  | "tool_call"
  | "approval_gate"
  | "distill"
  | "wake"
  | "compaction"
  | "other";

export type ExecutionSpanStatus =
  | "started"
  | "completed"
  | "failed"
  | "aborted"
  | "blocked"
  | "awaiting_approval";

export type TelemetryEventCategory =
  | "ui_click"
  | "navigation"
  | "funnel"
  | "lifecycle"
  | "performance"
  | "system";

export type TelemetryPlatform = "macos" | "ios" | "web" | "telegram" | "backend";

export interface ExecutionSpanInput {
  traceId: string;
  parentSpanId?: string | null;
  seq?: number;
  taskKind: TelemetryTaskKind;
  spanKind: ExecutionSpanKind;
  name: string;
  sessionId?: string | null;
  messageId?: string | null;
  roleSlot?: ModelRoleSlot | null;
  provider?: string | null;
  model?: string | null;
  status?: ExecutionSpanStatus;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  ttftMs?: number | null;
  durationMs?: number;
  attributes?: Record<string, unknown>;
  startedAt?: string;
  endedAt?: string | null;
}

export interface ExecutionSpanRecord {
  id: string;
  traceId: string;
  parentSpanId: string | null;
  seq: number;
  taskKind: TelemetryTaskKind;
  spanKind: ExecutionSpanKind;
  name: string;
  sessionId: string | null;
  messageId: string | null;
  roleSlot: ModelRoleSlot | null;
  provider: string | null;
  model: string | null;
  status: ExecutionSpanStatus;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  ttftMs: number | null;
  durationMs: number;
  attributes: Record<string, unknown>;
  startedAt: string;
  endedAt: string | null;
}

export interface TelemetryEventInput {
  eventName: string;
  category?: TelemetryEventCategory;
  surface?: string;
  target?: string | null;
  platform?: TelemetryPlatform;
  appVersion?: string | null;
  clientSessionId?: string | null;
  sessionId?: string | null;
  traceId?: string | null;
  durationMs?: number | null;
  properties?: Record<string, unknown>;
  clientTs?: string;
}

export interface TelemetryEventRecord {
  id: string;
  eventName: string;
  category: TelemetryEventCategory;
  surface: string;
  target: string | null;
  platform: TelemetryPlatform;
  appVersion: string | null;
  clientSessionId: string | null;
  sessionId: string | null;
  traceId: string | null;
  durationMs: number | null;
  properties: Record<string, unknown>;
  clientTs: string;
  createdAt: string;
}

export interface TelemetryTraceWaterfall {
  traceId: string;
  taskKind: TelemetryTaskKind;
  sessionId: string | null;
  messageId: string | null;
  status: ExecutionSpanStatus;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  totalDurationMs: number;
  startedAt: string;
  spans: ExecutionSpanRecord[];
}

export interface TelemetrySummary {
  windowHours: number;
  generatedAt: string;
  totals: {
    traces: number;
    modelCalls: number;
    toolCalls: number;
    uiEvents: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
  };
  byTaskKind: Array<{
    taskKind: TelemetryTaskKind;
    traceCount: number;
    modelCalls: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
    avgDurationMs: number;
    avgTtftMs: number | null;
    errorCount: number;
    abortCount: number;
  }>;
  byTool: Array<{
    toolName: string;
    calls: number;
    succeeded: number;
    failed: number;
    approvalGated: number;
    avgDurationMs: number;
    maxDurationMs: number;
  }>;
  byModel: Array<{
    provider: string;
    model: string;
    calls: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
    avgTtftMs: number | null;
  }>;
  topInteractions: Array<{
    eventName: string;
    surface: string;
    target: string | null;
    count: number;
    platforms: string[];
  }>;
  upgradeSignals: {
    approvalDiffInspectCount: number;
    approvalApproveCount: number;
    approvalRejectCount: number;
    traceExpandCount: number;
    traceDotClickCount: number;
    sideChatCreateCount: number;
    sideChatDistillCount: number;
    streamAbortCount: number;
    layoutWideCount: number;
    layoutNarrowCount: number;
  };
}

const VALID_TASK_KINDS = new Set<TelemetryTaskKind>([
  "main_chat", "side_chat", "work_session", "work_fast_path",
  "moment_wake", "web_distill", "eval_lab", "routine", "other",
]);
const VALID_SPAN_KINDS = new Set<ExecutionSpanKind>([
  "turn", "context_assemble", "model_call", "tool_search",
  "tool_call", "approval_gate", "distill", "wake", "compaction", "other",
]);
const VALID_SPAN_STATUSES = new Set<ExecutionSpanStatus>([
  "started", "completed", "failed", "aborted", "blocked", "awaiting_approval",
]);
const VALID_CATEGORIES = new Set<TelemetryEventCategory>([
  "ui_click", "navigation", "funnel", "lifecycle", "performance", "system",
]);
const VALID_PLATFORMS = new Set<TelemetryPlatform>(["macos", "ios", "web", "telegram", "backend"]);

const BLOCKED_PROP_KEYS = new Set([
  "apikey", "api_key", "token", "secret", "password", "authorization",
  "content", "prompt", "message", "body", "rawtext", "raw_text", "cookie",
]);

function safeShortString(value: string, maxLen = 120): string {
  const trimmed = value.trim().slice(0, maxLen);
  if (detectInlineSecretPattern([trimmed])) return "[REDACTED_SECRET]";
  return trimmed;
}

/** Scrubs secrets, raw message bodies, and oversized values before local SQLite storage. */
export function sanitizeTelemetryProperties(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (count >= 24) break;
    const key = rawKey.trim().slice(0, 64);
    if (!key || BLOCKED_PROP_KEYS.has(key.toLowerCase())) continue;
    if (rawVal === null && key === "cachePrefixDrift") {
      out[key] = null;
      count += 1;
    } else if (rawVal === null || rawVal === undefined) {
      continue;
    } else if (typeof rawVal === "boolean") {
      out[key] = rawVal;
      count += 1;
    } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      out[key] = rawVal;
      count += 1;
    } else if (typeof rawVal === "string") {
      out[key] = safeShortString(rawVal, 160);
      count += 1;
    } else if (Array.isArray(rawVal)) {
      const cleaned = rawVal.slice(0, 12).map((item) =>
        typeof item === "string" ? safeShortString(item, 64)
          : (typeof item === "number" && Number.isFinite(item)) || typeof item === "boolean" ? item
          : null
      ).filter((x) => x !== null);
      out[key] = cleaned;
      count += 1;
    }
  }
  return out;
}

interface RawSpanRow {
  id: string;
  trace_id: string;
  parent_span_id: string | null;
  seq: number;
  task_kind: TelemetryTaskKind;
  span_kind: ExecutionSpanKind;
  name: string;
  session_id: string | null;
  message_id: string | null;
  role_slot: ModelRoleSlot | null;
  provider: string | null;
  model: string | null;
  status: ExecutionSpanStatus;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cost_usd: number;
  ttft_ms: number | null;
  duration_ms: number;
  attributes_json: string;
  started_at: string;
  ended_at: string | null;
}

interface RawEventRow {
  id: string;
  event_name: string;
  category: TelemetryEventCategory;
  surface: string;
  target: string | null;
  platform: TelemetryPlatform;
  app_version: string | null;
  client_session_id: string | null;
  session_id: string | null;
  trace_id: string | null;
  duration_ms: number | null;
  properties_json: string;
  client_ts: string;
  created_at: string;
}

function safeParseJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Local-first Kernel telemetry & execution observability store.
 * Strictly zero external network egress and zero imports from `src/agent/`.
 */
export class TelemetryStore {
  private readonly traceSeq = new Map<string, number>();

  constructor(private readonly db: KernelDatabase) {}

  public newTraceId(prefix = "tr"): string {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }

  public nextSeq(traceId: string): number {
    const cached = this.traceSeq.get(traceId);
    if (cached !== undefined) {
      const next = cached + 1;
      this.traceSeq.set(traceId, next);
      return next;
    }
    const row = this.db.raw
      .query<{ max_seq: number | null }, [string]>("SELECT MAX(seq) AS max_seq FROM execution_spans WHERE trace_id = ?")
      .get(traceId);
    const next = (row?.max_seq ?? 0) + 1;
    this.traceSeq.set(traceId, next);
    if (this.traceSeq.size > 512) {
      const firstKey = this.traceSeq.keys().next().value;
      if (firstKey) this.traceSeq.delete(firstKey);
    }
    return next;
  }

  public recordSpan(input: ExecutionSpanInput): ExecutionSpanRecord {
    const id = `span_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();
    const taskKind: TelemetryTaskKind = VALID_TASK_KINDS.has(input.taskKind) ? input.taskKind : "other";
    const spanKind: ExecutionSpanKind = VALID_SPAN_KINDS.has(input.spanKind) ? input.spanKind : "other";
    const status: ExecutionSpanStatus = input.status && VALID_SPAN_STATUSES.has(input.status) ? input.status : "completed";
    const seq = typeof input.seq === "number" && Number.isInteger(input.seq) && input.seq > 0
      ? input.seq
      : this.nextSeq(input.traceId);
    const attrs = sanitizeTelemetryProperties(input.attributes);
    const startedAt = input.startedAt ?? now;
    const endedAt = input.endedAt === undefined ? now : input.endedAt;
    const inputTokens = Math.max(0, Math.round(input.inputTokens ?? 0));
    const cachedTokens = Math.max(0, Math.round(input.cachedTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(input.outputTokens ?? 0));
    const costUsd = Number(Math.max(0, input.costUsd ?? 0).toFixed(6));
    const ttftMs = input.ttftMs !== undefined && input.ttftMs !== null && Number.isFinite(input.ttftMs)
      ? Math.max(0, Math.round(input.ttftMs))
      : null;
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));

    this.db.raw
      .query(
        `INSERT INTO execution_spans (
          id, trace_id, parent_span_id, seq, task_kind, span_kind, name,
          session_id, message_id, role_slot, provider, model, status,
          input_tokens, cached_tokens, output_tokens, cost_usd,
          ttft_ms, duration_ms, attributes_json, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.traceId.slice(0, 80),
        input.parentSpanId ?? null,
        seq,
        taskKind,
        spanKind,
        safeShortString(input.name, 100),
        input.sessionId ?? null,
        input.messageId ?? null,
        input.roleSlot ?? null,
        input.provider ? safeShortString(input.provider, 60) : null,
        input.model ? safeShortString(input.model, 100) : null,
        status,
        inputTokens,
        cachedTokens,
        outputTokens,
        costUsd,
        ttftMs,
        durationMs,
        JSON.stringify(attrs),
        startedAt,
        endedAt
      );

    return {
      id,
      traceId: input.traceId,
      parentSpanId: input.parentSpanId ?? null,
      seq,
      taskKind,
      spanKind,
      name: safeShortString(input.name, 100),
      sessionId: input.sessionId ?? null,
      messageId: input.messageId ?? null,
      roleSlot: input.roleSlot ?? null,
      provider: input.provider ?? null,
      model: input.model ?? null,
      status,
      inputTokens,
      cachedTokens,
      outputTokens,
      costUsd,
      ttftMs,
      durationMs,
      attributes: attrs,
      startedAt,
      endedAt,
    };
  }

  public recordEvents(events: readonly TelemetryEventInput[]): { accepted: number; ids: string[] } {
    const capped = events.slice(0, 100);
    const now = new Date().toISOString();
    const ids: string[] = [];

    const stmt = this.db.raw.query(
      `INSERT INTO telemetry_events (
        id, event_name, category, surface, target, platform, app_version,
        client_session_id, session_id, trace_id, duration_ms, properties_json,
        client_ts, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    this.db.raw.transaction(() => {
      for (const raw of capped) {
        if (!raw || typeof raw.eventName !== "string" || !raw.eventName.trim()) continue;
        const id = `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const eventName = raw.eventName.trim().slice(0, 80).replace(/[^\w.:-]/g, "_");
        const category: TelemetryEventCategory = raw.category && VALID_CATEGORIES.has(raw.category)
          ? raw.category
          : "ui_click";
        const surface = safeShortString(raw.surface ?? "unknown", 64) || "unknown";
        const target = raw.target ? safeShortString(raw.target, 80) : null;
        const platform: TelemetryPlatform = raw.platform && VALID_PLATFORMS.has(raw.platform)
          ? raw.platform
          : "macos";
        const appVersion = raw.appVersion ? safeShortString(raw.appVersion, 32) : null;
        const clientSessionId = raw.clientSessionId ? raw.clientSessionId.trim().slice(0, 64) : null;
        const sessionId = raw.sessionId ? raw.sessionId.trim().slice(0, 80) : null;
        const traceId = raw.traceId ? raw.traceId.trim().slice(0, 80) : null;
        const durationMs = raw.durationMs !== undefined && raw.durationMs !== null && Number.isFinite(raw.durationMs)
          ? Math.max(0, Math.round(raw.durationMs))
          : null;
        const props = sanitizeTelemetryProperties(raw.properties);
        const clientTs = typeof raw.clientTs === "string" && raw.clientTs.length >= 10 ? raw.clientTs.slice(0, 40) : now;

        stmt.run(
          id,
          eventName,
          category,
          surface,
          target,
          platform,
          appVersion,
          clientSessionId,
          sessionId,
          traceId,
          durationMs,
          JSON.stringify(props),
          clientTs,
          now
        );
        ids.push(id);
      }
    })();

    return { accepted: ids.length, ids };
  }

  private mapSpan(r: RawSpanRow): ExecutionSpanRecord {
    return {
      id: r.id,
      traceId: r.trace_id,
      parentSpanId: r.parent_span_id,
      seq: r.seq,
      taskKind: r.task_kind,
      spanKind: r.span_kind,
      name: r.name,
      sessionId: r.session_id,
      messageId: r.message_id,
      roleSlot: r.role_slot,
      provider: r.provider,
      model: r.model,
      status: r.status,
      inputTokens: r.input_tokens,
      cachedTokens: r.cached_tokens,
      outputTokens: r.output_tokens,
      costUsd: r.cost_usd,
      ttftMs: r.ttft_ms,
      durationMs: r.duration_ms,
      attributes: safeParseJson(r.attributes_json),
      startedAt: r.started_at,
      endedAt: r.ended_at,
    };
  }

  private mapEvent(r: RawEventRow): TelemetryEventRecord {
    return {
      id: r.id,
      eventName: r.event_name,
      category: r.category,
      surface: r.surface,
      target: r.target,
      platform: r.platform,
      appVersion: r.app_version,
      clientSessionId: r.client_session_id,
      sessionId: r.session_id,
      traceId: r.trace_id,
      durationMs: r.duration_ms,
      properties: safeParseJson(r.properties_json),
      clientTs: r.client_ts,
      createdAt: r.created_at,
    };
  }

  public listRecentTraces(limit = 25, taskKind?: TelemetryTaskKind): TelemetryTraceWaterfall[] {
    const capped = Math.min(100, Math.max(1, limit));
    const traceRows = taskKind && VALID_TASK_KINDS.has(taskKind)
      ? this.db.raw
          .query<{ trace_id: string; started_at: string }, [string, number]>(
            `SELECT trace_id, MIN(started_at) AS started_at
             FROM execution_spans
             WHERE task_kind = ?
             GROUP BY trace_id
             ORDER BY started_at DESC
             LIMIT ?`
          )
          .all(taskKind, capped)
      : this.db.raw
          .query<{ trace_id: string; started_at: string }, [number]>(
            `SELECT trace_id, MIN(started_at) AS started_at
             FROM execution_spans
             GROUP BY trace_id
             ORDER BY started_at DESC
             LIMIT ?`
          )
          .all(capped);

    const spanStmt = this.db.raw.query<RawSpanRow, [string]>(
      "SELECT * FROM execution_spans WHERE trace_id = ? ORDER BY seq ASC, started_at ASC"
    );

    return traceRows.map((tr) => {
      const spans = spanStmt.all(tr.trace_id).map((r) => this.mapSpan(r));
      const rootTurn = spans.find((s) => s.spanKind === "turn");
      const modelSpans = spans.filter((s) => s.spanKind === "model_call");
      const totalInputTokens = modelSpans.reduce((sum, s) => sum + s.inputTokens, 0);
      const totalCachedTokens = modelSpans.reduce((sum, s) => sum + s.cachedTokens, 0);
      const totalOutputTokens = modelSpans.reduce((sum, s) => sum + s.outputTokens, 0);
      const totalCostUsd = Number(modelSpans.reduce((sum, s) => sum + s.costUsd, 0).toFixed(6));
      const totalDurationMs = rootTurn?.durationMs ?? spans.reduce((sum, s) => sum + s.durationMs, 0);
      const first = spans[0]!;
      const status: ExecutionSpanStatus = rootTurn?.status
        ?? (spans.some((s) => s.status === "failed") ? "failed"
          : spans.some((s) => s.status === "aborted") ? "aborted" : "completed");

      return {
        traceId: tr.trace_id,
        taskKind: first.taskKind,
        sessionId: first.sessionId,
        messageId: first.messageId,
        status,
        totalInputTokens,
        totalCachedTokens,
        totalOutputTokens,
        totalCostUsd,
        totalDurationMs,
        startedAt: tr.started_at,
        spans,
      };
    });
  }

  public listRecentEvents(
    limit = 100,
    filters: { category?: TelemetryEventCategory; surface?: string; platform?: TelemetryPlatform; eventName?: string } = {}
  ): TelemetryEventRecord[] {
    const capped = Math.min(500, Math.max(1, limit));
    const where: string[] = [];
    const args: Array<string | number> = [];

    if (filters.category && VALID_CATEGORIES.has(filters.category)) {
      where.push("category = ?");
      args.push(filters.category);
    }
    if (filters.surface) {
      where.push("surface = ?");
      args.push(filters.surface);
    }
    if (filters.platform && VALID_PLATFORMS.has(filters.platform)) {
      where.push("platform = ?");
      args.push(filters.platform);
    }
    if (filters.eventName) {
      where.push("event_name = ?");
      args.push(filters.eventName);
    }

    const sql = `SELECT * FROM telemetry_events${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    args.push(capped);
    return this.db.raw.query<RawEventRow, Array<string | number>>(sql).all(...args).map((r) => this.mapEvent(r));
  }

  public getSummary(windowHours = 168): TelemetrySummary {
    const hours = Math.min(24 * 365, Math.max(1, Math.round(windowHours)));
    const cutoff = new Date(Date.now() - hours * 3_600_000).toISOString();

    const taskRows = this.db.raw
      .query<
        {
          task_kind: TelemetryTaskKind;
          trace_count: number;
          model_calls: number;
          input_tokens: number;
          cached_tokens: number;
          output_tokens: number;
          cost_usd: number;
          avg_duration_ms: number | null;
          avg_ttft_ms: number | null;
          error_count: number;
          abort_count: number;
        },
        [string]
      >(
        `SELECT
          task_kind,
          COUNT(DISTINCT trace_id) AS trace_count,
          SUM(CASE WHEN span_kind = 'model_call' THEN 1 ELSE 0 END) AS model_calls,
          SUM(CASE WHEN span_kind = 'model_call' THEN input_tokens ELSE 0 END) AS input_tokens,
          SUM(CASE WHEN span_kind = 'model_call' THEN cached_tokens ELSE 0 END) AS cached_tokens,
          SUM(CASE WHEN span_kind = 'model_call' THEN output_tokens ELSE 0 END) AS output_tokens,
          SUM(CASE WHEN span_kind = 'model_call' THEN cost_usd ELSE 0 END) AS cost_usd,
          AVG(CASE WHEN span_kind = 'turn' THEN duration_ms ELSE NULL END) AS avg_duration_ms,
          AVG(CASE WHEN span_kind = 'model_call' AND ttft_ms IS NOT NULL THEN ttft_ms ELSE NULL END) AS avg_ttft_ms,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS error_count,
          SUM(CASE WHEN status = 'aborted' THEN 1 ELSE 0 END) AS abort_count
        FROM execution_spans
        WHERE started_at >= ?
        GROUP BY task_kind
        ORDER BY (input_tokens + output_tokens) DESC, trace_count DESC`
      )
      .all(cutoff);

    const byTaskKind = taskRows.map((r) => {
      const inputTokens = r.input_tokens ?? 0;
      const cachedTokens = r.cached_tokens ?? 0;
      const outputTokens = r.output_tokens ?? 0;
      return {
        taskKind: r.task_kind,
        traceCount: r.trace_count ?? 0,
        modelCalls: r.model_calls ?? 0,
        inputTokens,
        cachedTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        cacheHitRate: inputTokens > 0 ? Number((cachedTokens / inputTokens).toFixed(4)) : 0,
        costUsd: Number((r.cost_usd ?? 0).toFixed(6)),
        avgDurationMs: Math.round(r.avg_duration_ms ?? 0),
        avgTtftMs: r.avg_ttft_ms !== null ? Math.round(r.avg_ttft_ms) : null,
        errorCount: r.error_count ?? 0,
        abortCount: r.abort_count ?? 0,
      };
    });

    const toolRows = this.db.raw
      .query<
        {
          name: string;
          calls: number;
          succeeded: number;
          failed: number;
          approval_gated: number;
          avg_duration_ms: number;
          max_duration_ms: number;
        },
        [string]
      >(
        `SELECT
          name,
          COUNT(*) AS calls,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN status = 'failed' OR status = 'blocked' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END) AS approval_gated,
          AVG(duration_ms) AS avg_duration_ms,
          MAX(duration_ms) AS max_duration_ms
        FROM execution_spans
        WHERE started_at >= ? AND span_kind IN ('tool_call', 'tool_search')
        GROUP BY name
        ORDER BY calls DESC
        LIMIT 30`
      )
      .all(cutoff);

    const byTool = toolRows.map((r) => ({
      toolName: r.name.replace(/^tool\./, ""),
      calls: r.calls,
      succeeded: r.succeeded,
      failed: r.failed,
      approvalGated: r.approval_gated,
      avgDurationMs: Math.round(r.avg_duration_ms ?? 0),
      maxDurationMs: Math.round(r.max_duration_ms ?? 0),
    }));

    const modelRows = this.db.raw
      .query<
        {
          provider: string;
          model: string;
          calls: number;
          input_tokens: number;
          cached_tokens: number;
          output_tokens: number;
          cost_usd: number;
          avg_ttft_ms: number | null;
        },
        [string]
      >(
        `SELECT
          COALESCE(provider, 'unknown') AS provider,
          COALESCE(model, 'unknown') AS model,
          COUNT(*) AS calls,
          SUM(input_tokens) AS input_tokens,
          SUM(cached_tokens) AS cached_tokens,
          SUM(output_tokens) AS output_tokens,
          SUM(cost_usd) AS cost_usd,
          AVG(ttft_ms) AS avg_ttft_ms
        FROM execution_spans
        WHERE started_at >= ? AND span_kind = 'model_call'
        GROUP BY provider, model
        ORDER BY (input_tokens + output_tokens) DESC`
      )
      .all(cutoff);

    const byModel = modelRows.map((r) => {
      const inputTokens = r.input_tokens ?? 0;
      const cachedTokens = r.cached_tokens ?? 0;
      const outputTokens = r.output_tokens ?? 0;
      return {
        provider: r.provider,
        model: r.model,
        calls: r.calls,
        inputTokens,
        cachedTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        cacheHitRate: inputTokens > 0 ? Number((cachedTokens / inputTokens).toFixed(4)) : 0,
        costUsd: Number((r.cost_usd ?? 0).toFixed(6)),
        avgTtftMs: r.avg_ttft_ms !== null ? Math.round(r.avg_ttft_ms) : null,
      };
    });

    const interactionRows = this.db.raw
      .query<{ event_name: string; surface: string; target: string | null; cnt: number; platforms: string }, [string]>(
        `SELECT
          event_name,
          surface,
          target,
          COUNT(*) AS cnt,
          GROUP_CONCAT(DISTINCT platform) AS platforms
        FROM telemetry_events
        WHERE created_at >= ?
        GROUP BY event_name, surface, target
        ORDER BY cnt DESC
        LIMIT 30`
      )
      .all(cutoff);

    const topInteractions = interactionRows.map((r) => ({
      eventName: r.event_name,
      surface: r.surface,
      target: r.target,
      count: r.cnt,
      platforms: (r.platforms ?? "").split(",").filter(Boolean),
    }));

    const countEvent = (eventName: string, propMatch?: string): number => {
      if (propMatch) {
        return (
          this.db.raw
            .query<{ c: number }, [string, string, string]>(
              "SELECT COUNT(*) AS c FROM telemetry_events WHERE created_at >= ? AND event_name = ? AND properties_json LIKE ?"
            )
            .get(cutoff, eventName, `%${propMatch}%`)?.c ?? 0
        );
      }
      return (
        this.db.raw
          .query<{ c: number }, [string, string]>(
            "SELECT COUNT(*) AS c FROM telemetry_events WHERE created_at >= ? AND event_name = ?"
          )
          .get(cutoff, eventName)?.c ?? 0
      );
    };

    const totalEvents =
      this.db.raw
        .query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM telemetry_events WHERE created_at >= ?")
        .get(cutoff)?.c ?? 0;

    const totalTraces = byTaskKind.reduce((s, r) => s + r.traceCount, 0);
    const totalModelCalls = byTaskKind.reduce((s, r) => s + r.modelCalls, 0);
    const totalToolCalls = byTool.reduce((s, r) => s + r.calls, 0);
    const totalInput = byTaskKind.reduce((s, r) => s + r.inputTokens, 0);
    const totalCached = byTaskKind.reduce((s, r) => s + r.cachedTokens, 0);
    const totalOutput = byTaskKind.reduce((s, r) => s + r.outputTokens, 0);
    const totalCost = Number(byTaskKind.reduce((s, r) => s + r.costUsd, 0).toFixed(6));

    return {
      windowHours: hours,
      generatedAt: new Date().toISOString(),
      totals: {
        traces: totalTraces,
        modelCalls: totalModelCalls,
        toolCalls: totalToolCalls,
        uiEvents: totalEvents,
        inputTokens: totalInput,
        cachedTokens: totalCached,
        outputTokens: totalOutput,
        totalTokens: totalInput + totalOutput,
        cacheHitRate: totalInput > 0 ? Number((totalCached / totalInput).toFixed(4)) : 0,
        costUsd: totalCost,
      },
      byTaskKind,
      byTool,
      byModel,
      topInteractions,
      upgradeSignals: {
        approvalDiffInspectCount: countEvent("approval.layer_toggle", '"layer":"diff"'),
        approvalApproveCount: countEvent("approval.approve_click"),
        approvalRejectCount: countEvent("approval.reject_click"),
        traceExpandCount: countEvent("trace_card.expand_toggle"),
        traceDotClickCount: countEvent("trace_card.dot_click"),
        sideChatCreateCount: countEvent("side_chat.create_submit"),
        sideChatDistillCount: countEvent("side_chat.distill_submit"),
        streamAbortCount: countEvent("dialogue.abort_click"),
        layoutWideCount: countEvent("layout.mode_changed", '"mode":"wide_profile"'),
        layoutNarrowCount: countEvent("layout.mode_changed", '"mode":"narrow_avatar"'),
      },
    };
  }

  public exportJsonl(kind: "all" | "spans" | "events" = "all", limit = 2000): string {
    const capped = Math.min(10_000, Math.max(1, limit));
    const lines: string[] = [];
    if (kind === "all" || kind === "spans") {
      const spans = this.db.raw
        .query<RawSpanRow, [number]>("SELECT * FROM execution_spans ORDER BY started_at DESC LIMIT ?")
        .all(capped);
      for (const r of spans) {
        lines.push(JSON.stringify({ recordType: "execution_span", ...this.mapSpan(r) }));
      }
    }
    if (kind === "all" || kind === "events") {
      const events = this.db.raw
        .query<RawEventRow, [number]>("SELECT * FROM telemetry_events ORDER BY created_at DESC LIMIT ?")
        .all(capped);
      for (const r of events) {
        lines.push(JSON.stringify({ recordType: "telemetry_event", ...this.mapEvent(r) }));
      }
    }
    return lines.join("\n") + (lines.length ? "\n" : "");
  }
}
