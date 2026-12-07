import type { KernelDatabase } from "../kernel/db.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";

export type WakeEventKind = "state_delta" | "followup_timer" | "warm_piggyback" | "quiet_day_wake";
export interface WakeEvent { id: string; kind: WakeEventKind; status: "pending" | "leased" | "done" | "cancelled" | "failed";
  dueAt: string; leasedAt: string | null; targetSessionId: string | null; spaceId: string | null;
  dedupeKey: string | null; reason: string; payload: Record<string, unknown>; createdAt: string; updatedAt: string }
interface RawWake { id: string; kind: WakeEventKind; status: WakeEvent["status"]; due_at: string; leased_at: string | null;
  target_session_id: string | null; space_id: string | null; dedupe_key: string | null; reason: string;
  payload_json: string; created_at: string; updated_at: string }
export class WakeQueue {
  constructor(private readonly db: KernelDatabase) {}
  private map(r: RawWake): WakeEvent { return { id: r.id, kind: r.kind, status: r.status, dueAt: r.due_at,
    leasedAt: r.leased_at, targetSessionId: r.target_session_id, spaceId: r.space_id, dedupeKey: r.dedupe_key,
    reason: r.reason, payload: JSON.parse(r.payload_json), createdAt: r.created_at, updatedAt: r.updated_at }; }
  list(limit = 100, botId = DEFAULT_BOT_ID, statuses?: WakeEvent["status"][]): WakeEvent[] {
    const statusClause = statuses?.length ? `AND status IN (${statuses.map(() => "?").join(",")})` : "";
    return this.db.raw.query<RawWake, Array<string | number>>(
      `SELECT * FROM wake_events WHERE bot_id=? ${statusClause} ORDER BY created_at DESC,rowid DESC LIMIT ?`
    ).all(botId, ...(statuses ?? []), Math.min(500, Math.max(1, limit))).map((r) => this.map(r));
  }
  enqueueWakeEvent(input: { kind: WakeEventKind; botId?: string; dueAt: string; targetSessionId?: string | null;
    spaceId?: string | null; dedupeKey?: string | null; reason: string; payload?: Record<string, unknown> }, now = new Date()): WakeEvent {
    const session = input.targetSessionId ? this.db.getSession(input.targetSessionId) : null;
    const space = input.spaceId ? this.db.raw.query<{ bot_id: string }, [string]>("SELECT bot_id FROM spaces WHERE id=?").get(input.spaceId) : null;
    const botId = input.botId ?? session?.botId ?? space?.bot_id ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    if ((input.targetSessionId && session?.botId !== botId) || (input.spaceId && space?.bot_id !== botId))
      throw new Error("Wake target not found for bot.");
    const dueMs = Date.parse(input.dueAt);
    if (!["state_delta", "followup_timer", "warm_piggyback", "quiet_day_wake"].includes(input.kind) ||
      !Number.isFinite(dueMs) || !input.reason?.trim()) throw new Error("Invalid wake event.");
    if (input.kind === "followup_timer" && dueMs - now.getTime() < 60_000)
      throw new Error("Wakeup must be at least 60 seconds in the future.");
    return this.db.raw.transaction(() => {
      if (input.dedupeKey) {
        const existing = this.db.raw.query<RawWake, [string, string]>(
          "SELECT * FROM wake_events WHERE bot_id=? AND dedupe_key=? AND status IN ('pending','leased')").get(botId, input.dedupeKey);
        if (existing) return this.map(existing);
      }
      if (input.kind === "followup_timer") {
        const count = this.db.raw.query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM wake_events WHERE bot_id=? AND kind='followup_timer' AND status IN ('pending','leased')").get(botId)!.n;
        if (count >= 20) throw new Error("Active wakeup limit reached (20).");
      }
      const id = `wake_${crypto.randomUUID()}`, stamp = now.toISOString();
      this.db.raw.query(`INSERT INTO wake_events (id,bot_id,kind,due_at,target_session_id,space_id,dedupe_key,reason,payload_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, botId, input.kind, new Date(dueMs).toISOString(), input.targetSessionId ?? null,
        input.spaceId ?? null, input.dedupeKey ?? null, input.reason, JSON.stringify(input.payload ?? {}), stamp, stamp);
      return this.map(this.db.raw.query<RawWake, [string]>("SELECT * FROM wake_events WHERE id=?").get(id)!);
    }).immediate();
  }
  leaseDueEvents(now = new Date(), kinds?: WakeEventKind[], botId = DEFAULT_BOT_ID): WakeEvent[][] {
    return this.db.raw.transaction(() => {
      this.db.raw.query("UPDATE wake_events SET status='pending',leased_at=NULL,updated_at=? WHERE bot_id=? AND status='leased' AND leased_at<=?")
        .run(now.toISOString(), botId, new Date(now.getTime() - 10 * 60_000).toISOString());
      const rows = this.db.raw.query<RawWake, string[]>(
        `SELECT * FROM wake_events WHERE bot_id=? AND status='pending' AND due_at<=? ${kinds?.length
          ? `AND kind IN (${kinds.map(() => "?").join(",")})` : ""} ORDER BY due_at,rowid`)
        .all(botId, now.toISOString(), ...(kinds ?? []));
      for (const row of rows) this.db.raw.query("UPDATE wake_events SET status='leased',leased_at=?,updated_at=? WHERE id=?")
        .run(now.toISOString(), now.toISOString(), row.id);
      const grouped: WakeEvent[][] = [], deltas: WakeEvent[] = [];
      for (const row of rows) {
        const event = this.map({ ...row, status: "leased", leased_at: now.toISOString() });
        if (row.kind === "state_delta") deltas.push(event);
        else grouped.push([event]);
      }
      if (deltas.length) grouped.unshift(deltas);
      return grouped;
    }).immediate();
  }
  complete(ids: string[], status: "done" | "failed" = "done"): void {
    for (const id of ids) this.db.raw.query("UPDATE wake_events SET status=?,updated_at=? WHERE id=? AND status='leased'")
      .run(status, new Date().toISOString(), id);
  }
  cancel(id: string, botId = DEFAULT_BOT_ID): boolean { return this.db.raw.query("UPDATE wake_events SET status='cancelled',updated_at=? WHERE id=? AND bot_id=? AND status='pending'")
    .run(new Date().toISOString(), id, botId).changes > 0; }
  reschedule(id: string, dueAt: string, botId = DEFAULT_BOT_ID): WakeEvent {
    const dueMs = Date.parse(dueAt);
    if (!Number.isFinite(dueMs) || dueMs - Date.now() < 60_000) throw new Error("Wakeup must be at least 60 seconds in the future.");
    const changed = this.db.raw.query("UPDATE wake_events SET due_at=?,updated_at=? WHERE id=? AND bot_id=? AND kind='followup_timer' AND status='pending'")
      .run(new Date(dueMs).toISOString(), new Date().toISOString(), id, botId).changes;
    if (!changed) throw new Error("Pending wakeup not found.");
    return this.map(this.db.raw.query<RawWake, [string]>("SELECT * FROM wake_events WHERE id=?").get(id)!);
  }
  createTools(): ToolHandler[] {
    return [
      {
        descriptor: {
          name: "wakeup_manage",
          description: "管理持久化自主闹钟：设置（schedule，至少1分钟后）、取消（cancel）、改期（reschedule）或查看列表（list）。",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["schedule", "cancel", "reschedule", "list"] },
              id: { type: "string" },
              dueAt: { type: "string" },
              reason: { type: "string" },
              dedupeKey: { type: "string" },
              spaceId: { type: "string" },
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
          const botId = this.db.getSession(ctx.sessionId)?.botId ?? DEFAULT_BOT_ID;
          const action = String(args.action);
          if (action === "list") {
            return { output: { wakes: this.list(50, botId, ["pending", "leased"]) } };
          }
          if (action === "schedule") {
            if (typeof args.dueAt !== "string" || typeof args.reason !== "string") {
              throw new Error("`dueAt` and `reason` are required for action=schedule.");
            }
            return {
              output: this.enqueueWakeEvent({
                kind: "followup_timer",
                dueAt: args.dueAt,
                reason: args.reason,
                targetSessionId: ctx.sessionId,
                dedupeKey: args.dedupeKey ? String(args.dedupeKey) : null,
                spaceId: args.spaceId ? String(args.spaceId) : null,
              }),
            };
          }
          if (action === "cancel") {
            if (typeof args.id !== "string") throw new Error("`id` is required for action=cancel.");
            return { output: { cancelled: this.cancel(args.id, botId) } };
          }
          if (action === "reschedule") {
            if (typeof args.id !== "string" || typeof args.dueAt !== "string") {
              throw new Error("`id` and `dueAt` are required for action=reschedule.");
            }
            return { output: this.reschedule(args.id, args.dueAt, botId) };
          }
          throw new Error(`Unsupported wakeup action: ${action}`);
        },
      },
    ];
  }
}
