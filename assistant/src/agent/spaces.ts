import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../kernel/db.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { SpaceRecord, SpaceSandboxMode, StoredDataClass } from "../types.ts";

interface RawSpace {
  id: string; bot_id: string; title: string; subtitle: string; icon: string; status: SpaceRecord["status"];
  owner: SpaceRecord["owner"]; access_mode: SpaceRecord["accessMode"]; allow_test_network: number;
  sandbox_mode?: SpaceSandboxMode;
  bound_repo_path: string | null; brief_markdown: string; checklist_json: string; status_fields_json: string;
  revision: number; data_class: StoredDataClass; created_at: string; updated_at: string;
}
export interface ChecklistItem { id: string; label: string; done: boolean }
function sandboxMode(value: SpaceSandboxMode = "isolated_copy"): SpaceSandboxMode {
  if (!["isolated_copy", "direct_write", "read_only"].includes(value)) throw new Error("Invalid sandbox mode.");
  return value;
}
function checklist(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value) || value.length > 100 || value.some((v) => !v || typeof v !== "object" ||
    typeof v.id !== "string" || typeof v.label !== "string" || typeof v.done !== "boolean" ||
    !v.id.trim() || v.id.length > 80 || !v.label.trim() || v.label.length > 300)) throw new Error("Invalid checklist.");
  if (new Set(value.map((v) => v.id)).size !== value.length) throw new Error("Duplicate checklist IDs.");
  return value as ChecklistItem[];
}
function fields(value: unknown): Record<string, string | number | boolean | null> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 30 ||
    Object.entries(value).some(([key, item]) => key.length > 80 || !/^[\w\p{L}-]+$/u.test(key) ||
      (item !== null && !["string", "number", "boolean"].includes(typeof item)) ||
      (typeof item === "string" && item.length > 500))) throw new Error("Invalid status fields.");
  return value as Record<string, string | number | boolean | null>;
}
export class SpaceStore {
  constructor(private readonly db: KernelDatabase) {}
  private map(row: RawSpace): SpaceRecord {
    return { id: row.id, botId: row.bot_id, title: row.title, subtitle: row.subtitle, icon: row.icon, status: row.status,
      owner: row.owner, accessMode: row.access_mode, allowTestNetwork: row.allow_test_network === 1,
      sandboxMode: sandboxMode(row.sandbox_mode),
      boundRepoPath: row.bound_repo_path, briefMarkdown: row.brief_markdown, checklist: JSON.parse(row.checklist_json),
      statusFields: JSON.parse(row.status_fields_json), revision: row.revision, dataClass: row.data_class,
      createdAt: row.created_at, updatedAt: row.updated_at };
  }
  private repo(value: string | null | undefined): string | null {
    if (!value) return null;
    const resolved = fs.realpathSync(path.resolve(value));
    const production = fs.realpathSync(this.db.dataDir);
    if (!fs.statSync(resolved).isDirectory() || resolved === path.parse(resolved).root ||
      resolved === production || resolved.startsWith(`${production}${path.sep}`))
      throw new Error("Space repository must be an existing independent directory.");
    return resolved;
  }
  createSpace(input: { botId?: string; title: string; subtitle?: string; icon?: string; status?: SpaceRecord["status"];
    boundRepoPath?: string | null; briefMarkdown?: string; checklist?: unknown; statusFields?: unknown;
    dataClass?: StoredDataClass; owner?: SpaceRecord["owner"]; accessMode?: SpaceRecord["accessMode"];
    allowTestNetwork?: boolean; sandboxMode?: SpaceSandboxMode }): SpaceRecord {
    const botId = input.botId ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    if (!input.title?.trim() || input.title.length > 120) throw new Error("Space title required (max 120).");
    if (input.status && !["active", "dormant", "paused", "archived", "completed"].includes(input.status)) throw new Error("Invalid space status.");
    if (input.owner && !["user", "agent"].includes(input.owner)) throw new Error("Invalid space owner.");
    if (input.accessMode && !["read_write", "read_only"].includes(input.accessMode)) throw new Error("Invalid access mode.");
    const id = `space_${crypto.randomUUID()}`, now = new Date().toISOString();
    this.db.raw.query(`INSERT INTO spaces (id,bot_id,title,subtitle,icon,status,bound_repo_path,brief_markdown,
      checklist_json,status_fields_json,data_class,created_at,updated_at,owner,access_mode,allow_test_network,sandbox_mode)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, botId, input.title.trim(), (input.subtitle ?? "").slice(0, 240), (input.icon ?? "").slice(0, 40),
        input.status ?? "active", this.repo(input.boundRepoPath), (input.briefMarkdown ?? "").slice(0, 30_000),
        JSON.stringify(checklist(input.checklist ?? [])), JSON.stringify(fields(input.statusFields ?? {})),
        input.dataClass ?? "personal", now, now, input.owner ?? "user", input.accessMode ?? "read_write",
        Number(input.allowTestNetwork === true), sandboxMode(input.sandboxMode));
    this.db.appendAuditEvent({ eventType: "space.created", actor: input.owner === "agent" ? "agent" : "user", dataClass: input.dataClass ?? "personal", payload: { id, botId } });
    return this.getSpace(id)!;
  }
  getSpace(id: string, botId?: string): SpaceRecord | null {
    const row = this.db.raw.query<RawSpace, string[]>(`SELECT * FROM spaces WHERE id = ? ${botId === undefined ? "" : "AND bot_id = ?"}`)
      .get(id, ...(botId === undefined ? [] : [botId]));
    return row ? this.map(row) : null;
  }
  listSpaces(owner: "user" | "agent" | "all" = "all", botId?: string): SpaceRecord[] {
    return this.db.raw.query<RawSpace, string[]>(
      `SELECT * FROM spaces WHERE 1=1 ${owner === "all" ? "" : "AND owner=?"}
       ${botId === undefined ? "" : "AND bot_id=?"} ORDER BY updated_at DESC, rowid DESC`
    ).all(...(owner === "all" ? [] : [owner]), ...(botId === undefined ? [] : [botId])).map((r) => this.map(r));
  }
  updateSpace(id: string, patch: Partial<Pick<SpaceRecord, "title" | "subtitle" | "icon" | "status" | "boundRepoPath" | "briefMarkdown" | "checklist" | "statusFields" | "owner" | "accessMode" | "allowTestNetwork" | "sandboxMode">>, botId?: string): SpaceRecord {
    const old = this.getSpace(id, botId);
    if (!old) throw new Error("Space not found.");
    if (patch.title !== undefined && (!patch.title.trim() || patch.title.length > 120)) throw new Error("Invalid title.");
    const next = { ...old, ...patch };
    if (!["active", "dormant", "paused", "archived", "completed"].includes(next.status) ||
      !["user", "agent"].includes(next.owner) || !["read_write", "read_only"].includes(next.accessMode)) throw new Error("Invalid space settings.");
    this.db.raw.query(`UPDATE spaces SET title=?, subtitle=?, icon=?, status=?, bound_repo_path=?,
      brief_markdown=?, checklist_json=?, status_fields_json=?, owner=?, access_mode=?, allow_test_network=?, sandbox_mode=?,
      revision=revision+1, updated_at=? WHERE id=?`)
      .run(next.title, next.subtitle.slice(0, 240), next.icon.slice(0, 40), next.status,
        patch.boundRepoPath === undefined ? old.boundRepoPath : this.repo(patch.boundRepoPath),
        next.briefMarkdown.slice(0, 30_000), JSON.stringify(checklist(next.checklist)),
        JSON.stringify(fields(next.statusFields)), next.owner, next.accessMode, Number(next.allowTestNetwork),
        sandboxMode(patch.sandboxMode === undefined ? old.sandboxMode : patch.sandboxMode), new Date().toISOString(), id);
    this.db.appendAuditEvent({ eventType: "space.updated", actor: "user", dataClass: old.dataClass,
      payload: { id, botId: old.botId, fields: Object.keys(patch) } });
    return this.getSpace(id)!;
  }
  updateChecklist(id: string, items: unknown, botId?: string): SpaceRecord {
    return this.updateSpace(id, { checklist: checklist(items) }, botId);
  }
  getSpaceDetail(id: string, botId?: string) {
    const space = this.getSpace(id, botId);
    if (!space) throw new Error("Space not found.");
    const sessions = this.db.listSessions("work", { botId: space.botId }).filter((s) => s.spaceId === id);
    const artifacts = this.db.raw.query<{ id: string; session_id: string; title: string; content: string; kind: string }, [string, string]>(
      "SELECT a.id,a.session_id,a.title,a.content,a.kind FROM artifacts a JOIN sessions s ON s.id=a.session_id WHERE s.space_id=? AND s.bot_id=? ORDER BY a.updated_at DESC").all(id, space.botId);
    const sideChats = this.db.raw.query<{ session_id: string; topic: string; status: string }, [string, string]>(
      "SELECT c.session_id,c.topic,c.status FROM side_chats c JOIN sessions s ON s.id=c.parent_session_id WHERE c.space_id=? AND s.bot_id=? ORDER BY c.updated_at DESC").all(id, space.botId);
    return { space, workSessions: sessions, codingSessions: sessions.filter((s) => {
      try { return JSON.parse(s.taskSpecJson ?? "{}").profile === "coding"; } catch { return false; }
    }), artifacts, sideChats };
  }
  createTools(): ToolHandler[] { return [{ descriptor: { name: "space_manage", description: "创建、查看或更新研究 Space。",
    parameters: { type: "object", properties: { action: { type: "string", enum: ["list", "get", "create", "update"] },
      spaceId: { type: "string" }, title: { type: "string" }, briefMarkdown: { type: "string" },
      status: { type: "string", enum: ["active", "dormant", "paused", "archived", "completed"] },
      owner: { type: "string", enum: ["user", "agent"] } }, required: ["action"], additionalProperties: false },
    defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal" },
    execute: async (args, ctx) => {
      const botId = this.db.getSession(ctx.sessionId)?.botId ?? DEFAULT_BOT_ID;
      const action = String(args.action), id = String(args.spaceId ?? "");
      const output = action === "list" ? this.listSpaces("all", botId) : action === "get" ? this.getSpaceDetail(id, botId)
        : action === "create" ? this.createSpace({ botId, title: String(args.title ?? ""), briefMarkdown: String(args.briefMarkdown ?? ""),
          owner: args.owner === "agent" ? "agent" : "user" })
        : this.updateSpace(id, { ...(args.title !== undefined ? { title: String(args.title) } : {}),
          ...(args.briefMarkdown !== undefined ? { briefMarkdown: String(args.briefMarkdown) } : {}),
          ...(args.status !== undefined ? { status: args.status as SpaceRecord["status"] } : {}) }, botId);
      return { output, dataClass: "personal" };
    } }]; }
}
