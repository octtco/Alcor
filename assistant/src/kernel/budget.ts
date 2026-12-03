import type { BudgetLedgerRecord, BudgetSummary, ModelUsage } from "../types.ts";
import type { KernelDatabase } from "./db.ts";

export interface BudgetLimits {
  dailyLimitUsd: number;
  turnLimitUsd: number;
}

export class BudgetExceededError extends Error {
  public readonly code = "BUDGET_EXCEEDED";
  constructor(
    message: string,
    public readonly summary: BudgetSummary
  ) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

function currentUtcDayPrefix(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Atomic SQLite budget reservation & settlement ledger.
 * Prevents concurrent sessions from racing past the daily cap by reserving
 * estimated spend inside a `BEGIN IMMEDIATE` SQLite transaction before provider dispatch.
 */
export class BudgetLedger {
  constructor(
    private readonly db: KernelDatabase,
    private readonly limits: BudgetLimits
  ) {}

  public getSummary(dayUtc = currentUtcDayPrefix()): BudgetSummary {
    const dayStart = `${dayUtc}T00:00:00.000Z`;
    const row = this.db.raw
      .query<
        {
          settled_usd: number | null;
          reserved_usd: number | null;
          input_tokens: number | null;
          cached_tokens: number | null;
          output_tokens: number | null;
        },
        [string]
      >(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE 0 END), 0) AS settled_usd,
           COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE 0 END), 0) AS reserved_usd,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN cached_tokens ELSE 0 END), 0) AS cached_tokens,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN output_tokens ELSE 0 END), 0) AS output_tokens
         FROM budget_ledger
         WHERE created_at >= ?`
      )
      .get(dayStart);

    const settledUsd = Number((row?.settled_usd ?? 0).toFixed(6));
    const reservedUsd = Number((row?.reserved_usd ?? 0).toFixed(6));
    const remainingUsd = Number(Math.max(0, this.limits.dailyLimitUsd - settledUsd - reservedUsd).toFixed(6));

    return {
      dayUtc,
      dailyLimitUsd: this.limits.dailyLimitUsd,
      turnLimitUsd: this.limits.turnLimitUsd,
      settledUsd,
      reservedUsd,
      remainingUsd,
      totalInputTokens: row?.input_tokens ?? 0,
      totalCachedTokens: row?.cached_tokens ?? 0,
      totalOutputTokens: row?.output_tokens ?? 0,
    };
  }

  /**
   * Atomically checks turn + daily cap and creates a `reserved` ledger entry.
   * Uses `db.raw.transaction(...).immediate()` so concurrent sessions serialize cleanly at SQLite level.
   */
  public reserve(params: {
    sessionId: string | null;
    provider: string;
    model: string;
    reserveUsd: number;
  }): BudgetLedgerRecord {
    const reserveUsd = Number(Math.max(0, params.reserveUsd).toFixed(6));

    const reserveTx = this.db.raw.transaction(() => {
      const summary = this.getSummary();
      if (reserveUsd > this.limits.turnLimitUsd) {
        throw new BudgetExceededError(
          `Single turn reservation ($${reserveUsd.toFixed(4)}) exceeds turn limit ($${this.limits.turnLimitUsd.toFixed(4)}).`,
          summary
        );
      }

      const projectedTotal = summary.settledUsd + summary.reservedUsd + reserveUsd;
      if (projectedTotal > this.limits.dailyLimitUsd + 1e-9) {
        throw new BudgetExceededError(
          `Daily budget exceeded: projected $${projectedTotal.toFixed(4)} > limit $${this.limits.dailyLimitUsd.toFixed(4)} (remaining $${summary.remainingUsd.toFixed(4)}).`,
          summary
        );
      }

      const now = new Date().toISOString();
      const record: BudgetLedgerRecord = {
        id: `bud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: params.sessionId,
        provider: params.provider,
        model: params.model,
        status: "reserved",
        reservedUsd: reserveUsd,
        actualUsd: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        createdAt: now,
        settledAt: null,
      };

      this.db.raw
        .query(
          `INSERT INTO budget_ledger (id, session_id, provider, model, status, reserved_usd, actual_usd, input_tokens, cached_tokens, output_tokens, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, NULL)`
        )
        .run(
          record.id,
          record.sessionId,
          record.provider,
          record.model,
          record.status,
          record.reservedUsd,
          record.createdAt
        );

      return record;
    });

    return reserveTx.immediate();
  }

  public settle(reservationId: string, usage: ModelUsage): void {
    const now = new Date().toISOString();
    this.db.raw
      .query(
        `UPDATE budget_ledger
         SET status = 'settled',
             actual_usd = ?,
             input_tokens = ?,
             cached_tokens = ?,
             output_tokens = ?,
             settled_at = ?
         WHERE id = ? AND status = 'reserved'`
      )
      .run(
        Number(Math.max(0, usage.estimatedCostUsd).toFixed(6)),
        Math.max(0, Math.floor(usage.inputTokens)),
        Math.max(0, Math.floor(usage.cachedTokens)),
        Math.max(0, Math.floor(usage.outputTokens)),
        now,
        reservationId
      );
  }

  public release(reservationId: string): void {
    const now = new Date().toISOString();
    this.db.raw
      .query(
        `UPDATE budget_ledger
         SET status = 'released',
             actual_usd = 0,
             settled_at = ?
         WHERE id = ? AND status = 'reserved'`
      )
      .run(now, reservationId);
  }
}
