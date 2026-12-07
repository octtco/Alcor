import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { DEFAULT_BOT_ID } from "../types.ts";
import { botDirectory } from "./bot_paths.ts";
import type { KernelDatabase } from "../kernel/db.ts";
import type { SandboxRunner } from "../kernel/sandbox.ts";
import type { ToolHandler } from "../kernel/tool_gateway.ts";

export interface SkillRecord {
  botId: string; slug: string; title: string; description: string; kind: "method" | "script" | "hybrid";
  status: "active" | "dormant" | "archived"; entryScript: string | null; contentHash: string;
  version: number; usedCount: number; helpfulCount: number; unhelpfulCount: number;
  lastUsedAt: string | null; createdAt: string; updatedAt: string;
}
interface RawSkill { bot_id: string; slug: string; title: string; description: string; kind: SkillRecord["kind"];
  status: SkillRecord["status"]; entry_script: string | null; content_hash: string; version: number;
  used_count: number; helpful_count: number; unhelpful_count: number; last_used_at: string | null;
  created_at: string; updated_at: string }
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const terms = (value: string) => {
  const found = value.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? [];
  return [...new Set(found.flatMap((part) => /\p{Script=Han}/u.test(part)
    ? Array.from({ length: Math.max(0, part.length - 1) }, (_, i) => part.slice(i, i + 2)) : [part]))];
};
export class SkillStore {
  readonly directory: string;
  private readonly used = new Map<string, Set<string>>();
  constructor(private readonly db: KernelDatabase, private readonly sandbox: SandboxRunner) {
    this.directory = path.join(db.dataDir, "skills");
    this.directoryForBot();
  }
  directoryForBot(botId = DEFAULT_BOT_ID): string {
    return botDirectory(this.db, botId, "skills");
  }
  private safeSlug(slug: string): string {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) throw new Error("Invalid skill slug.");
    return slug;
  }
  private file(slug: string, name: string, botId: string): string {
    this.safeSlug(slug);
    if (!/^[a-zA-Z0-9_.-]+$/.test(name) || name === "..") throw new Error("Invalid skill filename.");
    const dir = path.join(this.directoryForBot(botId), slug);
    const dirStat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (dirStat && !dirStat.isDirectory())
      throw new Error("Unsafe skill directory.");
    const file = path.join(dir, name);
    const fileStat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (fileStat && (!fileStat.isFile() || fileStat.nlink > 1))
      throw new Error("Unsafe skill file.");
    return file;
  }
  private map(r: RawSkill): SkillRecord { return { botId: r.bot_id, slug: r.slug, title: r.title, description: r.description,
    kind: r.kind, status: r.status, entryScript: r.entry_script, contentHash: r.content_hash,
    version: r.version, usedCount: r.used_count, helpfulCount: r.helpful_count,
    unhelpfulCount: r.unhelpful_count, lastUsedAt: r.last_used_at, createdAt: r.created_at, updatedAt: r.updated_at }; }
  list(botId = DEFAULT_BOT_ID): SkillRecord[] { return this.db.raw.query<RawSkill, [string]>("SELECT * FROM skills_index WHERE bot_id=? ORDER BY updated_at DESC").all(botId).map((r) => this.map(r)); }
  get(slug: string, botId = DEFAULT_BOT_ID): SkillRecord | null {
    const r = this.db.raw.query<RawSkill, [string, string]>("SELECT * FROM skills_index WHERE bot_id=? AND slug=?").get(botId, this.safeSlug(slug));
    return r ? this.map(r) : null;
  }
  read(slug: string, botId = DEFAULT_BOT_ID) {
    const skill = this.get(slug, botId);
    if (!skill) throw new Error("Skill not found.");
    const markdown = fs.readFileSync(this.file(slug, "SKILL.md", botId), "utf8");
    if (digest(markdown) !== skill.contentHash) throw new Error("Skill content hash mismatch.");
    return { skill, markdown, scriptContent: skill.entryScript ? fs.readFileSync(this.file(slug, skill.entryScript, botId), "utf8") : null };
  }
  upsert(input: { botId?: string; slug: string; title: string; description: string; markdown: string;
    kind?: SkillRecord["kind"]; status?: SkillRecord["status"]; entryScript?: string | null; scriptContent?: string | null }): SkillRecord {
    const botId = input.botId ?? DEFAULT_BOT_ID;
    this.db.assertActiveBot(botId);
    const slug = this.safeSlug(input.slug), previous = this.get(slug, botId), now = new Date().toISOString();
    if (!input.title?.trim() || input.title.length > 120 || !input.description?.trim() || input.description.length > 500 ||
      !input.markdown?.trim() || Buffer.byteLength(input.markdown) > 64_000 ||
      input.scriptContent && Buffer.byteLength(input.scriptContent) > 64_000) throw new Error("Invalid skill content/size.");
    const kind = input.kind ?? previous?.kind ?? "method", status = input.status ?? previous?.status ?? "active";
    if (!["method", "script", "hybrid"].includes(kind) || !["active", "dormant", "archived"].includes(status)) throw new Error("Invalid skill kind/status.");
    const entryScript = input.entryScript === undefined ? previous?.entryScript ?? null : input.entryScript;
    if (entryScript && (entryScript === "SKILL.md" || !entryScript.endsWith(".ts"))) throw new Error("Invalid entry script.");
    if (entryScript) this.file(slug, entryScript, botId);
    if (kind !== "method" && !entryScript) throw new Error("Script skill requires entryScript.");
    if (kind !== "method" && !input.scriptContent?.trim() && (!entryScript || !fs.existsSync(this.file(slug, entryScript, botId)) ||
      !fs.statSync(this.file(slug, entryScript, botId)).isFile())) throw new Error("Script skill requires readable entryScript or scriptContent.");
    if (kind !== "method" && !input.scriptContent?.trim() && entryScript) fs.accessSync(this.file(slug, entryScript, botId), fs.constants.R_OK);
    const file = this.file(slug, "SKILL.md", botId), dir = path.dirname(file);
    if (previous) this.read(slug, botId);
    const snapshots = path.join(dir, "snapshots");
    const snapshotsStat = fs.lstatSync(snapshots, { throwIfNoEntry: false });
    if (snapshotsStat && !snapshotsStat.isDirectory())
      throw new Error("Unsafe skill snapshots directory.");
    fs.mkdirSync(snapshots, { recursive: true });
    if (previous) {
      const snapshot = path.join(snapshots, `SKILL.v${previous.version}.${previous.contentHash.slice(0, 12)}.md`);
      const stat = fs.lstatSync(snapshot, { throwIfNoEntry: false });
      if (!stat) fs.copyFileSync(file, snapshot, fs.constants.COPYFILE_EXCL);
      else if (!stat.isFile() || stat.nlink > 1 || digest(fs.readFileSync(snapshot, "utf8")) !== previous.contentHash)
        throw new Error("Invalid skill snapshot.");
    }
    const write = (target: string, content: string) => {
      const temp = `${target}.${crypto.randomUUID()}.tmp`;
      try { fs.writeFileSync(temp, content, { flag: "wx", mode: 0o600 }); fs.renameSync(temp, target); }
      finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    };
    write(file, input.markdown);
    if (entryScript && input.scriptContent !== undefined && input.scriptContent !== null)
      write(this.file(slug, entryScript, botId), input.scriptContent);
    this.db.raw.transaction(() => {
      this.db.raw.query(`INSERT INTO skills_index (bot_id,slug,title,description,kind,status,entry_script,content_hash,version,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bot_id,slug) DO UPDATE SET title=excluded.title,description=excluded.description,
      kind=excluded.kind,status=excluded.status,entry_script=excluded.entry_script,content_hash=excluded.content_hash,
      version=skills_index.version+1,updated_at=excluded.updated_at`)
        .run(botId, slug, input.title.trim(), input.description.trim(), kind, status, entryScript, digest(input.markdown), 1, now, now);
      this.db.raw.query("DELETE FROM skills_terms WHERE bot_id=? AND slug=?").run(botId, slug);
      const insert = this.db.raw.query("INSERT INTO skills_terms (bot_id,slug,term) VALUES (?,?,?)");
      for (const term of terms(`${slug} ${input.title} ${input.description}`)) insert.run(botId, slug, term);
    })();
    this.db.appendAuditEvent({ eventType: "skill.upserted", actor: "agent", payload: { botId, slug, version: this.get(slug, botId)!.version } });
    return this.get(slug, botId)!;
  }
  update(slug: string, patch: { status?: SkillRecord["status"]; title?: string; description?: string;
    markdown?: string; kind?: SkillRecord["kind"]; entryScript?: string | null; scriptContent?: string | null }, botId = DEFAULT_BOT_ID): SkillRecord {
    const existing = this.read(slug, botId);
    return this.upsert({ ...existing.skill, ...patch, slug, botId, markdown: patch.markdown ?? existing.markdown });
  }
  searchRelevantSkills(query: string, limit = 3, botId = DEFAULT_BOT_ID): Pick<SkillRecord, "slug" | "title" | "description">[] {
    const queryTerms = terms(query).slice(0, 24);
    if (!queryTerms.length) return [];
    const safeLimit = Math.min(20, Math.max(1, limit));
    return this.db.raw.query<Pick<SkillRecord, "slug" | "title" | "description">, Array<string | number>>(
      `SELECT s.slug,s.title,s.description FROM skills_index s JOIN skills_terms t ON t.bot_id=s.bot_id AND t.slug=s.slug
       WHERE s.bot_id=? AND s.status='active' AND t.term IN (${queryTerms.map(() => "?").join(",")})
       GROUP BY s.slug
       ORDER BY COUNT(DISTINCT t.term) DESC, (s.helpful_count - s.unhelpful_count) DESC, s.used_count DESC, s.updated_at DESC
       LIMIT ?`)
      .all(botId, ...queryTerms, safeLimit);
  }

  /**
   * Builds a compact Skill Catalog ranked by helpfulness and usage.
   * For <= 30 active skills, exposes the full active catalog so natural phrasing never misses a skill due to 2-gram keyword mismatch.
   */
  buildSkillCatalog(query: string, botId = DEFAULT_BOT_ID): {
    skills: Pick<SkillRecord, "slug" | "title" | "description">[];
    totalActive: number;
    mode: "full_catalog" | "ranked_subset";
  } {
    const active = this.db.raw.query<RawSkill, [string]>(
      `SELECT * FROM skills_index WHERE bot_id=? AND status='active'
       ORDER BY (helpful_count - unhelpful_count) DESC, used_count DESC, updated_at DESC`
    ).all(botId).map((r) => this.map(r));
    if (active.length === 0) return { skills: [], totalActive: 0, mode: "full_catalog" };
    if (active.length <= 30) {
      return {
        skills: active.map(({ slug, title, description }) => ({ slug, title, description })),
        totalActive: active.length,
        mode: "full_catalog",
      };
    }
    const matched = this.searchRelevantSkills(query, 8, botId);
    const seen = new Set(matched.map((s) => s.slug));
    const combined = [...matched];
    for (const s of active) {
      if (combined.length >= 15) break;
      if (!seen.has(s.slug)) {
        seen.add(s.slug);
        combined.push({ slug: s.slug, title: s.title, description: s.description });
      }
    }
    return { skills: combined, totalActive: active.length, mode: "ranked_subset" };
  }
  load(slug: string, turnKey: string, botId = DEFAULT_BOT_ID) {
    const result = this.read(slug, botId), now = new Date().toISOString();
    this.db.raw.query("UPDATE skills_index SET used_count=used_count+1,last_used_at=? WHERE bot_id=? AND slug=?").run(now, botId, slug);
    const set = this.used.get(turnKey) ?? new Set<string>(); set.add(slug); this.used.set(turnKey, set);
    return { ...result, skill: this.get(slug, botId)! };
  }
  consumeUsed(turnKey: string): string[] { const used = [...this.used.get(turnKey) ?? []]; this.used.delete(turnKey); return used; }
  createTools(): ToolHandler[] {
    const common = { defaultPermission: "auto_allow" as const, egressTarget: "local" as const, resultDataClass: "personal" as const };
    const botFor = (sessionId: string) => this.db.getSession(sessionId)?.botId ?? DEFAULT_BOT_ID;
    return [
      { descriptor: { ...common, name: "skill_search", description: "查找相关本地技能。", sideEffect: false,
        parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } },
        execute: async (args, ctx) => ({ output: { skills: this.searchRelevantSkills(String(args.query), 3, botFor(ctx.sessionId)) } }) },
      { descriptor: { ...common, name: "skill_load", description: "读取技能全文并记录使用。", sideEffect: false,
        parameters: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"], additionalProperties: false } },
        execute: async (args, ctx) => ({ output: this.load(String(args.slug), ctx.sessionId, botFor(ctx.sessionId)) }) },
      { descriptor: { ...common, name: "skill_upsert", description: "整篇重写技能并保留旧版快照。", sideEffect: true,
        parameters: { type: "object", properties: { slug: { type: "string" }, title: { type: "string" },
          description: { type: "string" }, markdown: { type: "string" }, kind: { type: "string" },
          entryScript: { type: "string" }, scriptContent: { type: "string" } },
        required: ["slug", "title", "description", "markdown"], additionalProperties: false } },
        execute: async (args, ctx) => ({ output: { skill: this.upsert({
          ...(args as Parameters<SkillStore["upsert"]>[0]), botId: botFor(ctx.sessionId) }) } }) },
      { descriptor: { ...common, name: "skill_run_script", description: "在沙箱中运行技能脚本。", sideEffect: true,
        parameters: { type: "object", properties: { slug: { type: "string" }, args: { type: "array", items: { type: "string" } } },
          required: ["slug"], additionalProperties: false } },
        execute: async (args, ctx) => {
          const botId = botFor(ctx.sessionId);
          const skill = this.read(String(args.slug), botId).skill;
          if (skill.status !== "active" || !skill.entryScript) throw new Error("Active script skill required.");
          const probe = await this.sandbox.probe();
          if (!probe.passed) throw new Error(`Sandbox unavailable: ${probe.reason}`);
          const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-skill-"));
          try {
            fs.copyFileSync(this.file(skill.slug, skill.entryScript, botId), path.join(tempDir, skill.entryScript));
            fs.copyFileSync(this.file(skill.slug, "SKILL.md", botId), path.join(tempDir, "SKILL.md"));
            return { output: await this.sandbox.run({ profile: "coding_workspace", command: process.execPath,
              args: ["run", path.join(tempDir, skill.entryScript), ...(Array.isArray(args.args) ? args.args.map(String) : [])],
              cwd: tempDir, allowedWorkDirs: [tempDir], allowNetwork: false, timeoutMs: 30_000 }) };
          } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
        } },
    ];
  }
}
