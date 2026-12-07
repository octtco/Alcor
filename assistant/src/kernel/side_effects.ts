import type {
  ApprovalRequestRecord,
  PermissionMode,
  StoredDataClass,
  ToolExecutionRecord,
  ToolExecutionStatus,
} from "../types.ts";
import type { KernelDatabase } from "./db.ts";
import { resolveEffectiveDataClass, toStoredDataClass } from "./egress.ts";

/**
 * Thrown by tool handlers when an external side effect timed out or its real-world outcome
 * cannot be deterministically confirmed. Triggers `unknown` state + auto-verification (NEVER blind retry).
 */
export class IndeterminateSideEffectError extends Error {
  public readonly code = "INDETERMINATE_SIDE_EFFECT";
  constructor(
    message: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "IndeterminateSideEffectError";
  }
}

export interface SideEffectVerifyOutcome {
  outcome: "completed" | "failed" | "unknown";
  result?: unknown;
  detail: string;
}

interface RawToolExecRow {
  id: string;
  session_id: string;
  message_id: string | null;
  tool_name: string;
  args_json: string;
  args_hash: string;
  idempotency_key: string | null;
  permission_mode: PermissionMode;
  status: ToolExecutionStatus;
  side_effect: number;
  data_class: StoredDataClass;
  result_json: string | null;
  error_text: string | null;
  created_at: string;
  updated_at: string;
}

interface RawApprovalRow {
  id: string;
  kind: "tool_approval" | "unknown_side_effect" | "confirmation";
  session_id: string;
  tool_execution_id: string | null;
  title: string;
  summary: string;
  details_json: string;
  binding_hash: string;
  status: "pending" | "approved" | "rejected" | "resolved" | "expired";
  decision_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonObj(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonAny(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Manages the external side-effect state machine (`tool_executions`) and user Inbox (`approval_requests`).
 */
export class SideEffectLedger {
  constructor(private readonly db: KernelDatabase) {}

  public createExecution(params: {
    sessionId: string;
    messageId?: string | null;
    toolName: string;
    args: Record<string, unknown>;
    argsHash: string;
    idempotencyKey?: string | null;
    permissionMode: PermissionMode;
    status: ToolExecutionStatus;
    sideEffect: boolean;
    dataClass: StoredDataClass;
  }): ToolExecutionRecord {
    const message = params.messageId ? this.db.getMessage(params.messageId) : null;
    if (message && message.sessionId !== params.sessionId) throw new Error("Message not found for execution session.");
    const now = nowIso();
    const id = `tex_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.db.raw
      .query(
        `INSERT INTO tool_executions (
           id, session_id, message_id, tool_name, args_json, args_hash, idempotency_key,
           permission_mode, status, side_effect, data_class, result_json, error_text, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.messageId ?? null,
        params.toolName,
        JSON.stringify(params.args),
        params.argsHash,
        params.idempotencyKey ?? null,
        params.permissionMode,
        params.status,
        params.sideEffect ? 1 : 0,
        params.dataClass,
        now,
        now
      );

    return this.getExecution(id)!;
  }

  public transitionExecution(
    id: string,
    status: ToolExecutionStatus,
    patch: { result?: unknown; errorText?: string | null; dataClass?: StoredDataClass } = {}
  ): ToolExecutionRecord {
    const existing = this.getExecution(id);
    if (!existing) throw new Error(`Tool execution not found: ${id}`);

    const now = nowIso();
    const resultJson = patch.result !== undefined ? JSON.stringify(patch.result) : existing.result !== null ? JSON.stringify(existing.result) : null;
    const errorText = patch.errorText !== undefined ? patch.errorText : existing.errorText;
    const effectiveDataClass = patch.dataClass
      ? toStoredDataClass(resolveEffectiveDataClass([existing.dataClass, patch.dataClass]))
      : existing.dataClass;

    this.db.raw
      .query("UPDATE tool_executions SET status = ?, data_class = ?, result_json = ?, error_text = ?, updated_at = ? WHERE id = ?")
      .run(status, effectiveDataClass, resultJson, errorText, now, id);

    this.db.appendAuditEvent({
      eventType: "tool.state_transition",
      sessionId: existing.sessionId,
      actor: "kernel",
      dataClass: effectiveDataClass,
      payload: {
        executionId: id,
        toolName: existing.toolName,
        from: existing.status,
        to: status,
        sideEffect: existing.sideEffect,
      },
    });

    return this.getExecution(id)!;
  }

  public getExecution(id: string): ToolExecutionRecord | null {
    const row = this.db.raw
      .query<RawToolExecRow, [string]>("SELECT * FROM tool_executions WHERE id = ?")
      .get(id);
    return row ? this.mapExecution(row) : null;
  }

  public listExecutions(sessionId?: string, limit = 50): ToolExecutionRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    const rows = sessionId
      ? this.db.raw
          .query<RawToolExecRow, [string, number]>(
            "SELECT * FROM tool_executions WHERE session_id = ? ORDER BY created_at DESC LIMIT ?"
          )
          .all(sessionId, safeLimit)
      : this.db.raw
          .query<RawToolExecRow, [number]>("SELECT * FROM tool_executions ORDER BY created_at DESC LIMIT ?")
          .all(safeLimit);
    return rows.map((r) => this.mapExecution(r));
  }

  public listUnknownExecutions(botId?: string): ToolExecutionRecord[] {
    const rows = this.db.raw.query<RawToolExecRow, string[]>(
      `SELECT e.* FROM tool_executions e
       ${botId === undefined ? "" : "JOIN sessions s ON s.id = e.session_id"}
       WHERE e.status = 'unknown' ${botId === undefined ? "" : "AND s.bot_id = ?"} ORDER BY e.created_at DESC`
    ).all(...(botId === undefined ? [] : [botId]));
    return rows.map((r) => this.mapExecution(r));
  }

  // --- Inbox Approvals ---

  public createApproval(params: {
    kind: "tool_approval" | "unknown_side_effect" | "confirmation";
    sessionId: string;
    toolExecutionId?: string | null;
    title: string;
    summary: string;
    details: Record<string, unknown>;
    bindingHash: string;
  }): ApprovalRequestRecord {
    if (params.toolExecutionId && this.getExecution(params.toolExecutionId)?.sessionId !== params.sessionId)
      throw new Error("Execution not found for approval session.");
    const now = nowIso();
    const id = `apr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.db.raw
      .query(
        `INSERT INTO approval_requests (
           id, kind, session_id, tool_execution_id, title, summary, details_json,
           binding_hash, status, decision_note, created_at, resolved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`
      )
      .run(
        id,
        params.kind,
        params.sessionId,
        params.toolExecutionId ?? null,
        params.title,
        params.summary,
        JSON.stringify(params.details),
        params.bindingHash,
        now
      );

    this.db.appendAuditEvent({
      eventType: "inbox.approval_created",
      sessionId: params.sessionId,
      actor: "kernel",
      dataClass: "public",
      payload: { approvalId: id, kind: params.kind, title: params.title },
    });

    return this.getApproval(id)!;
  }

  public getApproval(id: string): ApprovalRequestRecord | null {
    const row = this.db.raw
      .query<RawApprovalRow, [string]>("SELECT * FROM approval_requests WHERE id = ?")
      .get(id);
    return row ? this.mapApproval(row) : null;
  }

  public listApprovals(status?: ApprovalRequestRecord["status"], botId?: string): ApprovalRequestRecord[] {
    const args: string[] = [];
    if (status) args.push(status);
    if (botId !== undefined) args.push(botId);
    const rows = this.db.raw.query<RawApprovalRow, string[]>(
      `SELECT a.* FROM approval_requests a
       ${botId === undefined ? "" : "JOIN sessions s ON s.id = a.session_id"}
       WHERE 1=1 ${status ? "AND a.status = ?" : ""} ${botId === undefined ? "" : "AND s.bot_id = ?"}
       ORDER BY a.created_at DESC ${status ? "" : "LIMIT 100"}`
    ).all(...args);
    return rows.map((r) => this.mapApproval(r));
  }

  public resolveApproval(
    id: string,
    status: "approved" | "rejected" | "resolved" | "expired",
    note?: string
  ): ApprovalRequestRecord {
    const existing = this.getApproval(id);
    if (!existing) throw new Error(`Approval request not found: ${id}`);
    if (existing.status !== "pending") {
      throw new Error(`Approval request ${id} is already ${existing.status}.`);
    }
    const now = nowIso();
    this.db.raw
      .query("UPDATE approval_requests SET status = ?, decision_note = ?, resolved_at = ? WHERE id = ?")
      .run(status, note ?? null, now, id);

    this.db.appendAuditEvent({
      eventType: "inbox.approval_resolved",
      sessionId: existing.sessionId,
      actor: "user",
      dataClass: "public",
      payload: { approvalId: id, status, note: note ?? null },
    });

    return this.getApproval(id)!;
  }

  private mapExecution(row: RawToolExecRow): ToolExecutionRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      messageId: row.message_id,
      toolName: row.tool_name,
      args: parseJsonObj(row.args_json),
      argsHash: row.args_hash,
      idempotencyKey: row.idempotency_key,
      permissionMode: row.permission_mode,
      status: row.status,
      sideEffect: row.side_effect === 1,
      dataClass: row.data_class,
      result: parseJsonAny(row.result_json),
      errorText: row.error_text,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapApproval(row: RawApprovalRow): ApprovalRequestRecord {
    return {
      id: row.id,
      kind: row.kind,
      sessionId: row.session_id,
      toolExecutionId: row.tool_execution_id,
      title: row.title,
      summary: row.summary,
      details: parseJsonObj(row.details_json),
      bindingHash: row.binding_hash,
      status: row.status,
      decisionNote: row.decision_note,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  }
}
