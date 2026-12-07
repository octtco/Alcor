import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BOT_ID } from "../types.ts";
import type {
  AuditActor,
  BotRecord,
  AuditEventRecord,
  MessageRecord,
  MessageRole,
  MessageStatus,
  ModelRoleSlot,
  SessionKind,
  SessionRecord,
  SessionStatus,
  StoredDataClass,
  TurnOutcomeSignal,
  TurnTraceRecord,
  WakeTraceRecord,
} from "../types.ts";
import { runVacuumBackup } from "./backup.ts";

export interface KernelDatabaseOptions {
  dataDir: string;
  migrationsDir: string;
  maxBackups?: number;
}

export interface SessionCompaction {
  sessionId: string;
  summaryText: string;
  cutoffMessageId: string;
  dataClass: StoredDataClass;
  tokensBefore: number;
  tokensAfter: number;
  updatedAt: string;
}

interface RawBotRow {
  id: string;
  name: string;
  bio: string;
  color_key: string;
  status: BotRecord["status"];
  is_default: number;
  created_at: string;
  updated_at: string;
}

type BotProfile = { name: string; bio?: string; colorKey?: string };

const botColors = new Set(["terracotta", "cobalt", "misty-indigo", "smoked-iris", "plum", "espresso", "graphite", "ink"]);

export function validateBotId(id: string): void {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error("Invalid bot ID.");
}

function botProfile(input: BotProfile) {
  const { name, bio = "", colorKey = "terracotta" } = input;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 60) throw new Error("Invalid bot name.");
  if (typeof bio !== "string" || bio.length > 240) throw new Error("Invalid bot bio.");
  if (!botColors.has(colorKey)) throw new Error("Invalid bot color key.");
  return { name: name.trim(), bio, colorKey };
}

function mapBot(row: RawBotRow): BotRecord {
  return { id: row.id, name: row.name, bio: row.bio, colorKey: row.color_key, status: row.status,
    isDefault: row.is_default === 1, createdAt: row.created_at, updatedAt: row.updated_at };
}

interface RawSessionRow {
  id: string;
  bot_id: string;
  kind: SessionKind;
  title: string;
  status: SessionStatus;
  channel: string;
  data_class: StoredDataClass;
  revision: number;
  task_spec_json: string | null;
  locked_slot: ModelRoleSlot | null;
  locked_provider: string | null;
  locked_model: string | null;
  space_id: string | null;
  is_primary: number;
  tool_clear_cutoff_message_id?: string | null;
  last_model_call_at?: string | null;
  created_at: string;
  updated_at: string;
}

interface RawMessageRow {
  id: string;
  session_id: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  data_class: StoredDataClass;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

interface RawAuditRow {
  id: number;
  event_type: string;
  session_id: string | null;
  actor: AuditActor;
  data_class: StoredDataClass;
  payload_json: string;
  created_at: string;
}

interface RawTurnTraceRow {
  id: string; session_id: string | null; message_id: string | null; role_slot: ModelRoleSlot;
  provider: string; model: string; identity_hashes_json: string; recalled_memory_ids_json: string;
  query_preview: string | null; data_class: StoredDataClass; input_tokens: number;
  cached_tokens: number; output_tokens: number; cost_usd: number; latency_ms: number;
  outcome_signal: TurnOutcomeSignal; metadata_json: string; created_at: string;
}

interface RawWakeTraceRow {
  id: string; wake_kind: WakeTraceRecord["wakeKind"]; decision: WakeTraceRecord["decision"];
  channel_topic: string | null; backoff_level: number; seed_refs_json: string;
  reason: string | null; output_ref: string | null; cost_usd: number; created_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseStringArray(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Cohesive SQLite storage & migration kernel:
 * - Owns the single SQLite WAL connection and numbered incremental migrations.
 * - Exposes typed repositories for sessions, messages, append-only audit_events, and system_state.
 * - Delegates backup/restore policy to `BackupService`.
 */
export class KernelDatabase {
  public readonly dataDir: string;
  public readonly dbPath: string;
  public readonly backupsDir: string;
  public readonly migrationsDir: string;
  private readonly maxBackups: number;
  private _db: Database;

  constructor(options: KernelDatabaseOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.migrationsDir = path.resolve(options.migrationsDir);
    this.dbPath = path.join(this.dataDir, "assistant.sqlite");
    this.backupsDir = path.join(this.dataDir, "backups");
    this.maxBackups = Math.max(1, options.maxBackups ?? 10);

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupsDir, { recursive: true });

    this._db = this.openHandle();
    this.applyMigrations();
  }

  public get raw(): Database {
    return this._db;
  }

  private openHandle(): Database {
    const db = new Database(this.dbPath, { create: true });
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA synchronous = NORMAL;");
    return db;
  }

  public close(): void {
    this._db.close();
  }

  /**
   * Atomically replaces the underlying SQLite file from a pre-verified source file
   * and reopens the handle + runs pending migrations. Called by BackupService.
   */
  public replaceDatabaseFile(verifiedSourcePath: string): void {
    this._db.close();
    const tempTarget = `${this.dbPath}.restoring`;
    try {
      fs.copyFileSync(verifiedSourcePath, tempTarget);
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${this.dbPath}${suffix}`;
        if (fs.existsSync(sidecar)) {
          fs.unlinkSync(sidecar);
        }
      }
      fs.renameSync(tempTarget, this.dbPath);
    } finally {
      if (fs.existsSync(tempTarget)) {
        try {
          fs.unlinkSync(tempTarget);
        } catch {
          // Ignore cleanup failure
        }
      }
    }
    this._db = this.openHandle();
    this.applyMigrations();
  }

  public getAppliedMigrations(): Array<{ version: number; filename: string; appliedAt: string }> {
    const rows = this._db
      .query<{ version: number; filename: string; applied_at: string }, []>(
        "SELECT version, filename, applied_at FROM schema_migrations ORDER BY version ASC"
      )
      .all();
    return rows.map((r) => ({
      version: r.version,
      filename: r.filename,
      appliedAt: r.applied_at,
    }));
  }

  private applyMigrations(): void {
    this._db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    if (!fs.existsSync(this.migrationsDir)) {
      throw new Error(`Migrations directory not found: ${this.migrationsDir}`);
    }

    const migrationFiles = fs
      .readdirSync(this.migrationsDir)
      .filter((f) => /^\d+_.+\.sql$/.test(f))
      .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]));

    const appliedRows = this._db
      .query<{ version: number }, []>("SELECT version FROM schema_migrations")
      .all();
    const appliedSet = new Set(appliedRows.map((r) => r.version));

    const pending = migrationFiles
      .map((filename) => ({
        version: Number(filename.split("_")[0]),
        filename,
        fullPath: path.join(this.migrationsDir, filename),
      }))
      .filter((m) => !appliedSet.has(m.version));

    if (pending.length === 0) {
      return;
    }

    // Automatic consistent backup before upgrading an existing schema
    if (appliedSet.size > 0) {
      runVacuumBackup(this._db, this.backupsDir, `pre-migration-v${pending[0]!.version}`, this.maxBackups);
    }

    for (const migration of pending) {
      const sql = fs.readFileSync(migration.fullPath, "utf8");
      const rebuildsTables = migration.version === 7 || migration.version === 12;
      if (rebuildsTables) this._db.exec("PRAGMA foreign_keys = OFF;");
      const runMigration = this._db.transaction(() => {
        this._db.exec(sql);
        this._db
          .query("INSERT INTO schema_migrations (version, filename, applied_at) VALUES (?, ?, ?)")
          .run(migration.version, migration.filename, nowIso());
        if (this._db.query("PRAGMA foreign_key_check").all().length)
          throw new Error(`Migration ${migration.version} foreign key check failed.`);
      });
      try { runMigration(); }
      finally { if (rebuildsTables) this._db.exec("PRAGMA foreign_keys = ON;"); }
    }
  }

  // --- Operational System State ---

  public getState(key: string): string | null {
    const row = this._db
      .query<{ value: string }, [string]>("SELECT value FROM system_state WHERE key = ?")
      .get(key);
    return row?.value ?? null;
  }

  public setState(key: string, value: string): void {
    this._db
      .query(
        `INSERT INTO system_state (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, nowIso());
  }

  public clearRestorePause(): void {
    this.setState("restore_paused", "false");
    this.setState("restore_paused_reason", "");
    this.appendAuditEvent({
      eventType: "system.restore_pause_cleared",
      actor: "user",
      dataClass: "public",
      payload: {},
    });
  }

  public listBots(includeArchived = false): BotRecord[] {
    return this._db.query<RawBotRow, []>(
      `SELECT * FROM bots ${includeArchived ? "" : "WHERE status = 'active'"} ORDER BY is_default DESC, created_at ASC, id ASC`
    ).all().map(mapBot);
  }

  public getBot(botId: string): BotRecord | null {
    const row = this._db.query<RawBotRow, [string]>("SELECT * FROM bots WHERE id = ?").get(botId);
    return row ? mapBot(row) : null;
  }

  public assertActiveBot(botId = DEFAULT_BOT_ID): BotRecord {
    const bot = this.getBot(botId);
    if (bot?.status !== "active") throw new Error(`Bot not found: ${botId}`);
    return bot;
  }

  public createBot(input: BotProfile & { id?: string }): BotRecord {
    const id = input.id ?? `bot_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    validateBotId(id);
    const { name, bio, colorKey } = botProfile(input);
    const now = nowIso();
    return this._db.transaction(() => {
      this._db.query("INSERT INTO bots (id, name, bio, color_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, name, bio, colorKey, now, now);
      const session = this.getOrCreatePrimaryBotSession(id);
      this.appendAuditEvent({ eventType: "bot.created", sessionId: session.id, actor: "user", payload: { botId: id } });
      return this.getBot(id)!;
    }).immediate();
  }

  public updateBot(botId: string, patch: Partial<BotProfile>): BotRecord {
    const existing = this.assertActiveBot(botId);
    const { name, bio, colorKey } = botProfile({ ...existing, ...patch });
    this._db.query("UPDATE bots SET name = ?, bio = ?, color_key = ?, updated_at = ? WHERE id = ?")
      .run(name, bio, colorKey, nowIso(), botId);
    return this.getBot(botId)!;
  }

  public archiveBot(botId: string): BotRecord {
    if (botId === DEFAULT_BOT_ID) throw new Error("Default primary bot cannot be archived.");
    return this._db.transaction(() => {
      this.assertActiveBot(botId);
      this._db.query("UPDATE bots SET status = 'archived', updated_at = ? WHERE id = ?").run(nowIso(), botId);
      this.appendAuditEvent({ eventType: "bot.archived", actor: "user", payload: { botId } });
      return this.getBot(botId)!;
    }).immediate();
  }

  // --- Sessions Repository ---

  public createSession(params: {
    id?: string;
    kind?: SessionKind;
    title?: string;
    channel?: string;
    dataClass?: StoredDataClass;
    taskSpecJson?: string | null;
    botId?: string;
  } = {}): SessionRecord {
    const botId = params.botId ?? DEFAULT_BOT_ID;
    this.assertActiveBot(botId);
    const now = nowIso();
    const record: SessionRecord = {
      id: params.id ?? `sess_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      botId,
      kind: params.kind ?? "bot",
      title: params.title?.trim() || "新对话",
      status: "active",
      channel: params.channel ?? "web",
      dataClass: params.dataClass ?? "personal",
      revision: 1,
      taskSpecJson: params.taskSpecJson ?? null,
      lockedSlot: null,
      lockedProvider: null,
      lockedModel: null,
      spaceId: null,
      isPrimary: false,
      createdAt: now,
      updatedAt: now,
    };

    this._db
      .query(
        `INSERT INTO sessions (id, bot_id, kind, title, status, channel, data_class, revision, task_spec_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.botId,
        record.kind,
        record.title,
        record.status,
        record.channel,
        record.dataClass,
        record.revision,
        record.taskSpecJson,
        record.createdAt,
        record.updatedAt
      );

    return record;
  }

  public getSession(sessionId: string): SessionRecord | null {
    const row = this._db
      .query<RawSessionRow, [string]>("SELECT * FROM sessions WHERE id = ?")
      .get(sessionId);
    return row ? this.mapSession(row) : null;
  }

  public listSessions(kind?: SessionKind, options: { includeSideChats?: boolean; botId?: string } = {}): SessionRecord[] {
    const conditions: string[] = [], args: string[] = [];
    if (kind) { conditions.push("kind = ?"); args.push(kind); }
    if (kind === "bot" && !options.includeSideChats) conditions.push("channel != 'web_sidechat'");
    if (options.botId !== undefined) { conditions.push("bot_id = ?"); args.push(options.botId); }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return this._db.query<RawSessionRow, string[]>(`SELECT * FROM sessions ${where} ORDER BY updated_at DESC`)
      .all(...args).map((row) => this.mapSession(row));
  }

  public getOrCreatePrimaryBotSession(botId = DEFAULT_BOT_ID): SessionRecord {
    return this._db.transaction(() => {
      this.assertActiveBot(botId);
      const primary = this._db.query<RawSessionRow, [string]>(
        "SELECT * FROM sessions WHERE kind = 'bot' AND bot_id = ? AND is_primary = 1 AND channel != 'web_sidechat' LIMIT 1"
      ).get(botId);
      if (primary) return this.mapSession(primary);
      const existing = this._db.query<RawSessionRow, [string]>(
        "SELECT * FROM sessions WHERE kind = 'bot' AND bot_id = ? AND channel = 'web' ORDER BY created_at ASC LIMIT 1"
      ).get(botId);
      const session = existing ? this.mapSession(existing) : this.createSession({ botId, title: "日常对话", channel: "web" });
      this._db.query("UPDATE sessions SET is_primary = 1 WHERE id = ?").run(session.id);
      return { ...session, isPrimary: true };
    }).immediate();
  }

  public updateSessionLockMetadata(sessionId: string, lock: {
    lockedSlot: ModelRoleSlot | null;
    lockedProvider: string | null;
    lockedModel: string | null;
    spaceId?: string | null;
  }): SessionRecord {
    if (lock.spaceId != null && !this._db.query(
      "SELECT 1 FROM spaces sp JOIN sessions s ON s.bot_id = sp.bot_id WHERE sp.id = ? AND s.id = ?"
    ).get(lock.spaceId, sessionId)) throw new Error("Space not found for session.");
    this._db.query(
      `UPDATE sessions SET locked_slot = ?, locked_provider = ?, locked_model = ?,
       space_id = COALESCE(?, space_id), revision = revision + 1, updated_at = ? WHERE id = ?`
    ).run(lock.lockedSlot, lock.lockedProvider, lock.lockedModel, lock.spaceId ?? null, nowIso(), sessionId);
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return session;
  }

  public lockSessionModel(
    sessionId: string,
    slot: ModelRoleSlot,
    provider: string,
    model: string,
    options: { forceRebind?: boolean } = {}
  ): SessionRecord {
    return this._db.transaction(() => {
      const current = this.getSession(sessionId);
      if (!current) throw new Error(`Session not found: ${sessionId}`);
      if (!options.forceRebind && current.lockedProvider && (current.lockedSlot !== slot || current.lockedProvider !== provider || current.lockedModel !== model)) {
        throw new Error(`Session ${sessionId} is locked to ${current.lockedSlot}/${current.lockedProvider}/${current.lockedModel}.`);
      }
      if (current.lockedProvider && current.lockedSlot === slot && current.lockedProvider === provider && current.lockedModel === model) {
        return current;
      }
      return this.updateSessionLockMetadata(sessionId, {
        lockedSlot: slot,
        lockedProvider: provider,
        lockedModel: model,
        spaceId: current.spaceId,
      });
    }).immediate();
  }

  public updateSessionTitle(sessionId: string, title: string): void {
    this._db
      .query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
      .run(title.trim().slice(0, 80), nowIso(), sessionId);
  }

  public updateSessionStatus(sessionId: string, status: SessionStatus): void {
    this._db
      .query("UPDATE sessions SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?")
      .run(status, nowIso(), sessionId);
  }

  public touchSession(sessionId: string): void {
    this._db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(nowIso(), sessionId);
  }

  private mapSession(row: RawSessionRow): SessionRecord {
    return {
      id: row.id,
      botId: row.bot_id,
      kind: row.kind,
      title: row.title,
      status: row.status,
      channel: row.channel,
      dataClass: row.data_class,
      revision: row.revision,
      taskSpecJson: row.task_spec_json,
      lockedSlot: row.locked_slot,
      lockedProvider: row.locked_provider,
      lockedModel: row.locked_model,
      spaceId: row.space_id,
      isPrimary: row.is_primary === 1,
      toolClearCutoffMessageId: row.tool_clear_cutoff_message_id ?? null,
      lastModelCallAt: row.last_model_call_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public updateSessionToolClearState(
    sessionId: string,
    patch: { cutoffMessageId?: string | null; lastModelCallAt?: string }
  ): void {
    const sets: string[] = [];
    const params: Array<string | null> = [];
    if (patch.cutoffMessageId !== undefined) {
      sets.push("tool_clear_cutoff_message_id = ?");
      params.push(patch.cutoffMessageId);
    }
    if (patch.lastModelCallAt !== undefined) {
      sets.push("last_model_call_at = ?");
      params.push(patch.lastModelCallAt);
    }
    if (!sets.length) return;
    params.push(sessionId);
    this.raw.query(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`).run(...params);
  }

  // --- Messages Repository ---

  public insertMessage(params: {
    id?: string;
    sessionId: string;
    role: MessageRole;
    content: string;
    status: MessageStatus;
    dataClass?: StoredDataClass;
    metadata?: Record<string, unknown>;
  }): MessageRecord {
    const now = nowIso();
    const record: MessageRecord = {
      id: params.id ?? `msg_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      sessionId: params.sessionId,
      role: params.role,
      content: params.content,
      status: params.status,
      dataClass: params.dataClass ?? "personal",
      metadata: params.metadata ?? {},
      createdAt: now,
      updatedAt: now,
    };

    this._db
      .query(
        `INSERT INTO messages (id, session_id, role, content, status, data_class, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.sessionId,
        record.role,
        record.content,
        record.status,
        record.dataClass,
        JSON.stringify(record.metadata),
        record.createdAt,
        record.updatedAt
      );
    this.touchSession(record.sessionId);
    return record;
  }

  public updateMessage(
    messageId: string,
    patch: { content?: string; status?: MessageStatus; dataClass?: StoredDataClass; metadata?: Record<string, unknown> }
  ): MessageRecord {
    const existing = this.getMessage(messageId);
    if (!existing) {
      throw new Error(`Message not found: ${messageId}`);
    }
    const nextContent = patch.content ?? existing.content;
    const nextStatus = patch.status ?? existing.status;
    const nextDataClass = patch.dataClass ?? existing.dataClass;
    const nextMetadata = patch.metadata ? { ...existing.metadata, ...patch.metadata } : existing.metadata;
    const now = nowIso();

    this._db
      .query("UPDATE messages SET content = ?, status = ?, data_class = ?, metadata_json = ?, updated_at = ? WHERE id = ?")
      .run(nextContent, nextStatus, nextDataClass, JSON.stringify(nextMetadata), now, messageId);
    this.touchSession(existing.sessionId);

    return {
      ...existing,
      content: nextContent,
      status: nextStatus,
      dataClass: nextDataClass,
      metadata: nextMetadata,
      updatedAt: now,
    };
  }

  public getMessage(messageId: string): MessageRecord | null {
    const row = this._db
      .query<RawMessageRow, [string]>("SELECT * FROM messages WHERE id = ?")
      .get(messageId);
    return row ? this.mapMessage(row) : null;
  }

  public listMessages(sessionId: string): MessageRecord[] {
    const rows = this._db
      .query<RawMessageRow, [string]>(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC"
      )
      .all(sessionId);
    return rows.map((r) => this.mapMessage(r));
  }

  public getSessionCompaction(sessionId: string): SessionCompaction | null {
    return this._db.query<SessionCompaction, [string]>(
      `SELECT session_id AS sessionId, summary_text AS summaryText, cutoff_message_id AS cutoffMessageId,
        data_class AS dataClass, tokens_before AS tokensBefore, tokens_after AS tokensAfter, updated_at AS updatedAt
       FROM session_compactions WHERE session_id = ?`
    ).get(sessionId);
  }

  public upsertSessionCompaction(checkpoint: Omit<SessionCompaction, "updatedAt">): void {
    this._db.query(
      `INSERT INTO session_compactions
        (session_id, summary_text, cutoff_message_id, data_class, tokens_before, tokens_after, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET summary_text = excluded.summary_text,
        cutoff_message_id = excluded.cutoff_message_id, data_class = excluded.data_class,
        tokens_before = excluded.tokens_before, tokens_after = excluded.tokens_after, updated_at = excluded.updated_at`
    ).run(checkpoint.sessionId, checkpoint.summaryText, checkpoint.cutoffMessageId, checkpoint.dataClass,
      checkpoint.tokensBefore, checkpoint.tokensAfter, nowIso());
  }

  public deleteSessionCompaction(sessionId: string): void {
    this._db.query("DELETE FROM session_compactions WHERE session_id = ?").run(sessionId);
  }

  private mapMessage(row: RawMessageRow): MessageRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role,
      content: row.content,
      status: row.status,
      dataClass: row.data_class,
      metadata: parseJsonSafe(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // --- Append-only Audit Events Repository ---

  public appendAuditEvent(params: {
    eventType: string;
    sessionId?: string | null;
    actor: AuditActor;
    dataClass?: StoredDataClass;
    payload?: Record<string, unknown>;
  }): AuditEventRecord {
    const now = nowIso();
    const dataClass = params.dataClass ?? "public";
    const payload = params.payload ?? {};
    const res = this._db
      .query(
        `INSERT INTO audit_events (event_type, session_id, actor, data_class, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(params.eventType, params.sessionId ?? null, params.actor, dataClass, JSON.stringify(payload), now);

    return {
      id: Number(res.lastInsertRowid),
      eventType: params.eventType,
      sessionId: params.sessionId ?? null,
      actor: params.actor,
      dataClass,
      payload,
      createdAt: now,
    };
  }

  public listAuditEvents(limit = 50, botId?: string): AuditEventRecord[] {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);
    const rows = this._db
      .query<RawAuditRow, (string | number)[]>(`SELECT a.* FROM audit_events a
        ${botId === undefined ? "" : "LEFT JOIN sessions s ON s.id=a.session_id WHERE COALESCE(s.bot_id, json_extract(a.payload_json, '$.botId'), ?) = ?"}
        ORDER BY a.id DESC LIMIT ?`)
      .all(...(botId === undefined ? [] : [DEFAULT_BOT_ID, botId]), safeLimit);
    return rows.map((r) => ({
      id: r.id,
      eventType: r.event_type,
      sessionId: r.session_id,
      actor: r.actor,
      dataClass: r.data_class,
      payload: parseJsonSafe(r.payload_json),
      createdAt: r.created_at,
    }));
  }

  public insertTurnTrace(params: Omit<TurnTraceRecord, "id" | "createdAt"> & { id?: string }): TurnTraceRecord {
    const trace: TurnTraceRecord = { ...params, id: params.id ?? `turn_${crypto.randomUUID()}`, createdAt: nowIso() };
    this._db.query(
      `INSERT INTO turn_traces (id, session_id, message_id, role_slot, provider, model, identity_hashes_json,
       recalled_memory_ids_json, query_preview, data_class, input_tokens, cached_tokens, output_tokens,
       cost_usd, latency_ms, outcome_signal, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(trace.id, trace.sessionId, trace.messageId, trace.roleSlot, trace.provider, trace.model,
      JSON.stringify(trace.identityHashes), JSON.stringify(trace.recalledMemoryIds), trace.queryPreview,
      trace.dataClass, trace.inputTokens, trace.cachedTokens, trace.outputTokens, trace.costUsd,
      trace.latencyMs, trace.outcomeSignal, JSON.stringify(trace.metadata), trace.createdAt);
    return trace;
  }

  public mergeTurnTraceStepMetadata(messageId: string, stepIndex: number, metadata: Record<string, unknown>): void {
    this._db.query(
      `UPDATE turn_traces SET metadata_json = json_patch(metadata_json, ?)
       WHERE id = (SELECT id FROM turn_traces WHERE message_id = ?
         AND json_extract(metadata_json, '$.stepIndex') = ? ORDER BY rowid DESC LIMIT 1)`
    ).run(JSON.stringify(metadata), messageId, stepIndex);
  }

  public updateTurnTraceSignal(id: string, outcomeSignal: TurnOutcomeSignal): void {
    this._db.query("UPDATE turn_traces SET outcome_signal = ? WHERE id = ?").run(outcomeSignal, id);
  }

  public listTurnTraces(limit = 50, sessionId?: string, botId?: string): TurnTraceRecord[] {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);
    const rows = this._db.query<RawTurnTraceRow, (string | number)[]>(`
      SELECT t.* FROM turn_traces t ${botId === undefined ? "" : "LEFT JOIN sessions s ON s.id=t.session_id"}
      WHERE 1=1 ${sessionId ? "AND t.session_id=?" : ""}
      ${botId === undefined ? "" : "AND COALESCE(s.bot_id, ?) = ?"}
      ORDER BY t.created_at DESC, t.rowid DESC LIMIT ?`
    ).all(...(sessionId ? [sessionId] : []), ...(botId === undefined ? [] : [DEFAULT_BOT_ID, botId]), safeLimit);
    return rows.map((row) => ({
      id: row.id, sessionId: row.session_id, messageId: row.message_id, roleSlot: row.role_slot,
      provider: row.provider, model: row.model, identityHashes: Object.fromEntries(
        Object.entries(parseJsonSafe(row.identity_hashes_json)).filter((entry): entry is [string, string] => typeof entry[1] === "string")
      ), recalledMemoryIds: parseStringArray(row.recalled_memory_ids_json), queryPreview: row.query_preview,
      dataClass: row.data_class, inputTokens: row.input_tokens, cachedTokens: row.cached_tokens,
      outputTokens: row.output_tokens, costUsd: row.cost_usd, latencyMs: row.latency_ms,
      outcomeSignal: row.outcome_signal, metadata: parseJsonSafe(row.metadata_json), createdAt: row.created_at,
    }));
  }

  public insertWakeTrace(params: Omit<WakeTraceRecord, "id" | "createdAt"> & { id?: string }, botId = DEFAULT_BOT_ID): WakeTraceRecord {
    const trace: WakeTraceRecord = { ...params, id: params.id ?? `wake_${crypto.randomUUID()}`, createdAt: nowIso() };
    this._db.query(
      `INSERT INTO wake_traces (id, bot_id, wake_kind, decision, channel_topic, backoff_level, seed_refs_json,
       reason, output_ref, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(trace.id, botId, trace.wakeKind, trace.decision, trace.channelTopic, trace.backoffLevel,
      JSON.stringify(trace.seedRefs), trace.reason, trace.outputRef, trace.costUsd, trace.createdAt);
    return trace;
  }

  public listWakeTraces(limit = 50, botId?: string): WakeTraceRecord[] {
    const rows = this._db.query<RawWakeTraceRow, (string | number)[]>(
      `SELECT * FROM wake_traces ${botId === undefined ? "" : "WHERE bot_id=?"} ORDER BY created_at DESC, rowid DESC LIMIT ?`
    ).all(...(botId === undefined ? [] : [botId]), Math.min(Math.max(1, Math.floor(limit)), 500));
    return rows.map((row) => ({
      id: row.id, wakeKind: row.wake_kind, decision: row.decision, channelTopic: row.channel_topic,
      backoffLevel: row.backoff_level, seedRefs: parseStringArray(row.seed_refs_json),
      reason: row.reason, outputRef: row.output_ref, costUsd: row.cost_usd, createdAt: row.created_at,
    }));
  }
}
