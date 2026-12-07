import type { KernelDatabase } from "../kernel/db.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { FastPathRuleRecord, FastPathStats, ThreadSubscriptionRecord, TriggerEventRecord } from "../types.ts";
import type { AssistantRuntime } from "./runtime.ts";
import type { SpaceStore } from "./spaces.ts";
import type { WakeQueue } from "./wake_scheduler.ts";
import type { WorkSessionManager } from "./work_sessions.ts";

type RuleInput = Pick<FastPathRuleRecord, "name" | "action"> &
  Partial<Omit<FastPathRuleRecord, "id" | "name" | "action" | "createdAt" | "updatedAt">>;
type SubscriptionInput = Pick<ThreadSubscriptionRecord, "source" | "threadKey" | "workSessionId"> &
  Partial<Pick<ThreadSubscriptionRecord, "spaceId" | "title">>;
type SubscriptionStatus = ThreadSubscriptionRecord["status"];
type TriggerRoute = TriggerEventRecord["route"];
type RuleRow = Omit<FastPathRuleRecord, "enabled"> & { enabled: number };
type EventRow = Omit<TriggerEventRecord, "metadata"> & { metadataJson: string };

interface TriggerInput {
  source: string;
  threadKey: string;
  title?: string;
  content: string;
  dedupeKey?: string;
  metadata?: Record<string, unknown>;
  senderIsBot?: boolean;
}

const RULE_COLUMNS = `id,name,source,thread_pattern AS threadPattern,match_regex AS matchRegex,action,
  target_work_session_id AS targetWorkSessionId,target_space_id AS targetSpaceId,cooldown_seconds AS cooldownSeconds,
  cooldown_mode AS cooldownMode,enabled,priority,created_at AS createdAt,updated_at AS updatedAt`;
const RULE_ORDER = "ORDER BY priority ASC, created_at ASC, rowid ASC";
const SUBSCRIPTION_COLUMNS = `id,source,thread_key AS threadKey,work_session_id AS workSessionId,space_id AS spaceId,
  title,status,event_count AS eventCount,last_event_at AS lastEventAt,created_at AS createdAt,updated_at AS updatedAt`;
const EVENT_COLUMNS = `id,source,thread_key AS threadKey,dedupe_key AS dedupeKey,title,content,metadata_json AS metadataJson,
  route,matched_rule_id AS matchedRuleId,subscription_id AS subscriptionId,target_work_session_id AS targetWorkSessionId,
  wake_event_id AS wakeEventId,reason,created_at AS createdAt`;

function checkedText(value: string, label: string, max: number, required = true): string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}.`);
  const trimmed = value.trim();
  if (trimmed.length > max || (required && !trimmed)) throw new Error(`Invalid ${label} (max ${max} characters).`);
  return trimmed;
}

function normalizeSource(value: string): string {
  const normalized = checkedText(value, "source", 60).toLowerCase();
  return checkedText(normalized, "source", 60);
}

function compileRuleRegex(pattern: string): RegExp {
  if (typeof pattern !== "string" || pattern.length > 120 || /\(\?|\\[1-9]|[+*}][+*{]/.test(pattern))
    throw new Error("Unsafe rule regex.");
  // Ignore escaped characters and character classes when checking quantified groups.
  const tokens = pattern.replace(/\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]/g, "_");
  const groups: boolean[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "(") groups.push(false);
    else if (token === ")") {
      const ambiguous = groups.pop();
      if (ambiguous && /[+*{?]/.test(tokens[i + 1] ?? "")) throw new Error("Unsafe rule regex.");
      if (ambiguous && groups.length) groups[groups.length - 1] = true;
    } else if (groups.length && /[+*{?|]/.test(token)) groups[groups.length - 1] = true;
  }
  return new RegExp(pattern, "iu");
}

function mapRule(row: RuleRow): FastPathRuleRecord {
  return { ...row, enabled: row.enabled === 1 };
}

function mapEvent({ metadataJson, ...row }: EventRow): TriggerEventRecord {
  return { ...row, metadata: JSON.parse(metadataJson) as TriggerEventRecord["metadata"] };
}

export class FastPathRouter {
  constructor(private readonly deps: {
    db: KernelDatabase; workSessions: WorkSessionManager; wakeQueue: WakeQueue; runtime: AssistantRuntime; spaces: SpaceStore;
  }) {}

  createRule(input: RuleInput): FastPathRuleRecord {
    const { action, matchRegex = null, targetWorkSessionId = null, targetSpaceId = null,
      cooldownSeconds = 0, cooldownMode = "thread", enabled = true, priority = 100 } = input;
    const name = checkedText(input.name, "rule name", 200);
    const source = normalizeSource(input.source ?? "*");
    const threadPattern = checkedText(input.threadPattern ?? "*", "thread pattern", 160);
    if (threadPattern.slice(0, -1).includes("*")) throw new Error("Thread pattern only supports a trailing wildcard.");
    if (!["drop_noise", "route_worker", "route_space"].includes(action)) throw new Error("Invalid rule action.");
    if (cooldownMode !== "thread" && cooldownMode !== "content") throw new Error("Invalid cooldown mode.");
    if (matchRegex !== null) compileRuleRegex(matchRegex);
    if (!Number.isSafeInteger(cooldownSeconds) || cooldownSeconds < 0 || !Number.isSafeInteger(priority) ||
      typeof enabled !== "boolean") throw new Error("Invalid rule cooldown, priority or enabled flag.");
    if (targetWorkSessionId !== null && this.deps.db.getSession(targetWorkSessionId)?.kind !== "work")
      throw new Error("Worker session not found.");
    if (targetSpaceId !== null && !this.deps.spaces.getSpace(targetSpaceId)) throw new Error("Space not found.");
    const id = `fpr_${crypto.randomUUID()}`, now = new Date().toISOString();
    return mapRule(this.deps.db.raw.query<RuleRow, (string | number | null)[]>(
      `INSERT INTO fast_path_rules (id,name,source,thread_pattern,match_regex,action,target_work_session_id,
        target_space_id,cooldown_seconds,cooldown_mode,enabled,priority,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ${RULE_COLUMNS}`)
      .get(id, name, source, threadPattern, matchRegex, action, targetWorkSessionId, targetSpaceId, cooldownSeconds,
        cooldownMode, Number(enabled), priority, now, now)!);
  }

  listRules(): FastPathRuleRecord[] {
    return this.deps.db.raw.query<RuleRow, []>(`SELECT ${RULE_COLUMNS} FROM fast_path_rules ${RULE_ORDER}`).all().map(mapRule);
  }

  toggleRule(id: string, enabled: boolean): FastPathRuleRecord {
    if (typeof enabled !== "boolean") throw new Error("Invalid enabled flag.");
    const row = this.deps.db.raw.query<RuleRow, [number, string, string]>(
      `UPDATE fast_path_rules SET enabled=?,updated_at=? WHERE id=? RETURNING ${RULE_COLUMNS}`)
      .get(Number(enabled), new Date().toISOString(), id);
    if (!row) throw new Error("Fast Path rule not found.");
    return mapRule(row);
  }

  deleteRule(id: string): boolean {
    return this.deps.db.raw.query("DELETE FROM fast_path_rules WHERE id=?").run(id).changes > 0;
  }

  subscribeThread(input: SubscriptionInput, botId?: string): ThreadSubscriptionRecord {
    const source = normalizeSource(input.source);
    const threadKey = checkedText(input.threadKey, "thread key", 160);
    const worker = this.deps.db.getSession(input.workSessionId);
    if (worker?.kind !== "work" || (botId !== undefined && worker.botId !== botId)) throw new Error("Worker session not found.");
    const spaceId = input.spaceId === undefined ? worker.spaceId : input.spaceId;
    if (spaceId !== null && !this.deps.spaces.getSpace(spaceId, worker.botId)) throw new Error("Space not found.");
    const previous = this.deps.db.raw.query<{ bot_id: string }, [string, string]>(
      "SELECT s.bot_id FROM thread_subscriptions t JOIN sessions s ON s.id=t.work_session_id WHERE t.source=? AND t.thread_key=?"
    ).get(source, threadKey);
    if (previous && previous.bot_id !== worker.botId) throw new Error("Thread belongs to another bot.");
    const title = checkedText(input.title ?? "", "title", 200, false);
    const id = `thread_${crypto.randomUUID()}`, now = new Date().toISOString();
    return this.deps.db.raw.query<ThreadSubscriptionRecord, (string | null)[]>(
      `INSERT INTO thread_subscriptions (id,source,thread_key,work_session_id,space_id,title,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(source,thread_key) DO UPDATE SET work_session_id=excluded.work_session_id,
         space_id=excluded.space_id,title=COALESCE(?,thread_subscriptions.title),status='active',updated_at=excluded.updated_at
       RETURNING ${SUBSCRIPTION_COLUMNS}`)
      .get(id, source, threadKey, worker.id, spaceId, title, now, now, input.title === undefined ? null : title)!;
  }

  listSubscriptions(status?: string, botId?: string): ThreadSubscriptionRecord[] {
    if (status !== undefined) this.checkSubscriptionStatus(status);
    return this.deps.db.raw.query<ThreadSubscriptionRecord, string[]>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM thread_subscriptions WHERE 1=1 ${status === undefined ? "" : "AND status=?"}
       ${botId === undefined ? "" : "AND work_session_id IN (SELECT id FROM sessions WHERE bot_id=?)"}
       ORDER BY updated_at DESC,rowid DESC`).all(...(status === undefined ? [] : [status]), ...(botId === undefined ? [] : [botId]));
  }

  updateSubscriptionStatus(id: string, status: string): ThreadSubscriptionRecord {
    const updated = this.deps.db.raw.query<ThreadSubscriptionRecord, [SubscriptionStatus, string, string]>(
      `UPDATE thread_subscriptions SET status=?,updated_at=? WHERE id=? RETURNING ${SUBSCRIPTION_COLUMNS}`)
      .get(this.checkSubscriptionStatus(status), new Date().toISOString(), id);
    if (!updated) throw new Error("Thread subscription not found.");
    return updated;
  }

  private checkSubscriptionStatus(status: string): SubscriptionStatus {
    if (status === "active" || status === "paused" || status === "closed") return status;
    throw new Error("Invalid thread subscription status.");
  }

  deleteSubscription(id: string): boolean {
    return this.deps.db.raw.query("DELETE FROM thread_subscriptions WHERE id=?").run(id).changes > 0;
  }

  ingestTrigger(input: TriggerInput): { event: TriggerEventRecord; deduped: boolean; workerCompletion?: Promise<void> } {
    const { db, workSessions, wakeQueue, runtime } = this.deps;
    const source = normalizeSource(input.source);
    const threadKey = checkedText(input.threadKey, "thread key", 160);
    const title = checkedText(input.title ?? "", "title", 200, false);
    const { content, dedupeKey = null, metadata = {} } = input;
    if (typeof content !== "string" || content.length > 16_000) throw new Error("Invalid content (max 16000 characters).");
    if (dedupeKey !== null && typeof dedupeKey !== "string") throw new Error("Invalid dedupe key.");
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("Invalid metadata.");
    if (dedupeKey !== null) {
      const existing = db.raw.query<EventRow, [string, string]>(
        `SELECT ${EVENT_COLUMNS} FROM trigger_events WHERE source=? AND dedupe_key=?`
      ).get(source, dedupeKey);
      if (existing) return { event: mapEvent(existing), deduped: true };
    }

    const now = new Date(), id = `trigger_${crypto.randomUUID()}`;
    const record = (route: TriggerRoute, reason: string, ruleId?: string, sub?: ThreadSubscriptionRecord, wakeEventId?: string) => {
      const event = mapEvent(db.raw.query<EventRow, (string | null)[]>(
        `INSERT INTO trigger_events (id,source,thread_key,dedupe_key,title,content,metadata_json,route,
          matched_rule_id,subscription_id,target_work_session_id,wake_event_id,reason,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ${EVENT_COLUMNS}`)
        .get(id, source, threadKey, dedupeKey, title, content, JSON.stringify(metadata), route, ruleId ?? null,
          sub?.id ?? null, sub?.workSessionId ?? null, wakeEventId ?? null, reason, now.toISOString())!);
      return { event, deduped: false };
    };
    if (input.senderIsBot === true || !content.trim())
      return record("filtered_noise", input.senderIsBot === true ? "Bot echo ignored" : "Empty trigger content");

    const rule = db.raw.query<RuleRow, []>(`SELECT ${RULE_COLUMNS} FROM fast_path_rules WHERE enabled=1 ${RULE_ORDER}`)
      .all().find((row) => (row.source === "*" || row.source === source) &&
        (row.threadPattern.endsWith("*") ? threadKey.startsWith(row.threadPattern.slice(0, -1)) : row.threadPattern === threadKey) &&
        (row.matchRegex === null || compileRuleRegex(row.matchRegex).test(content)));
    if (rule?.action === "drop_noise") return record("filtered_noise", `Matched drop_noise rule: ${rule.name}`, rule.id);
    if (rule && rule.cooldownSeconds > 0) {
      if (rule.cooldownMode === "content") {
        const normalized = content.trim().replace(/\s+/g, " ");
        const recent = db.raw.query<{ content: string; createdAt: string }, [string, string]>(
          `SELECT content, created_at AS createdAt FROM trigger_events WHERE source=? AND thread_key=?
           AND route NOT IN ('filtered_noise','deduped') ORDER BY created_at DESC LIMIT 8`).all(source, threadKey);
        const dup = recent.find((row) =>
          now.getTime() - Date.parse(row.createdAt) < rule.cooldownSeconds * 1000 &&
          row.content.trim().replace(/\s+/g, " ") === normalized
        );
        if (dup) return record("filtered_noise", "Content cooldown active (duplicate content)", rule.id);
      } else {
        const previous = db.raw.query<{ createdAt: string }, [string, string]>(
          `SELECT created_at AS createdAt FROM trigger_events WHERE source=? AND thread_key=?
           AND route NOT IN ('filtered_noise','deduped') ORDER BY created_at DESC LIMIT 1`).get(source, threadKey);
        if (previous && now.getTime() - Date.parse(previous.createdAt) < rule.cooldownSeconds * 1000)
          return record("filtered_noise", "Cooldown active", rule.id);
      }
    }

    let sub = db.raw.query<ThreadSubscriptionRecord, [string, string]>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM thread_subscriptions WHERE source=? AND thread_key=?`).get(source, threadKey);
    if (!sub && rule?.action === "route_worker" && rule.targetWorkSessionId &&
      db.getSession(rule.targetWorkSessionId)?.kind === "work") {
      sub = this.subscribeThread({ source, threadKey, workSessionId: rule.targetWorkSessionId, title });
    }

    const publish = (event: TriggerEventRecord) => {
      db.appendAuditEvent({
        eventType: event.route === "fast_path_worker" ? "fastpath.routed" : "fastpath.slow_path",
        actor: "kernel", dataClass: "personal", sessionId: event.targetWorkSessionId,
        payload: { eventId: id, source, threadKey, route: event.route, wakeEventId: event.wakeEventId },
      });
      runtime.emit({ type: "fastpath.routed", event });
    };
    let reason = "No active worker subscription; enqueued for Router cold start.";
    if (sub?.status === "active") {
      const prompt = `[FAST-PATH TRIGGER | ${source}:${threadKey}]\n${title ? `标题：${title}\n` : ""}${content}`;
      const delivery = workSessions.deliverFastPathEvent(sub.workSessionId, prompt);
      if (delivery.accepted) {
        const stamp = now.toISOString();
        db.raw.query("UPDATE thread_subscriptions SET event_count=event_count+1,last_event_at=?,updated_at=? WHERE id=?")
          .run(stamp, stamp, sub.id);
        const result = record("fast_path_worker", delivery.reason, rule?.id, sub);
        publish(result.event);
        // REST ingestion returns immediately. Direct callers can still await the original promise.
        void delivery.completion?.catch(() => undefined);
        return { ...result, workerCompletion: delivery.completion };
      }
      reason = `${delivery.reason} Enqueued for Router cold start.`;
    }

    const wake = wakeQueue.enqueueWakeEvent({
      kind: "state_delta", dueAt: now.toISOString(), dedupeKey: `trigger:${id}`,
      reason: `新线索 [${source}:${threadKey}] ${title || content.slice(0, 60)}`,
      spaceId: rule?.action === "route_space" ? rule.targetSpaceId : null,
      payload: { source, threadKey, title, contentPreview: content.slice(0, 400), triggerEventId: id },
    }, now);
    const result = record("slow_path_router", reason, rule?.id, sub?.status === "active" ? sub : undefined, wake.id);
    publish(result.event);
    return result;
  }

  listEvents(limit = 100, route?: string): TriggerEventRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid event limit.");
    if (route !== undefined && !["filtered_noise", "fast_path_worker", "slow_path_router", "deduped"].includes(route))
      throw new Error("Invalid trigger route.");
    return this.deps.db.raw.query<EventRow, (string | number)[]>(
      `SELECT ${EVENT_COLUMNS} FROM trigger_events ${route === undefined ? "" : "WHERE route=?"}
       ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(...(route === undefined ? [] : [route]), Math.min(limit, 500)).map(mapEvent);
  }

  getStats(): FastPathStats {
    return this.deps.db.raw.query<FastPathStats, []>(`SELECT COUNT(*) AS totalEvents,
      COUNT(CASE WHEN route='filtered_noise' THEN 1 END) AS filteredNoise,
      COUNT(CASE WHEN route='fast_path_worker' THEN 1 END) AS fastPathWorker,
      COUNT(CASE WHEN route='slow_path_router' THEN 1 END) AS slowPathRouter,
      (SELECT COUNT(*) FROM fast_path_rules WHERE enabled=1) AS enabledRules,
      (SELECT COUNT(*) FROM thread_subscriptions WHERE status='active') AS activeSubscriptions
      FROM trigger_events`).get()!;
  }

  createTools(): ToolHandler[] {
    return [{
      descriptor: {
        name: "fast_path_subscribe", description: "订阅、查看、暂停或关闭外部 Thread 的 Fast Path 事件直通，将后续事件交给指定 Worker。",
        parameters: { type: "object", properties: {
          action: { type: "string", enum: ["subscribe", "list", "pause", "close"] },
          source: { type: "string" }, threadKey: { type: "string" }, workSessionId: { type: "string" },
          spaceId: { type: "string" }, title: { type: "string" }, subscriptionId: { type: "string" },
        }, required: ["action"], additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      execute: async (args, ctx) => {
        const botId = this.deps.db.getSession(ctx.sessionId)?.botId ?? DEFAULT_BOT_ID;
        if (args.action === "list") return { output: this.listSubscriptions(undefined, botId) };
        if (args.action === "subscribe") return { output: this.subscribeThread({
          source: String(args.source ?? ""), threadKey: String(args.threadKey ?? ""), workSessionId: String(args.workSessionId ?? ""),
          spaceId: args.spaceId as string | undefined, title: args.title as string | undefined,
        }, botId) };
        if (!this.listSubscriptions(undefined, botId).some((sub) => sub.id === args.subscriptionId))
          throw new Error("Thread subscription not found.");
        return { output: this.updateSubscriptionStatus(String(args.subscriptionId ?? ""), args.action === "pause" ? "paused" : "closed") };
      },
    }];
  }
}
