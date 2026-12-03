import type { RecoveryReport } from "../types.ts";
import type { KernelDatabase } from "./db.ts";

/**
 * Runs deterministic startup recovery:
 * 1. Marks any assistant messages stuck in `streaming` (from process crash/kill) as `interrupted`.
 * 2. Recovers dangling `reserved` budget rows from crashed turns as `stale_recovered` (Freeze Note #2).
 * 3. Reports whether `restore_paused` is active (Freeze Note #1).
 */
export function runStartupRecovery(db: KernelDatabase): RecoveryReport {
  const now = new Date().toISOString();
  let interruptedMessagesRecovered = 0;
  let staleBudgetReservationsRecovered = 0;

  const recover = db.raw.transaction(() => {
    const streamingRows = db.raw
      .query<{ id: string; session_id: string; metadata_json: string }, []>(
        "SELECT id, session_id, metadata_json FROM messages WHERE status = 'streaming'"
      )
      .all();

    for (const row of streamingRows) {
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
      } catch {
        metadata = {};
      }
      metadata.interruptedReason = "process_restart";
      metadata.recoveredAt = now;

      db.raw
        .query("UPDATE messages SET status = 'interrupted', metadata_json = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(metadata), now, row.id);

      db.appendAuditEvent({
        eventType: "recovery.streaming_interrupted",
        sessionId: row.session_id,
        actor: "kernel",
        dataClass: "public",
        payload: { messageId: row.id, reason: "process_restart" },
      });
      interruptedMessagesRecovered += 1;
    }

    const budgetRes = db.raw
      .query("UPDATE budget_ledger SET status = 'stale_recovered', settled_at = ? WHERE status = 'reserved'")
      .run(now);
    staleBudgetReservationsRecovered = budgetRes.changes;

    if (staleBudgetReservationsRecovered > 0) {
      db.appendAuditEvent({
        eventType: "recovery.stale_budget_recovered",
        actor: "kernel",
        dataClass: "public",
        payload: { count: staleBudgetReservationsRecovered },
      });
    }

    // Slice 02+: Any pending external tool execution at crash time enters `unknown` (never blind retry)
    const hasToolExec = db.raw
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tool_executions'"
      )
      .get();
    if (hasToolExec) {
      const pendingTools = db.raw
        .query("UPDATE tool_executions SET status = 'unknown', error_text = 'Process restarted while pending', updated_at = ? WHERE status = 'pending'")
        .run(now).changes;
      if (pendingTools > 0) {
        db.appendAuditEvent({
          eventType: "recovery.pending_tools_marked_unknown",
          actor: "kernel",
          dataClass: "public",
          payload: { count: pendingTools },
        });
      }
    }
  });

  recover();

  const restorePaused = db.getState("restore_paused") === "true";
  const restorePausedReason = db.getState("restore_paused_reason") || null;

  return {
    interruptedMessagesRecovered,
    staleBudgetReservationsRecovered,
    restorePaused,
    restorePausedReason,
  };
}
