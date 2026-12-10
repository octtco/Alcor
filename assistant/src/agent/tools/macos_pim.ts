import { IndeterminateSideEffectError, type ToolHandler } from "../../kernel/tool_gateway.ts";

export interface CalendarEventItem { id: string; calendarName: string; title: string; startIso: string; endIso: string; notes?: string; }
export interface AgentReminderItem { id: string; listName: string; title: string; dueIso?: string | null; notes?: string; completed: boolean; agentTag: string | null; }

export interface PimBackend {
  readonly backendName: string;
  listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]>;
  createCalendarEvent(input: { calendarName: string; title: string; startIso: string; endIso: string; notes?: string }): Promise<CalendarEventItem>;
  listAgentInboxReminders(): Promise<AgentReminderItem[]>;
  upsertAgentInboxReminder(input: { title: string; dueIso?: string | null; notes?: string; idempotencyKey: string }): Promise<{ item: AgentReminderItem; deduplicated: boolean }>;
  completeAgentInboxReminder(agentTag: string): Promise<{ updated: boolean }>;
  findAgentInboxByTag(agentTag: string): Promise<AgentReminderItem | null>;
}

export const AGENT_INBOX_LIST_NAME = "Agent Inbox";
const makeAgentTag = (key: string) => `[PA-KEY:${key.replace(/[^a-zA-Z0-9:_-]/g, "").slice(0, 48)}]`;

export class InMemoryPimBackend implements PimBackend {
  public readonly backendName = "in_memory";
  public events: CalendarEventItem[] = [];
  public reminders: AgentReminderItem[] = [];
  public simulateTimeoutAfterWrite = false;

  public async listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]> {
    const now = Date.now(), limit = now + daysAhead * 86_400_000;
    return this.events.filter((e) => { const ts = Date.parse(e.startIso); return Number.isFinite(ts) && ts >= now - 3_600_000 && ts <= limit; });
  }

  public async createCalendarEvent(input: { calendarName: string; title: string; startIso: string; endIso: string; notes?: string }): Promise<CalendarEventItem> {
    const item: CalendarEventItem = { id: `evt_${crypto.randomUUID().slice(0, 12)}`, ...input };
    this.events.push(item);
    return item;
  }

  public async listAgentInboxReminders(): Promise<AgentReminderItem[]> {
    return this.reminders.filter((r) => r.listName === AGENT_INBOX_LIST_NAME && !r.completed);
  }

  public async upsertAgentInboxReminder(input: { title: string; dueIso?: string | null; notes?: string; idempotencyKey: string }) {
    const tag = makeAgentTag(input.idempotencyKey);
    const dup = this.reminders.find((r) => r.listName === AGENT_INBOX_LIST_NAME && !r.completed && (r.agentTag === tag || r.title.trim().toLowerCase() === input.title.trim().toLowerCase()));
    if (dup) return { item: dup, deduplicated: true };
    const item: AgentReminderItem = {
      id: `rem_${crypto.randomUUID().slice(0, 12)}`, listName: AGENT_INBOX_LIST_NAME, title: input.title,
      dueIso: input.dueIso ?? null, notes: `${input.notes ? `${input.notes}\n` : ""}${tag}`, completed: false, agentTag: tag,
    };
    this.reminders.push(item);
    if (this.simulateTimeoutAfterWrite) { this.simulateTimeoutAfterWrite = false; throw new IndeterminateSideEffectError("Simulated timeout after external reminder write."); }
    return { item, deduplicated: false };
  }

  public async completeAgentInboxReminder(agentTag: string) {
    const target = this.reminders.find((r) => r.listName === AGENT_INBOX_LIST_NAME && r.agentTag === agentTag && !r.completed);
    if (!target) return { updated: false };
    target.completed = true;
    return { updated: true };
  }

  public async findAgentInboxByTag(agentTag: string) {
    return this.reminders.find((r) => r.listName === AGENT_INBOX_LIST_NAME && r.agentTag === agentTag) ?? null;
  }
}

/** Native macOS Calendar & Reminders (`Agent Inbox` only) adapter using JXA (`osascript -l JavaScript`). */
export class MacOSPimBackend implements PimBackend {
  public readonly backendName = "macos_jxa";

  private runJxa<T>(script: string, args: string[] = [], timeoutMs = 8000): T {
    const proc = Bun.spawnSync(["osascript", "-l", "JavaScript", "-e", script, ...args], { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    if (proc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      if (stderr.includes("timed out") || proc.signalCode === "SIGTERM") throw new IndeterminateSideEffectError(`macOS JXA timed out: ${stderr}`);
      throw new Error(`macOS JXA failed (exit ${proc.exitCode}): ${stderr || "unknown error"}`);
    }
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    return (stdout ? JSON.parse(stdout) : null) as T;
  }

  public async listUpcomingEvents(daysAhead: number): Promise<CalendarEventItem[]> {
    const script = `function run(a){const d=Math.min(Math.max(1,Number(a[0])||7),30),app=Application("Calendar"),now=new Date(),end=new Date(now.getTime()+d*86400000),out=[];for(const c of app.calendars()){const n=c.name();for(const e of c.events.whose({_and:[{startDate:{_greaterThanEquals:now}},{startDate:{_lessThanEquals:end}}]})()){out.push({id:String(e.uid()),calendarName:n,title:String(e.summary()||""),startIso:e.startDate().toISOString(),endIso:e.endDate().toISOString(),notes:e.description()?String(e.description()).slice(0,300):""});}}return JSON.stringify(out.slice(0,60));}`;
    return this.runJxa<CalendarEventItem[]>(script, [String(daysAhead)]);
  }

  public async createCalendarEvent(input: { calendarName: string; title: string; startIso: string; endIso: string; notes?: string }): Promise<CalendarEventItem> {
    const script = `function run(a){const p=JSON.parse(a[0]),app=Application("Calendar"),cs=app.calendars.whose({name:p.calendarName})(),c=cs.length?cs[0]:app.calendars()[0];if(!c)throw new Error("No macOS calendar available");const ev=app.Event({summary:p.title,startDate:new Date(p.startIso),endDate:new Date(p.endIso),description:p.notes||""});c.events.push(ev);return JSON.stringify({id:String(ev.uid()),calendarName:c.name(),title:p.title,startIso:p.startIso,endIso:p.endIso,notes:p.notes||""});}`;
    return this.runJxa<CalendarEventItem>(script, [JSON.stringify(input)]);
  }

  public async listAgentInboxReminders(): Promise<AgentReminderItem[]> {
    const script = `function run(a){const ln=a[0],app=Application("Reminders"),ls=app.lists.whose({name:ln})();if(!ls.length)return "[]";return JSON.stringify(ls[0].reminders.whose({completed:false})().map(r=>{const b=r.body()?String(r.body()):"",m=/\\[PA-KEY:[^\\]]+\\]/.exec(b);return{id:String(r.id()),listName:ln,title:String(r.name()||""),dueIso:r.dueDate()?r.dueDate().toISOString():null,notes:b,completed:Boolean(r.completed()),agentTag:m?m[0]:null};}).slice(0,100));}`;
    return this.runJxa<AgentReminderItem[]>(script, [AGENT_INBOX_LIST_NAME]);
  }

  public async upsertAgentInboxReminder(input: { title: string; dueIso?: string | null; notes?: string; idempotencyKey: string }) {
    const tag = makeAgentTag(input.idempotencyKey);
    const dup = (await this.listAgentInboxReminders()).find((r) => r.agentTag === tag || r.title.trim().toLowerCase() === input.title.trim().toLowerCase());
    if (dup) return { item: dup, deduplicated: true };
    const script = `function run(a){const ln=a[0],p=JSON.parse(a[1]),app=Application("Reminders"),ls=app.lists.whose({name:ln})();let t=ls.length?ls[0]:null;if(!t){t=app.List({name:ln});app.lists.push(t);}const props={name:p.title,body:p.body};if(p.dueIso)props.dueDate=new Date(p.dueIso);const rem=app.Reminder(props);t.reminders.push(rem);return JSON.stringify({id:String(rem.id()),listName:ln,title:p.title,dueIso:p.dueIso||null,notes:p.body,completed:false,agentTag:p.tag});}`;
    const body = `${input.notes ? `${input.notes}\n` : ""}${tag}`;
    return { item: this.runJxa<AgentReminderItem>(script, [AGENT_INBOX_LIST_NAME, JSON.stringify({ title: input.title, dueIso: input.dueIso ?? null, body, tag })]), deduplicated: false };
  }

  public async completeAgentInboxReminder(agentTag: string) {
    const script = `function run(a){const app=Application("Reminders"),ls=app.lists.whose({name:a[0]})();if(!ls.length)return '{"updated":false}';for(const r of ls[0].reminders.whose({completed:false})()){if((r.body()?String(r.body()):"").indexOf(a[1])>=0){r.completed=true;return '{"updated":true}';}}return '{"updated":false}';}`;
    return this.runJxa<{ updated: boolean }>(script, [AGENT_INBOX_LIST_NAME, agentTag]);
  }

  public async findAgentInboxByTag(agentTag: string) {
    return (await this.listAgentInboxReminders()).find((r) => r.agentTag === agentTag) ?? null;
  }
}

export function createPimTools(backend: PimBackend): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "calendar_list_events", description: "只读查看未来 N 天内的本机日历日程（免审批）。",
        parameters: { type: "object", properties: { daysAhead: { type: "integer", minimum: 1, maximum: 30 } }, additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "personal",
      },
      async execute(args) {
        const days = typeof args.daysAhead === "number" ? args.daysAhead : 7;
        return { output: { backend: backend.backendName, daysAhead: days, events: await backend.listUpcomingEvents(days) }, dataClass: "personal" };
      },
    },
    {
      descriptor: {
        name: "reminder_agent_inbox",
        description: "在专用提醒列表 'Agent Inbox' 中列出、新增（自动去重）或完成由助理创建的提醒（范围授权）。",
        parameters: {
          type: "object",
          properties: { action: { type: "string", enum: ["list", "add", "complete"] }, title: { type: "string", minLength: 1, maxLength: 160 }, dueIso: { type: "string" }, notes: { type: "string", maxLength: 600 }, agentTag: { type: "string" }, targetList: { type: "string" } },
          required: ["action"], additionalProperties: false,
        },
        defaultPermission: "scoped", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      checkScope(args) {
        return args.targetList && args.targetList !== AGENT_INBOX_LIST_NAME
          ? { allowed: false, escalateToApproval: true, reason: `只允许免审批管理专用列表 '${AGENT_INBOX_LIST_NAME}'，触碰其他列表需单次审批。` }
          : { allowed: true };
      },
      async execute(args, ctx) {
        const action = String(args.action);
        if (action === "list") return { output: { listName: AGENT_INBOX_LIST_NAME, items: await backend.listAgentInboxReminders() }, dataClass: "personal" };
        if (action === "add") {
          if (typeof args.title !== "string" || !args.title.trim()) throw new Error("`title` is required when action is 'add'.");
          return { output: await backend.upsertAgentInboxReminder({ title: args.title.trim(), dueIso: typeof args.dueIso === "string" ? args.dueIso : null, notes: typeof args.notes === "string" ? args.notes : undefined, idempotencyKey: ctx.idempotencyKey }), dataClass: "personal" };
        }
        if (action === "complete") {
          if (typeof args.agentTag !== "string" || !args.agentTag.startsWith("[PA-KEY:")) throw new Error("Only agent-created reminders with valid `[PA-KEY:...]` tag can be auto-completed.");
          return { output: await backend.completeAgentInboxReminder(args.agentTag), dataClass: "personal" };
        }
        throw new Error(`Unsupported reminder action: ${action}`);
      },
      async verify(args, idempotencyKey) {
        if (args.action !== "add") return { outcome: "unknown", detail: "Auto-verification only applies to add operations." };
        const tag = makeAgentTag(idempotencyKey), found = await backend.findAgentInboxByTag(tag);
        return found
          ? { outcome: "completed", result: { item: found, verifiedByIdempotencyTag: tag }, detail: `Confirmed reminder already exists in ${AGENT_INBOX_LIST_NAME}.` }
          : { outcome: "failed", detail: `No reminder with tag ${tag} found in ${AGENT_INBOX_LIST_NAME}.` };
      },
    },
    {
      descriptor: {
        name: "calendar_create_event", description: "在用户本机日历中创建新日程（默认走单次审批）。",
        parameters: { type: "object", properties: { calendarName: { type: "string", minLength: 1, maxLength: 80 }, title: { type: "string", minLength: 1, maxLength: 160 }, startIso: { type: "string", minLength: 10 }, endIso: { type: "string", minLength: 10 }, notes: { type: "string", maxLength: 600 } }, required: ["calendarName", "title", "startIso", "endIso"], additionalProperties: false },
        defaultPermission: "single_approval", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute(args) {
        return { output: await backend.createCalendarEvent({ calendarName: String(args.calendarName), title: String(args.title), startIso: String(args.startIso), endIso: String(args.endIso), notes: typeof args.notes === "string" ? args.notes : undefined }), dataClass: "personal" };
      },
    },
  ];
}
