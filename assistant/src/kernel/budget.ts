import type { BudgetLedgerRecord, BudgetPool, BudgetPoolSummary, BudgetSummary, ModelRoleSlot, ModelUsage } from "../types.ts";
import type { KernelDatabase } from "./db.ts";

export interface BudgetLimits {
  dailyLimitUsd: number;
  turnLimitUsd: number;
  researchDailyLimitUsd?: number;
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

  public setResearchDailyLimit(limit: number): void {
    if (!Number.isFinite(limit) || limit < 0 || limit > 1000) throw new Error("Invalid research budget.");
    this.limits.researchDailyLimitUsd = limit;
  }

  public getSummary(dayUtc = currentUtcDayPrefix()): BudgetSummary {
    const dayStart = `${dayUtc}T00:00:00.000Z`;
    const nextDayStart = new Date(Date.parse(dayStart) + 86_400_000).toISOString();
    const rows = this.db.raw
      .query<
        {
          pool: BudgetPool;
          settled_usd: number | null;
          reserved_usd: number | null;
          input_tokens: number | null;
          cached_tokens: number | null;
          output_tokens: number | null;
        },
        [string, string]
      >(
        `SELECT pool,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE 0 END), 0) AS settled_usd,
           COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE 0 END), 0) AS reserved_usd,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN cached_tokens ELSE 0 END), 0) AS cached_tokens,
           COALESCE(SUM(CASE WHEN status = 'settled' THEN output_tokens ELSE 0 END), 0) AS output_tokens
         FROM budget_ledger
         WHERE created_at >= ? AND created_at < ? GROUP BY pool`
      )
      .all(dayStart, nextDayStart);

    const forPool = (pool: BudgetPool) => rows.find((row) => row.pool === pool);
    const foreground = forPool("foreground");
    const research = forPool("background_research");
    const sum = (key: "settled_usd" | "reserved_usd" | "input_tokens" | "cached_tokens" | "output_tokens") =>
      Number(foreground?.[key] ?? 0) + Number(research?.[key] ?? 0);
    const amount = (value: number) => Number(value.toFixed(6));
    const researchLimitRaw = this.db.getState("research_daily_budget_usd");
    const researchParsed = researchLimitRaw === null ? NaN : Number(researchLimitRaw);
    const researchLimit = Number.isFinite(researchParsed) && researchParsed >= 0
      ? researchParsed : this.limits.researchDailyLimitUsd ?? 0.20;
    const cacheRate = (cached: number, input: number) => input > 0 ? cached / input : 0;

    const settledUsd = amount(sum("settled_usd"));
    const reservedUsd = amount(sum("reserved_usd"));
    const remainingUsd = Number(Math.max(0, this.limits.dailyLimitUsd - settledUsd - reservedUsd).toFixed(6));
    const researchPool: BudgetPoolSummary = {
      dailyLimitUsd: researchLimit,
      settledUsd: amount(research?.settled_usd ?? 0),
      reservedUsd: amount(research?.reserved_usd ?? 0),
      remainingUsd: amount(Math.max(0, researchLimit - (research?.settled_usd ?? 0) - (research?.reserved_usd ?? 0))),
      totalInputTokens: research?.input_tokens ?? 0,
      totalCachedTokens: research?.cached_tokens ?? 0,
      totalOutputTokens: research?.output_tokens ?? 0,
      promptCacheHitRate: cacheRate(research?.cached_tokens ?? 0, research?.input_tokens ?? 0),
    };

    return {
      dayUtc,
      dailyLimitUsd: this.limits.dailyLimitUsd,
      turnLimitUsd: this.limits.turnLimitUsd,
      settledUsd,
      reservedUsd,
      remainingUsd,
      totalInputTokens: sum("input_tokens"),
      totalCachedTokens: sum("cached_tokens"),
      totalOutputTokens: sum("output_tokens"),
      promptCacheHitRate: cacheRate(sum("cached_tokens"), sum("input_tokens")),
      researchPool,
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
    pool?: BudgetPool;
    roleSlot?: ModelRoleSlot;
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
      const pool = params.pool ?? "foreground";
      if (pool === "background_research" &&
          summary.researchPool.settledUsd + summary.researchPool.reservedUsd + reserveUsd > summary.researchPool.dailyLimitUsd + 1e-9) {
        throw new BudgetExceededError("Background research daily budget exceeded.", summary);
      }

      const now = new Date().toISOString();
      const record: BudgetLedgerRecord = {
        id: `bud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: params.sessionId,
        provider: params.provider,
        model: params.model,
        status: "reserved",
        pool,
        roleSlot: params.roleSlot ?? "companion",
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
          `INSERT INTO budget_ledger (id, session_id, provider, model, status, pool, role_slot, reserved_usd, actual_usd, input_tokens, cached_tokens, output_tokens, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, NULL)`
        )
        .run(
          record.id,
          record.sessionId,
          record.provider,
          record.model,
          record.status,
          record.pool,
          record.roleSlot,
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
