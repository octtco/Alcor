import { IndeterminateSideEffectError } from "../../kernel/tool_gateway.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface CalendarEventItem {
  id: string;
  calendarName: string;
  title: string;
  startIso: string;
  endIso: string;
  notes?: string;
}

export interface AgentReminderItem {
  id: string;
  listName: string;
  title: string;
  dueIso?: string | null;
  notes?: string;
  completed: boolean;
  agentTag: string | null;
}

export interface PimBackend {
  readonly backendName: string;
  listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]>;
  createCalendarEvent(input: {
    calendarName: string;
    title: string;
    startIso: string;
    endIso: string;
    notes?: string;
  }): Promise<CalendarEventItem>;
  listAgentInboxReminders(): Promise<AgentReminderItem[]>;
  upsertAgentInboxReminder(input: {
    title: string;
    dueIso?: string | null;
    notes?: string;
    idempotencyKey: string;
  }): Promise<{ item: AgentReminderItem; deduplicated: boolean }>;
  completeAgentInboxReminder(agentTag: string): Promise<{ updated: boolean }>;
  findAgentInboxByTag(agentTag: string): Promise<AgentReminderItem | null>;
}

export const AGENT_INBOX_LIST_NAME = "Agent Inbox";

function makeAgentTag(idempotencyKey: string): string {
  return `[PA-KEY:${idempotencyKey.replace(/[^a-zA-Z0-9:_-]/g, "").slice(0, 48)}]`;
}

/**
 * In-memory deterministic PIM backend for isolated tests and non-macOS environments.
 */
export class InMemoryPimBackend implements PimBackend {
  public readonly backendName = "in_memory";
  public events: CalendarEventItem[] = [];
  public reminders: AgentReminderItem[] = [];
  public simulateTimeoutAfterWrite = false;

  public async listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]> {
    const now = Date.now();
    const limit = now + daysAhead * 86_400_000;
    return this.events.filter((e) => {
      const ts = Date.parse(e.startIso);
      return Number.isFinite(ts) && ts >= now - 3_600_000 && ts <= limit;
    });
  }

  public async createCalendarEvent(input: {
    calendarName: string;
    title: string;
    startIso: string;
    endIso: string;
    notes?: string;
  }): Promise<CalendarEventItem> {
    const item: CalendarEventItem = {
      id: `evt_${crypto.randomUUID().slice(0, 12)}`,
      ...input,
    };
    this.events.push(item);
    return item;
  }

  public async listAgentInboxReminders(): Promise<AgentReminderItem[]> {
    return this.reminders.filter((r) => r.listName === AGENT_INBOX_LIST_NAME && !r.completed);
  }

  public async upsertAgentInboxReminder(input: {
    title: string;
    dueIso?: string | null;
    notes?: string;
    idempotencyKey: string;
  }): Promise<{ item: AgentReminderItem; deduplicated: boolean }> {
    const tag = makeAgentTag(input.idempotencyKey);
    const existing = this.reminders.find(
      (r) =>
        r.listName === AGENT_INBOX_LIST_NAME &&
        !r.completed &&
        (r.agentTag === tag || r.title.trim().toLowerCase() === input.title.trim().toLowerCase())
    );
    if (existing) {
      return { item: existing, deduplicated: true };
    }

    const item: AgentReminderItem = {
      id: `rem_${crypto.randomUUID().slice(0, 12)}`,
      listName: AGENT_INBOX_LIST_NAME,
      title: input.title,
      dueIso: input.dueIso ?? null,
      notes: `${input.notes ? `${input.notes}\n` : ""}${tag}`,
      completed: false,
      agentTag: tag,
    };
    this.reminders.push(item);

    if (this.simulateTimeoutAfterWrite) {
      this.simulateTimeoutAfterWrite = false;
      throw new IndeterminateSideEffectError("Simulated timeout after external reminder write.");
    }
    return { item, deduplicated: false };
  }

  public async completeAgentInboxReminder(agentTag: string): Promise<{ updated: boolean }> {
    const target = this.reminders.find(
      (r) => r.listName === AGENT_INBOX_LIST_NAME && r.agentTag === agentTag && !r.completed
    );
    if (!target) return { updated: false };
    target.completed = true;
    return { updated: true };
  }

  public async findAgentInboxByTag(agentTag: string): Promise<AgentReminderItem | null> {
    return this.reminders.find((r) => r.listName === AGENT_INBOX_LIST_NAME && r.agentTag === agentTag) ?? null;
  }
}

/**
 * Native macOS Calendar & Reminders (`Agent Inbox` only) adapter using JXA (`osascript -l JavaScript`).
 * Never modifies user's original reminder lists; auto-creates dedicated `Agent Inbox` list if missing.
 */
export class MacOSPimBackend implements PimBackend {
  public readonly backendName = "macos_jxa";

  private runJxa<T>(script: string, args: string[] = [], timeoutMs = 8000): T {
    const proc = Bun.spawnSync(["osascript", "-l", "JavaScript", "-e", script, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
    });
    if (proc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      if (stderr.includes("timed out") || proc.signalCode === "SIGTERM") {
        throw new IndeterminateSideEffectError(`macOS JXA timed out: ${stderr}`);
      }
      throw new Error(`macOS JXA failed (exit ${proc.exitCode}): ${stderr || "unknown error"}`);
    }
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    return (stdout ? JSON.parse(stdout) : null) as T;
  }

  public async listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]> {
    const script = `
      function run(argv) {
        const days = Math.min(Math.max(1, Number(argv[0]) || 7), 30);
        const app = Application("Calendar");
        const now = new Date();
        const end = new Date(now.getTime() + days * 86400000);
        const out = [];
        for (const cal of app.calendars()) {
          const calName = cal.name();
          const evts = cal.events.whose({ _and: [{ startDate: { _greaterThanEquals: now } }, { startDate: { _lessThanEquals: end } }] })();
          for (const e of evts) {
            out.push({
              id: String(e.uid()),
              calendarName: calName,
              title: String(e.summary() || ""),
              startIso: e.startDate().toISOString(),
              endIso: e.endDate().toISOString(),
              notes: e.description() ? String(e.description()).slice(0, 300) : ""
            });
          }
        }
        return JSON.stringify(out.slice(0, 60));
      }
    `;
    return this.runJxa<CalendarEventItem[]>(script, [String(daysAhead)]);
  }

  public async createCalendarEvent(input: {
    calendarName: string;
    title: string;
    startIso: string;
    endIso: string;
    notes?: string;
  }): Promise<CalendarEventItem> {
    const script = `
      function run(argv) {
        const payload = JSON.parse(argv[0]);
        const app = Application("Calendar");
        const cals = app.calendars.whose({ name: payload.calendarName })();
        const cal = cals.length > 0 ? cals[0] : app.calendars()[0];
        if (!cal) throw new Error("No macOS calendar available");
        const ev = app.Event({
          summary: payload.title,
          startDate: new Date(payload.startIso),
          endDate: new Date(payload.endIso),
          description: payload.notes || ""
        });
        cal.events.push(ev);
        return JSON.stringify({
          id: String(ev.uid()),
          calendarName: cal.name(),
          title: payload.title,
          startIso: payload.startIso,
          endIso: payload.endIso,
          notes: payload.notes || ""
        });
      }
    `;
    return this.runJxa<CalendarEventItem>(script, [JSON.stringify(input)]);
  }

  public async listAgentInboxReminders(): Promise<AgentReminderItem[]> {
    const script = `
      function run(argv) {
        const listName = argv[0];
        const app = Application("Reminders");
        const lists = app.lists.whose({ name: listName })();
        if (lists.length === 0) return JSON.stringify([]);
        const target = lists[0];
        const items = target.reminders.whose({ completed: false })();
        const out = items.map(r => {
          const body = r.body() ? String(r.body()) : "";
          const m = /\\[PA-KEY:[^\\]]+\\]/.exec(body);
          return {
            id: String(r.id()),
            listName,
            title: String(r.name() || ""),
            dueIso: r.dueDate() ? r.dueDate().toISOString() : null,
            notes: body,
            completed: Boolean(r.completed()),
            agentTag: m ? m[0] : null
          };
        });
        return JSON.stringify(out.slice(0, 100));
      }
    `;
    return this.runJxa<AgentReminderItem[]>(script, [AGENT_INBOX_LIST_NAME]);
  }

  public async upsertAgentInboxReminder(input: {
    title: string;
    dueIso?: string | null;
    notes?: string;
    idempotencyKey: string;
  }): Promise<{ item: AgentReminderItem; deduplicated: boolean }> {
    const tag = makeAgentTag(input.idempotencyKey);
    const existing = await this.listAgentInboxReminders();
    const dup = existing.find(
      (r) => r.agentTag === tag || r.title.trim().toLowerCase() === input.title.trim().toLowerCase()
    );
    if (dup) {
      return { item: dup, deduplicated: true };
    }

    const script = `
      function run(argv) {
        const listName = argv[0];
        const payload = JSON.parse(argv[1]);
        const app = Application("Reminders");
        let lists = app.lists.whose({ name: listName })();
        let target;
        if (lists.length === 0) {
          target = app.List({ name: listName });
          app.lists.push(target);
        } else {
          target = lists[0];
        }
        const props = { name: payload.title, body: payload.body };
        if (payload.dueIso) props.dueDate = new Date(payload.dueIso);
        const rem = app.Reminder(props);
        target.reminders.push(rem);
        return JSON.stringify({
          id: String(rem.id()),
          listName,
          title: payload.title,
          dueIso: payload.dueIso || null,
          notes: payload.body,
          completed: false,
          agentTag: payload.tag
        });
      }
    `;
    const body = `${input.notes ? `${input.notes}\n` : ""}${tag}`;
    const item = this.runJxa<AgentReminderItem>(script, [
      AGENT_INBOX_LIST_NAME,
      JSON.stringify({ title: input.title, dueIso: input.dueIso ?? null, body, tag }),
    ]);
    return { item, deduplicated: false };
  }

  public async completeAgentInboxReminder(agentTag: string): Promise<{ updated: boolean }> {
    const script = `
      function run(argv) {
        const listName = argv[0];
        const tag = argv[1];
        const app = Application("Reminders");
        const lists = app.lists.whose({ name: listName })();
        if (lists.length === 0) return JSON.stringify({ updated: false });
        const items = lists[0].reminders.whose({ completed: false })();
        for (const r of items) {
          const body = r.body() ? String(r.body()) : "";
          if (body.indexOf(tag) >= 0) {
            r.completed = true;
            return JSON.stringify({ updated: true });
          }
        }
        return JSON.stringify({ updated: false });
      }
    `;
    return this.runJxa<{ updated: boolean }>(script, [AGENT_INBOX_LIST_NAME, agentTag]);
  }

  public async findAgentInboxByTag(agentTag: string): Promise<AgentReminderItem | null> {
    const items = await this.listAgentInboxReminders();
    return items.find((r) => r.agentTag === agentTag) ?? null;
  }
}

export function createPimTools(backend: PimBackend): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "calendar_list_events",
        description: "只读查看未来 N 天内的本机日历日程（免审批）。",
        parameters: {
          type: "object",
          properties: {
            daysAhead: { type: "integer", minimum: 1, maximum: 30, description: "向后查询天数，默认 7" },
          },
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      async execute(args) {
        const days = typeof args.daysAhead === "number" ? args.daysAhead : 7;
        const events = await backend.listUpcomingEvents(days);
        return { output: { backend: backend.backendName, daysAhead: days, events }, dataClass: "personal" };
      },
    },
    {
      descriptor: {
        name: "reminder_agent_inbox",
        description:
          "在专用提醒列表 'Agent Inbox' 中列出、新增（自动去重）或完成由助理自己创建的提醒条目（范围授权，不触碰用户原有提醒列表）。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "add", "complete"], description: "操作类型" },
            title: { type: "string", minLength: 1, maxLength: 160, description: "提醒标题（action=add 时必填）" },
            dueIso: { type: "string", description: "可选到期时间 ISO-8601 字符串" },
            notes: { type: "string", maxLength: 600, description: "可选备注" },
            agentTag: { type: "string", description: "action=complete 时指定助理标记 [PA-KEY:...]" },
            targetList: { type: "string", description: "目标列表，范围授权仅允许 'Agent Inbox'" },
          },
          required: ["action"],
          additionalProperties: false,
        },
        defaultPermission: "scoped",
        sideEffect: true,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      checkScope(args) {
        if (args.targetList && args.targetList !== AGENT_INBOX_LIST_NAME) {
          return {
            allowed: false,
            escalateToApproval: true,
            reason: `只允许免审批管理专用列表 '${AGENT_INBOX_LIST_NAME}'，触碰其他列表需单次审批。`,
          };
        }
        return { allowed: true };
      },
      async execute(args, ctx) {
        const action = String(args.action);
        if (action === "list") {
          const items = await backend.listAgentInboxReminders();
          return { output: { listName: AGENT_INBOX_LIST_NAME, items }, dataClass: "personal" };
        }
        if (action === "add") {
          if (typeof args.title !== "string" || !args.title.trim()) {
            throw new Error("`title` is required when action is 'add'.");
          }
          const res = await backend.upsertAgentInboxReminder({
            title: args.title.trim(),
            dueIso: typeof args.dueIso === "string" ? args.dueIso : null,
            notes: typeof args.notes === "string" ? args.notes : undefined,
            idempotencyKey: ctx.idempotencyKey,
          });
          return { output: res, dataClass: "personal" };
        }
        if (action === "complete") {
          if (typeof args.agentTag !== "string" || !args.agentTag.startsWith("[PA-KEY:")) {
            throw new Error("Only agent-created reminders with valid `[PA-KEY:...]` tag can be auto-completed.");
          }
          const res = await backend.completeAgentInboxReminder(args.agentTag);
          return { output: res, dataClass: "personal" };
        }
        throw new Error(`Unsupported reminder action: ${action}`);
      },
      async verify(args, idempotencyKey) {
        if (args.action !== "add") {
          return { outcome: "unknown", detail: "Auto-verification only applies to add operations." };
        }
        const tag = makeAgentTag(idempotencyKey);
        const found = await backend.findAgentInboxByTag(tag);
        if (found) {
          return {
            outcome: "completed",
            result: { item: found, verifiedByIdempotencyTag: tag },
            detail: `Confirmed reminder already exists in ${AGENT_INBOX_LIST_NAME}.`,
          };
        }
        return {
          outcome: "failed",
          detail: `No reminder with tag ${tag} found in ${AGENT_INBOX_LIST_NAME}.`,
        };
      },
    },
    {
      descriptor: {
        name: "calendar_create_event",
        description: "在用户本机日历中创建新日程（涉及写入用户原有日历，默认走单次审批）。",
        parameters: {
          type: "object",
          properties: {
            calendarName: { type: "string", minLength: 1, maxLength: 80 },
            title: { type: "string", minLength: 1, maxLength: 160 },
            startIso: { type: "string", minLength: 10 },
            endIso: { type: "string", minLength: 10 },
            notes: { type: "string", maxLength: 600 },
          },
          required: ["calendarName", "title", "startIso", "endIso"],
          additionalProperties: false,
        },
        defaultPermission: "single_approval",
        sideEffect: true,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      async execute(args) {
        const evt = await backend.createCalendarEvent({
          calendarName: String(args.calendarName),
          title: String(args.title),
          startIso: String(args.startIso),
          endIso: String(args.endIso),
          notes: typeof args.notes === "string" ? args.notes : undefined,
        });
        return { output: evt, dataClass: "personal" };
      },
    },
  ];
}
