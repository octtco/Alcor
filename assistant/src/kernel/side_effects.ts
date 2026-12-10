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
 * cannot be deterministically confirmed. Triggers `unknown` state + auto-verification (never blind retry).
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

interface RawApprovalExecRow {
  id: string;
  record_kind: "execution" | "approval";
  session_id: string;
  message_id: string | null;
  linked_execution_id: string | null;
  tool_name: string | null;
  kind: "tool_approval" | "unknown_side_effect" | "confirmation" | null;
  title: string | null;
  summary: string | null;
  args_json: string;
  args_hash: string | null;
  idempotency_key: string | null;
  permission_mode: PermissionMode | null;
  status: string;
  side_effect: number;
  data_class: StoredDataClass;
  result_json: string | null;
  details_json: string;
  binding_hash: string | null;
  decision_note: string | null;
  error_text: string | null;
  created_at: string;
  updated_at: string;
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
 * Manages tool executions and user Inbox approvals inside the unified `approvals_executions` table.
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
        `INSERT INTO approvals_executions (
           id, record_kind, session_id, message_id, tool_name, args_json, args_hash, idempotency_key,
           permission_mode, status, side_effect, data_class, created_at, updated_at
         ) VALUES (?, 'execution', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        now,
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
    const resultJson =
      patch.result !== undefined
        ? JSON.stringify(patch.result)
        : existing.result !== null
          ? JSON.stringify(existing.result)
          : null;
    const errorText = patch.errorText !== undefined ? patch.errorText : existing.errorText;
    const effectiveDataClass = patch.dataClass
      ? toStoredDataClass(resolveEffectiveDataClass([existing.dataClass, patch.dataClass]))
      : existing.dataClass;

    this.db.raw
      .query(
        "UPDATE approvals_executions SET status = ?, data_class = ?, result_json = ?, error_text = ?, updated_at = ? WHERE id = ? AND record_kind = 'execution'"
      )
      .run(status, effectiveDataClass, resultJson, errorText, now, id);

    this.db.appendAuditEvent({
      eventType: "tool.state_transition",
      sessionId: existing.sessionId,
      actor: "kernel",
      dataClass: effectiveDataClass,
      payload: { executionId: id, toolName: existing.toolName, from: existing.status, to: status, sideEffect: existing.sideEffect },
    });

    return this.getExecution(id)!;
  }

  public getExecution(id: string): ToolExecutionRecord | null {
    const row = this.db.raw
      .query<RawApprovalExecRow, [string]>("SELECT * FROM approvals_executions WHERE id = ? AND record_kind = 'execution'")
      .get(id);
    return row ? this.mapExecution(row) : null;
  }

  public listExecutions(sessionId?: string, limit = 50): ToolExecutionRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    const rows = sessionId
      ? this.db.raw
          .query<RawApprovalExecRow, [string, number]>(
            "SELECT * FROM approvals_executions WHERE record_kind = 'execution' AND session_id = ? ORDER BY created_at DESC LIMIT ?"
          )
          .all(sessionId, safeLimit)
      : this.db.raw
          .query<RawApprovalExecRow, [number]>(
            "SELECT * FROM approvals_executions WHERE record_kind = 'execution' ORDER BY created_at DESC LIMIT ?"
          )
          .all(safeLimit);
    return rows.map((r) => this.mapExecution(r));
  }

  public listUnknownExecutions(): ToolExecutionRecord[] {
    return this.db.raw
      .query<RawApprovalExecRow, []>(
        "SELECT * FROM approvals_executions WHERE record_kind = 'execution' AND status = 'unknown' ORDER BY created_at DESC"
      )
      .all()
      .map((r) => this.mapExecution(r));
  }

  public createApproval(params: {
    kind: "tool_approval" | "unknown_side_effect" | "confirmation";
    sessionId: string;
    toolExecutionId?: string | null;
    title: string;
    summary: string;
    details: Record<string, unknown>;
    bindingHash: string;
  }): ApprovalRequestRecord {
    if (params.toolExecutionId && this.getExecution(params.toolExecutionId)?.sessionId !== params.sessionId) {
      throw new Error("Execution not found for approval session.");
    }
    const now = nowIso();
    const id = `apr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.db.raw
      .query(
        `INSERT INTO approvals_executions (
           id, record_kind, session_id, linked_execution_id, kind, title, summary, details_json,
           binding_hash, status, created_at, updated_at
         ) VALUES (?, 'approval', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.toolExecutionId ?? null,
        params.kind,
        params.title,
        params.summary,
        JSON.stringify(params.details),
        params.bindingHash,
        now,
        now,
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

  public updateApprovalDetails(id: string, details: Record<string, unknown>): void {
    this.db.raw
      .query("UPDATE approvals_executions SET details_json = ?, updated_at = ? WHERE id = ? AND record_kind = 'approval'")
      .run(JSON.stringify(details), nowIso(), id);
  }

  public getApproval(id: string): ApprovalRequestRecord | null {
    const row = this.db.raw
      .query<RawApprovalExecRow, [string]>("SELECT * FROM approvals_executions WHERE id = ? AND record_kind = 'approval'")
      .get(id);
    return row ? this.mapApproval(row) : null;
  }

  public listApprovals(status?: ApprovalRequestRecord["status"]): ApprovalRequestRecord[] {
    const rows = status
      ? this.db.raw
          .query<RawApprovalExecRow, [string]>(
            "SELECT * FROM approvals_executions WHERE record_kind = 'approval' AND status = ? ORDER BY created_at DESC"
          )
          .all(status)
      : this.db.raw
          .query<RawApprovalExecRow, []>(
            "SELECT * FROM approvals_executions WHERE record_kind = 'approval' ORDER BY created_at DESC LIMIT 100"
          )
          .all();
    return rows.map((r) => this.mapApproval(r));
  }

  public resolveApproval(
    id: string,
    status: "approved" | "rejected" | "resolved" | "expired",
    note?: string
  ): ApprovalRequestRecord {
    const existing = this.getApproval(id);
    if (!existing) throw new Error(`Approval request not found: ${id}`);
    if (existing.status !== "pending") throw new Error(`Approval request ${id} is already ${existing.status}.`);
    const now = nowIso();
    this.db.raw
      .query(
        "UPDATE approvals_executions SET status = ?, decision_note = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND record_kind = 'approval'"
      )
      .run(status, note ?? null, now, now, id);

    this.db.appendAuditEvent({
      eventType: "inbox.approval_resolved",
      sessionId: existing.sessionId,
      actor: "user",
      dataClass: "public",
      payload: { approvalId: id, status, note: note ?? null },
    });

    return this.getApproval(id)!;
  }

  private mapExecution(row: RawApprovalExecRow): ToolExecutionRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      messageId: row.message_id,
      toolName: row.tool_name ?? "",
      args: parseJsonObj(row.args_json),
      argsHash: row.args_hash ?? "",
      idempotencyKey: row.idempotency_key,
      permissionMode: (row.permission_mode ?? "auto_allow") as PermissionMode,
      status: row.status as ToolExecutionStatus,
      sideEffect: row.side_effect === 1,
      dataClass: row.data_class,
      result: parseJsonAny(row.result_json),
      errorText: row.error_text,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapApproval(row: RawApprovalExecRow): ApprovalRequestRecord {
    return {
      id: row.id,
      kind: (row.kind ?? "tool_approval") as ApprovalRequestRecord["kind"],
      sessionId: row.session_id,
      toolExecutionId: row.linked_execution_id,
      title: row.title ?? "",
      summary: row.summary ?? "",
      details: parseJsonObj(row.details_json),
      bindingHash: row.binding_hash ?? "",
      status: row.status as ApprovalRequestRecord["status"],
      decisionNote: row.decision_note,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  }
}
