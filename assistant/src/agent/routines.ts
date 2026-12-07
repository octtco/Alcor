import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import { DEFAULT_BOT_ID, type StructuredFactCard } from "../types.ts";
import type { IdentityStore } from "./identity.ts";
import type { MemoryStore } from "./memory.ts";
import type { MomentsManager } from "./moments.ts";
import type { PersonaStore } from "./persona.ts";
import { COMPANION_PROTOCOL_PREFIX, type AssistantRuntime } from "./runtime.ts";
import type { PimBackend } from "./tools/macos_pim.ts";
import type { WakeQueue } from "./wake_scheduler.ts";

export interface RoutineDeps {
  gateway?: KernelGateway;
  identity?: IdentityStore;
  personaStore?: PersonaStore;
  wakeQueue?: WakeQueue;
  moments?: MomentsManager;
  onSpawnWork?: (input: { botId: string; parentSessionId: string; title: string; goal: string }) => { workSession: { id: string } };
}

export type RoutineCategory = "daily_brief" | "user_task" | "reminder_check" | "consolidation" | "exploration";
export type RoutineScheduleKind = "daily_time" | "interval_minutes";

export interface RoutineRecord {
  id: string;
  name: string;
  category: RoutineCategory;
  scheduleKind: RoutineScheduleKind;
  scheduleValue: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface RoutineRunRecord {
  id: string;
  routineId: string;
  status:
    | "completed"
    | "skipped_quiet_hours"
    | "skipped_paused"
    | "skipped_sleep_policy"
    | "skipped_cap"
    | "skipped_nested"
    | "failed";
  summary: string | null;
  createdAt: string;
}

export interface RoutinePolicyConfig {
  quietHoursStartHour: number; // e.g. 23
  quietHoursEndHour: number; // e.g. 7
  dailyNotificationCap: number; // e.g. 3
  briefCatchupWindowHours: number; // e.g. 4
}

interface RawRoutineRow {
  id: string;
  name: string;
  category: RoutineCategory;
  schedule_kind: RoutineScheduleKind;
  schedule_value: string;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface RawRunRow {
  id: string;
  routine_id: string;
  status: RoutineRunRecord["status"];
  summary: string | null;
  created_at: string;
}

const SLEEP_GAP_THRESHOLD_MS = 5 * 60 * 1000;

export function isWithinQuietHours(date: Date, startHour: number, endHour: number): boolean {
  const hour = date.getHours();
  if (startHour === endHour) return false;
  if (startHour > endHour) {
    // Wraps midnight (e.g. 23 -> 7)
    return hour >= startHour || hour < endHour;
  }
  return hour >= startHour && hour < endHour;
}

export function computeNextRunIso(
  scheduleKind: RoutineScheduleKind,
  scheduleValue: string,
  fromDate: Date
): string {
  if (scheduleKind === "interval_minutes") {
    const mins = Math.max(5, Number(scheduleValue) || 60);
    return new Date(fromDate.getTime() + mins * 60_000).toISOString();
  }

  // daily_time: "HH:MM" in local wall clock
  const [hhStr, mmStr] = scheduleValue.split(":");
  const hh = Math.min(23, Math.max(0, Number(hhStr) || 9));
  const mm = Math.min(59, Math.max(0, Number(mmStr) || 0));
  const candidate = new Date(fromDate);
  candidate.setHours(hh, mm, 0, 0);
  if (candidate.getTime() <= fromDate.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.toISOString();
}

/**
 * Deterministic Routine Scheduler (v5.4 Section 9.3, Slice 05 & Freeze Note #6):
 * - Quiet hours, daily proactive notification cap, anti-nesting guard.
 * - 5-class Mac sleep/wake recovery preventing wake notification storms.
 * - Daily Brief posts structured facts + concise Persona summary to main Chat without polluting Inbox.
 * - Respects Global Background Pause Switch (`pause_all_background`) & `restore_paused`.
 */
export class RoutineScheduler {
  private readonly policy: RoutinePolicyConfig;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTickMs = Date.now();
  private inRoutineExecution = false;

  constructor(
    private readonly db: KernelDatabase,
    private readonly memoryStore: MemoryStore,
    private readonly pimBackend: PimBackend,
    private readonly runtime: AssistantRuntime,
    policyOverrides: Partial<RoutinePolicyConfig> = {},
    private readonly deps: RoutineDeps = {}
  ) {
    this.policy = {
      quietHoursStartHour: policyOverrides.quietHoursStartHour ?? 23,
      quietHoursEndHour: policyOverrides.quietHoursEndHour ?? 7,
      dailyNotificationCap: policyOverrides.dailyNotificationCap ?? 3,
      briefCatchupWindowHours: policyOverrides.briefCatchupWindowHours ?? 4,
    };
    const savedHeartbeat = Date.parse(this.db.getState("last_heartbeat_at") ?? "");
    if (Number.isFinite(savedHeartbeat)) {
      this.lastTickMs = savedHeartbeat;
    }
    this.ensureDefaultRoutines();
  }

  private ensureDefaultRoutines(): void {
    const now = new Date();
    const existing = this.listRoutines();
    if (existing.length > 0) return;

    this.createRoutine({
      name: "每日简报",
      category: "daily_brief",
      scheduleKind: "daily_time",
      scheduleValue: "09:00",
      enabled: true,
      now,
    });
    this.createRoutine({
      name: "低频记忆与经验整理",
      category: "consolidation",
      scheduleKind: "interval_minutes",
      scheduleValue: "360",
      enabled: true,
      now,
    });
  }

  public isGlobalBackgroundPaused(): boolean {
    return this.db.getState("pause_all_background") === "true";
  }

  public setGlobalBackgroundPaused(paused: boolean): boolean {
    this.db.setState("pause_all_background", paused ? "true" : "false");
    this.db.appendAuditEvent({
      eventType: paused ? "system.background_paused" : "system.background_resumed",
      actor: "user",
      dataClass: "public",
      payload: { pauseAllBackground: paused },
    });
    this.runtime.emit({
      type: "system.status",
      status: { pauseAllBackground: paused },
    });
    return paused;
  }

  public createRoutine(input: {
    name: string;
    category: RoutineCategory;
    scheduleKind: RoutineScheduleKind;
    scheduleValue: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    now?: Date;
  }): RoutineRecord {
    const nowDate = input.now ?? new Date();
    const nowIso = nowDate.toISOString();
    const id = `rtn_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const nextRunAt = computeNextRunIso(input.scheduleKind, input.scheduleValue, nowDate);

    this.db.raw
      .query(
        `INSERT INTO routines (id, name, category, schedule_kind, schedule_value, enabled, last_run_at, next_run_at, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.category,
        input.scheduleKind,
        input.scheduleValue,
        input.enabled === false ? 0 : 1,
        nextRunAt,
        JSON.stringify(input.config ?? {}),
        nowIso,
        nowIso
      );
    return this.getRoutine(id)!;
  }

  public getRoutine(id: string): RoutineRecord | null {
    const row = this.db.raw.query<RawRoutineRow, [string]>("SELECT * FROM routines WHERE id = ?").get(id);
    return row ? this.mapRoutine(row) : null;
  }

  public listRoutines(): RoutineRecord[] {
    const rows = this.db.raw.query<RawRoutineRow, []>("SELECT * FROM routines ORDER BY created_at ASC").all();
    return rows.map((r) => this.mapRoutine(r));
  }

  public toggleRoutine(id: string, enabled: boolean): RoutineRecord {
    this.db.raw
      .query("UPDATE routines SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, new Date().toISOString(), id);
    const updated = this.getRoutine(id);
    if (!updated) throw new Error(`Routine not found: ${id}`);
    return updated;
  }

  public listRuns(limit = 30): RoutineRunRecord[] {
    const rows = this.db.raw
      .query<RawRunRow, [number]>("SELECT * FROM routine_runs ORDER BY created_at DESC LIMIT ?")
      .all(Math.min(100, Math.max(1, limit)));
    return rows.map((r) => ({
      id: r.id,
      routineId: r.routine_id,
      status: r.status,
      summary: r.summary,
      createdAt: r.created_at,
    }));
  }

  public start(pollIntervalMs = 60_000): void {
    if (this.timer) return;
    this.lastTickMs = Date.now();
    this.db.setState("last_heartbeat_at", new Date().toISOString());
    this.timer = setInterval(() => {
      this.tick(new Date()).catch(() => undefined);
    }, pollIntervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Executes one deterministic scheduler tick at `now`, detecting Mac sleep/wake gaps
   * and applying 5-class sleep recovery without generating notification storms.
   */
  public async tick(now: Date = new Date()): Promise<{
    wakeDetected: boolean;
    runs: RoutineRunRecord[];
  }> {
    const nowMs = now.getTime();
    const wakeDetected = nowMs - this.lastTickMs > SLEEP_GAP_THRESHOLD_MS;
    this.lastTickMs = nowMs;
    this.db.setState("last_heartbeat_at", now.toISOString());

    const runs: RoutineRunRecord[] = [];
    if (!this.isGlobalBackgroundPaused() && this.db.getState("restore_paused") !== "true") {
      this.scanDueOpenLoops(now);
    }
    const routines = this.listRoutines().filter((r) => r.enabled);

    for (const routine of routines) {
      if (!routine.nextRunAt) continue;
      const dueMs = Date.parse(routine.nextRunAt);
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

      const run = await this.executeRoutine(routine, { now, wakeDetected, overdueMs: nowMs - dueMs });
      runs.push(run);
    }

    return { wakeDetected, runs };
  }

  /**
   * Scans open_loops whose dueAt has elapsed and enqueues deduplicated wake_events so Companion follows up.
   */
  public scanDueOpenLoops(now: Date = new Date()): number {
    if (!this.deps.wakeQueue) return 0;
    const nowIso = now.toISOString();
    const dueRows = this.db.raw
      .query<{ id: string; bot_id: string; title: string; due_at: string; details: string | null }, [string]>(
        `SELECT l.id, l.bot_id, l.title, l.due_at, l.details
         FROM open_loops l
         JOIN bots b ON b.id = l.bot_id AND b.status = 'active'
         WHERE l.status = 'open' AND l.due_at IS NOT NULL AND l.due_at <= ?
         ORDER BY l.due_at ASC LIMIT 20`
      )
      .all(nowIso);
    let enqueued = 0;
    for (const row of dueRows) {
      const seenKey = `open_loop_due_seen:${row.id}`;
      if (this.db.getState(seenKey) === row.due_at) continue;
      this.deps.wakeQueue.enqueueWakeEvent({
        botId: row.bot_id,
        kind: "state_delta",
        dueAt: nowIso,
        reason: `待办到期：${row.title}`,
        dedupeKey: `open_loop_due:${row.id}:${row.due_at}`,
        payload: {
          sourceId: row.id,
          title: `待办到期：${row.title}`,
          contentPreview: row.details ? `${row.details.slice(0, 200)}（原定截止：${row.due_at}）` : `原定截止时间：${row.due_at}`,
          source: "open_loops",
        },
      }, now);
      this.db.setState(seenKey, row.due_at);
      enqueued += 1;
    }
    return enqueued;
  }

  public async runNow(routineId: string, now: Date = new Date()): Promise<RoutineRunRecord> {
    const routine = this.getRoutine(routineId);
    if (!routine) throw new Error(`Routine not found: ${routineId}`);
    return this.executeRoutine(routine, { now, wakeDetected: false, overdueMs: 0, manualOverride: true });
  }

  private countTodayNotifications(now: Date): number {
    const dayPrefix = now.toISOString().slice(0, 10);
    const row = this.db.raw
      .query<{ cnt: number }, [string]>(
        `SELECT COUNT(*) AS cnt FROM routine_runs rr
         JOIN routines r ON r.id = rr.routine_id
         WHERE rr.status = 'completed'
           AND r.category IN ('daily_brief', 'reminder_check')
           AND rr.created_at >= ?`
      )
      .get(`${dayPrefix}T00:00:00.000Z`);
    return row?.cnt ?? 0;
  }

  private async executeRoutine(
    routine: RoutineRecord,
    ctx: { now: Date; wakeDetected: boolean; overdueMs: number; manualOverride?: boolean }
  ): Promise<RoutineRunRecord> {
    const nextRunAt = computeNextRunIso(routine.scheduleKind, routine.scheduleValue, ctx.now);

    // Anti-nesting guard
    if (this.inRoutineExecution) {
      return this.recordRun(routine.id, "skipped_nested", "Prevented nested routine execution.", ctx.now, nextRunAt);
    }

    // Global kill switch & safe restore pause (Freeze Notes #1 & #6)
    if (!ctx.manualOverride && (this.isGlobalBackgroundPaused() || this.db.getState("restore_paused") === "true")) {
      return this.recordRun(
        routine.id,
        "skipped_paused",
        "Skipped because global background pause or restore pause is active.",
        ctx.now,
        nextRunAt
      );
    }

    // 5-Class Sleep/Wake Recovery Policy (v5.4 Section 9.3)
    if (ctx.wakeDetected && !ctx.manualOverride) {
      if (routine.category === "exploration") {
        return this.recordRun(
          routine.id,
          "skipped_sleep_policy",
          "Skipped exploration after Mac sleep/wake so real tasks are not crowded.",
          ctx.now,
          nextRunAt
        );
      }
      if (routine.category === "daily_brief") {
        const windowMs = this.policy.briefCatchupWindowHours * 3_600_000;
        if (ctx.overdueMs > windowMs) {
          return this.recordRun(
            routine.id,
            "skipped_sleep_policy",
            `Skipped missed daily brief (overdue ${Math.round(ctx.overdueMs / 60000)}m > catchup window).`,
            ctx.now,
            nextRunAt
          );
        }
      }
      // `consolidation` & `reminder_check` naturally coalesce into 1 single run because nextRunAt advances from `now`!
    }

    // Quiet hours check for user-facing proactive routines
    const isNotifying = routine.category === "daily_brief" || routine.category === "reminder_check";
    if (!ctx.manualOverride && isNotifying && isWithinQuietHours(ctx.now, this.policy.quietHoursStartHour, this.policy.quietHoursEndHour)) {
      return this.recordRun(
        routine.id,
        "skipped_quiet_hours",
        "Deferred during quiet hours to protect user attention.",
        ctx.now,
        nextRunAt
      );
    }

    // Daily proactive notification cap
    if (!ctx.manualOverride && isNotifying && this.countTodayNotifications(ctx.now) >= this.policy.dailyNotificationCap) {
      return this.recordRun(
        routine.id,
        "skipped_cap",
        `Reached daily proactive notification cap (${this.policy.dailyNotificationCap}).`,
        ctx.now,
        nextRunAt
      );
    }

    this.inRoutineExecution = true;
    try {
      let summary = "";
      if (routine.category === "daily_brief") {
        summary = await this.generateDailyBrief(ctx.now);
      } else if (routine.category === "consolidation") {
        let merged = 0;
        let retired = 0;
        for (const bot of this.db.listBots()) {
          const res = this.memoryStore.runConsolidation(bot.id);
          merged += res.mergedDuplicates;
          retired += res.retiredUnhelpful;
        }
        summary = `已整理记忆与经验：归并重复 ${merged} 条，淘汰低效经验 ${retired} 条。`;
      } else if (routine.category === "reminder_check") {
        const dueCount = this.scanDueOpenLoops(ctx.now);
        let inboxCount = 0;
        try {
          inboxCount = (await this.pimBackend.listAgentInboxReminders()).length;
        } catch {
          inboxCount = 0;
        }
        summary = `提醒巡检完成：入队到期事项 ${dueCount} 条，Agent Inbox 待办 ${inboxCount} 条。`;
      } else if (routine.category === "exploration") {
        if (this.deps.moments) {
          const trace = await this.deps.moments.runFreeWake(ctx.now);
          summary = `自主探索完成：${trace.decision}（${trace.reason ?? "ok"}）。`;
        } else {
          summary = "自主探索跳过（未挂载 MomentsManager）。";
        }
      } else if (routine.category === "user_task") {
        const goal = typeof routine.config.goal === "string" && routine.config.goal.trim()
          ? routine.config.goal.trim()
          : typeof routine.config.prompt === "string" && routine.config.prompt.trim()
            ? routine.config.prompt.trim()
            : routine.name;
        const botId = typeof routine.config.botId === "string" ? routine.config.botId : DEFAULT_BOT_ID;
        if (this.deps.onSpawnWork) {
          const primary = this.db.getOrCreatePrimaryBotSession(botId);
          const { workSession } = this.deps.onSpawnWork({
            botId,
            parentSessionId: primary.id,
            title: routine.name,
            goal,
          });
          summary = `已按定时任务启动后台事务：${routine.name} (${workSession.id})。`;
        } else {
          summary = `定时任务「${routine.name}」已记录（未挂载后台事务执行器）。`;
        }
      } else {
        summary = `例行检查完成（${routine.category}）。`;
      }
      return this.recordRun(routine.id, "completed", summary, ctx.now, nextRunAt);
    } catch (err) {
      return this.recordRun(
        routine.id,
        "failed",
        err instanceof Error ? err.message : String(err),
        ctx.now,
        nextRunAt
      );
    } finally {
      this.inRoutineExecution = false;
    }
  }

  /**
   * Generates a clean, zero-Inbox-pollution Daily Brief (structured facts card + concise summary in main Chat).
   */
  public async generateDailyBrief(now: Date = new Date(), botId: string = DEFAULT_BOT_ID): Promise<string> {
    let eventsCount = 0;
    let eventLines: string[] = [];
    try {
      const events = await this.pimBackend.listUpcomingEvents(2);
      eventsCount = events.length;
      eventLines = events.slice(0, 5).map((e) => `${e.title} (${e.startIso.slice(0, 16).replace("T", " ")})`);
    } catch {
      eventLines = ["（本机日历暂不可读或未授权）"];
    }

    let inboxRemindersCount = 0;
    let reminderLines: string[] = [];
    try {
      const reminders = await this.pimBackend.listAgentInboxReminders();
      inboxRemindersCount = reminders.length;
      reminderLines = reminders.slice(0, 5).map((r) => r.title);
    } catch {
      reminderLines = [];
    }

    const openLoops = this.memoryStore.listOpenLoops("open", botId).filter((l) => l.dataClass !== "restricted");
    const activeWork = this.db.listSessions("work", { botId }).filter((s) => s.status === "active" || s.status === "paused");

    const factCard: StructuredFactCard = {
      kind: "daily_brief",
      title: `每日简报 · ${now.toISOString().slice(0, 10)}`,
      status: "completed",
      succeededCount: eventsCount + inboxRemindersCount + openLoops.length,
      failedCount: 0,
      pendingCount: activeWork.length,
      unknownCount: 0,
      items: [
        { label: "近期日历日程", status: `${eventsCount} 项`, detail: eventLines.join("；") || "暂无" },
        { label: "Agent Inbox 提醒", status: `${inboxRemindersCount} 项`, detail: reminderLines.join("；") || "暂无" },
        {
          label: "未闭环事项 (open_loops)",
          status: `${openLoops.length} 项`,
          detail: openLoops.slice(0, 5).map((l) => l.title).join("；") || "暂无",
        },
        { label: "进行中/暂停事务", status: `${activeWork.length} 项` },
      ],
    };

    const mainBotSession = this.db.getOrCreatePrimaryBotSession(botId);

    const fallbackBriefText =
      `今天待关注事项汇总：近期日程 ${eventsCount} 项` +
      `${eventLines.length && !eventLines[0]!.startsWith("（") ? `（${eventLines.join("、")}）` : ""}，` +
      `提醒 ${inboxRemindersCount} 项，未闭环事项 ${openLoops.length} 项` +
      `${openLoops.length ? `（${openLoops.slice(0, 3).map((l) => l.title).join("、")}）` : ""}，` +
      `进行中/暂停事务 ${activeWork.length} 项。`;

    let briefText = fallbackBriefText;
    if (this.deps.gateway) {
      try {
        const scope = this.deps.gateway.getChannelDataScope("companion");
        if (scope !== "public_only") {
          const persona = this.deps.personaStore?.getActive();
          let instructions = this.deps.identity
            ? this.deps.identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot", mainBotSession.botId)
            : persona
              ? this.deps.personaStore!.compileSystemInstructions(persona, "bot")
              : COMPANION_PROTOCOL_PREFIX;
          if (scope === "work_only") {
            instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
          }
          instructions += "\n\n[DAILY BRIEFING]\n请用你自己的自然口吻把今天的简报说给用户听（简短、有重点、有温度，不要说「详细条目见上方卡片」之类的机械模板句，也不编造不存在的日程）。";
          const briefMaterial = [
            `日期：${now.toISOString().slice(0, 10)}`,
            `近期日程（${eventsCount} 项）：${eventLines.join("；") || "暂无"}`,
            `Agent Inbox 提醒（${inboxRemindersCount} 项）：${reminderLines.join("；") || "暂无"}`,
            `未闭环事项（${openLoops.length} 项）：${openLoops.slice(0, 8).map((l) => `${l.title}${l.dueAt ? ` [截止 ${l.dueAt.slice(0, 16)}]` : ""}`).join("；") || "暂无"}`,
            `进行中/暂停后台事务（${activeWork.length} 项）：${activeWork.slice(0, 6).map((w) => `${w.title} (${w.status})`).join("；") || "暂无"}`,
          ].join("\n");
          let generated = "";
          for await (const chunk of this.deps.gateway.streamModel({
            sessionId: mainBotSession.id,
            roleSlot: "companion",
            pool: "background_research",
            taskKind: "main_chat",
            identityHashes: this.deps.identity?.getHashes(mainBotSession.botId),
            instructions,
            messages: [{ role: "user", content: briefMaterial, dataClass: "personal" }],
            maxOutputTokens: 500,
            metadata: { cacheLane: "daily_brief", trustedConversation: true },
            queryPreview: `daily_brief:${now.toISOString().slice(0, 10)}`,
          })) {
            if (chunk.type === "delta") generated += chunk.text;
            if (chunk.type === "completed") generated = chunk.text || generated;
          }
          if (generated.trim()) briefText = generated.trim();
        }
      } catch {
        // Keep clean fallback text on budget/provider failure
      }
    }

    const msg = this.db.insertMessage({
      sessionId: mainBotSession.id,
      role: "assistant",
      content: briefText,
      status: "committed",
      dataClass: "personal",
      metadata: { factCard, routineBrief: true },
    });
    this.runtime.emit({ type: "message.created", sessionId: mainBotSession.id, message: msg });
    return `每日简报已发送至会话 ${mainBotSession.title}`;
  }

  private recordRun(
    routineId: string,
    status: RoutineRunRecord["status"],
    summary: string,
    now: Date,
    nextRunAt: string
  ): RoutineRunRecord {
    const id = `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const nowIso = now.toISOString();

    const tx = this.db.raw.transaction(() => {
      this.db.raw
        .query("INSERT INTO routine_runs (id, routine_id, status, summary, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, routineId, status, summary, nowIso);
      this.db.raw
        .query("UPDATE routines SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?")
        .run(status === "completed" ? nowIso : this.getRoutine(routineId)?.lastRunAt ?? null, nextRunAt, nowIso, routineId);
    });
    tx();

    return { id, routineId, status, summary, createdAt: nowIso };
  }

  private mapRoutine(row: RawRoutineRow): RoutineRecord {
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(row.config_json) as Record<string, unknown>;
    } catch {
      config = {};
    }
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      scheduleKind: row.schedule_kind,
      scheduleValue: row.schedule_value,
      enabled: row.enabled === 1,
      lastRunAt: row.last_run_at,
      nextRunAt: row.next_run_at,
      config,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
