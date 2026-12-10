import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BOT_ID } from "../types.ts";
import type {
  AuditActor,
  AuditEventRecord,
  MessageRecord,
  MessageRole,
  MessageStatus,
  ModelRoleSlot,
  PermissionMode,
  SessionKind,
  SessionRecord,
  SessionStatus,
  StoredDataClass,
  TurnOutcomeSignal,
  TurnTraceRecord,
} from "../types.ts";
import { runVacuumBackup, verifyBackupFile } from "./backup.ts";

export interface KernelDatabaseOptions {
  dataDir: string;
  migrationsDir: string;
  maxBackups?: number;
}

export interface SessionCompaction {
  sessionId: string;
  cutoffMessageId: string;
  summaryText: string;
  dataClass: StoredDataClass;
  tokensBefore: number;
  tokensAfter: number;
  updatedAt: string;
}

export interface StoredPermissionRule {
  toolName: string;
  mode: PermissionMode;
  scope: Record<string, unknown>;
  enabled: boolean;
  updatedAt: string;
}

export interface LegacyMigrationReport {
  coldBackupPath: string;
  migratedSessions: number;
  migratedMessages: number;
  migratedMemories: number;
  migratedCorrections: number;
}

interface PersistedStateFile {
  kv: Record<string, string>;
  permissionRules: Record<string, StoredPermissionRule>;
  migrations: Array<{ version: number; name: string; appliedAt: string }>;
}

interface RawSessionRow {
  id: string;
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
  is_primary: number;
  tool_clear_cutoff_message_id: string | null;
  last_model_call_at: string | null;
  compaction_json: string | null;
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

interface RawTurnTraceRow {
  id: string;
  session_id: string | null;
  message_id: string | null;
  role_slot: ModelRoleSlot;
  provider: string;
  model: string;
  identity_hashes_json: string;
  recalled_memory_ids_json: string;
  query_preview: string | null;
  data_class: StoredDataClass;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms: number;
  outcome_signal: TurnOutcomeSignal;
  metadata_json: string;
  created_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

function listTables(db: Database): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}

function hasColumn(db: Database, table: string, column: string): boolean {
  return db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

/**
 * Minimal 6-table SQLite runtime layer (`sessions`, `messages`, `side_chats`,
 * `approvals_executions`, `budget_ledger`, `turn_traces`) + atomic `state.json`
 * + append-only `audit.jsonl` + automatic cold-backup migration from legacy multi-table DBs.
 */
export class KernelDatabase {
  public readonly dataDir: string;
  public readonly dbPath: string;
  public readonly backupsDir: string;
  public readonly statePath: string;
  public readonly auditPath: string;
  public readonly migrationsDir: string;
  public readonly maxBackups: number;
  public readonly legacyMigrationReport: LegacyMigrationReport | null;
  private db: Database;
  private state: PersistedStateFile;
  private auditSeq = 0;

  constructor(options: KernelDatabaseOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.dbPath = path.join(this.dataDir, "assistant.sqlite");
    this.backupsDir = path.join(this.dataDir, "backups");
    this.statePath = path.join(this.dataDir, "state.json");
    this.auditPath = path.join(this.dataDir, "audit.jsonl");
    this.migrationsDir = path.resolve(options.migrationsDir);
    this.maxBackups = options.maxBackups ?? 10;

    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.backupsDir, { recursive: true, mode: 0o700 });

    this.state = this.loadStateFile();
    this.legacyMigrationReport = this.migrateLegacyDatabaseIfNeeded();
    this.db = this.openConnection();
    this.applyMigrations();
  }

  public get raw(): Database {
    return this.db;
  }

  private openConnection(): Database {
    const conn = new Database(this.dbPath, { create: true });
    conn.exec("PRAGMA journal_mode = WAL;");
    conn.exec("PRAGMA synchronous = NORMAL;");
    conn.exec("PRAGMA busy_timeout = 5000;");
    conn.exec("PRAGMA foreign_keys = ON;");
    return conn;
  }

  private loadStateFile(): PersistedStateFile {
    if (fs.existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<PersistedStateFile>;
        return {
          kv: parsed.kv && typeof parsed.kv === "object" ? { ...parsed.kv } : {},
          permissionRules: parsed.permissionRules && typeof parsed.permissionRules === "object" ? { ...parsed.permissionRules } : {},
          migrations: Array.isArray(parsed.migrations) ? [...parsed.migrations] : [],
        };
      } catch {
        // Recover with clean defaults if state.json was truncated.
      }
    }
    return { kv: {}, permissionRules: {}, migrations: [] };
  }

  private saveStateFile(): void {
    atomicWriteJson(this.statePath, this.state);
  }

  /**
   * Detects a pre-refactor multi-table DB, creates a verified VACUUM INTO cold backup,
   * exports memories/corrections for FileMemory and identity revisions to disk,
   * and atomically migrates the 6 core runtime tables with zero data loss.
   */
  private migrateLegacyDatabaseIfNeeded(): LegacyMigrationReport | null {
    if (!fs.existsSync(this.dbPath)) return null;
    const probe = new Database(this.dbPath, { readonly: true });
    let tables: string[];
    try {
      tables = listTables(probe);
    } finally {
      probe.close();
    }

    if (tables.length === 0) return null;
    const isLegacy = !tables.includes("approvals_executions") || tables.includes("memories") || tables.includes("schema_migrations");
    if (!isLegacy) return null;

    // Step 1: Verified cold backup before mutating anything
    const legacy = new Database(this.dbPath);
    legacy.exec("PRAGMA busy_timeout = 5000;");
    let coldBackupPath: string;
    try {
      const backupInfo = runVacuumBackup(legacy, this.backupsDir, "pre-v2-core-cold", Math.max(this.maxBackups, 20));
      coldBackupPath = backupInfo.path;
    } catch (error) {
      legacy.close();
      throw error;
    }

    const tmpDbPath = `${this.dbPath}.v2.${randomUUID().slice(0, 8)}.tmp`;
    const nextDb = new Database(tmpDbPath, { create: true });
    let migratedSessions = 0;
    let migratedMessages = 0;
    let migratedMemories = 0;
    let migratedCorrections = 0;

    try {
      nextDb.exec("PRAGMA foreign_keys = ON;");
      const coreSql = fs.readFileSync(path.join(this.migrationsDir, "001_core.sql"), "utf8");
      nextDb.exec(coreSql);
      nextDb.exec("PRAGMA user_version = 1;");

      const hasBotIdOnSessions = tables.includes("sessions") && hasColumn(legacy, "sessions", "bot_id");
      const compactionBySession = new Map<string, string>();
      if (tables.includes("session_compactions")) {
        for (const row of legacy.query<Record<string, unknown>, []>("SELECT * FROM session_compactions").all()) {
          compactionBySession.set(
            String(row.session_id),
            JSON.stringify({
              sessionId: String(row.session_id),
              cutoffMessageId: String(row.cutoff_message_id),
              summaryText: String(row.summary_text),
              dataClass: String(row.data_class ?? "personal"),
              tokensBefore: Number(row.tokens_before ?? 0),
              tokensAfter: Number(row.tokens_after ?? 0),
              updatedAt: String(row.updated_at ?? nowIso()),
            }),
          );
        }
      }

      const migratedSessionIds = new Set<string>();
      nextDb.transaction(() => {
        if (tables.includes("sessions")) {
          const rows = hasBotIdOnSessions
            ? legacy.query<Record<string, unknown>, []>("SELECT * FROM sessions WHERE bot_id = 'primary' OR bot_id IS NULL").all()
            : legacy.query<Record<string, unknown>, []>("SELECT * FROM sessions").all();
          const insertSess = nextDb.query(
            `INSERT INTO sessions (id, kind, title, status, channel, data_class, revision, task_spec_json,
               locked_slot, locked_provider, locked_model, is_primary, tool_clear_cutoff_message_id,
               last_model_call_at, compaction_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const r of rows) {
            const id = String(r.id);
            migratedSessionIds.add(id);
            insertSess.run(
              id,
              r.kind === "work" ? "work" : "bot",
              String(r.title ?? "对话"),
              String(r.status ?? "active"),
              String(r.channel ?? "native"),
              String(r.data_class ?? "personal"),
              Number(r.revision ?? 1),
              r.task_spec_json ? String(r.task_spec_json) : null,
              r.locked_slot ? String(r.locked_slot) : null,
              r.locked_provider ? String(r.locked_provider) : null,
              r.locked_model ? String(r.locked_model) : null,
              Number(r.is_primary ?? 0),
              r.tool_clear_cutoff_message_id ? String(r.tool_clear_cutoff_message_id) : null,
              r.last_model_call_at ? String(r.last_model_call_at) : null,
              compactionBySession.get(id) ?? null,
              String(r.created_at ?? nowIso()),
              String(r.updated_at ?? nowIso()),
            );
            migratedSessions += 1;
          }
        }

        if (tables.includes("messages")) {
          const insertMsg = nextDb.query(
            `INSERT INTO messages (id, session_id, role, content, status, data_class, metadata_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM messages").all()) {
            if (!migratedSessionIds.has(String(r.session_id))) continue;
            insertMsg.run(
              String(r.id),
              String(r.session_id),
              String(r.role ?? "user"),
              String(r.content ?? ""),
              String(r.status ?? "committed"),
              String(r.data_class ?? "personal"),
              String(r.metadata_json ?? "{}"),
              String(r.created_at ?? nowIso()),
              String(r.updated_at ?? nowIso()),
            );
            migratedMessages += 1;
          }
        }

        if (tables.includes("side_chats")) {
          const insertSide = nextDb.query(
            `INSERT INTO side_chats (session_id, parent_session_id, anchor_message_id, topic, status, distilled_summary, distilled_refs_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM side_chats").all()) {
            if (!migratedSessionIds.has(String(r.session_id)) || !migratedSessionIds.has(String(r.parent_session_id))) continue;
            insertSide.run(
              String(r.session_id),
              String(r.parent_session_id),
              r.anchor_message_id ? String(r.anchor_message_id) : null,
              String(r.topic ?? "旁聊"),
              String(r.status ?? "active"),
              r.distilled_summary ? String(r.distilled_summary) : null,
              String(r.distilled_refs_json ?? "[]"),
              String(r.created_at ?? nowIso()),
              String(r.updated_at ?? nowIso()),
            );
          }
        }

        const insertAe = nextDb.query(
          `INSERT INTO approvals_executions (
             id, record_kind, session_id, message_id, linked_execution_id, tool_name, kind, title, summary,
             args_json, args_hash, idempotency_key, permission_mode, status, side_effect, data_class,
             result_json, details_json, binding_hash, decision_note, error_text, created_at, updated_at, resolved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        if (tables.includes("tool_executions")) {
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM tool_executions").all()) {
            if (!migratedSessionIds.has(String(r.session_id))) continue;
            insertAe.run(
              String(r.id), "execution", String(r.session_id), r.message_id ? String(r.message_id) : null, null,
              String(r.tool_name ?? ""), null, null, null,
              String(r.args_json ?? "{}"), String(r.args_hash ?? ""), r.idempotency_key ? String(r.idempotency_key) : null,
              String(r.permission_mode ?? "auto_allow"), String(r.status ?? "completed"), Number(r.side_effect ?? 0),
              String(r.data_class ?? "personal"), r.result_json ? String(r.result_json) : null, "{}", null, null,
              r.error_text ? String(r.error_text) : null, String(r.created_at ?? nowIso()), String(r.updated_at ?? nowIso()), null,
            );
          }
        }
        if (tables.includes("approval_requests")) {
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM approval_requests").all()) {
            if (!migratedSessionIds.has(String(r.session_id))) continue;
            insertAe.run(
              String(r.id), "approval", String(r.session_id), null, r.tool_execution_id ? String(r.tool_execution_id) : null,
              null, String(r.kind ?? "tool_approval"), String(r.title ?? ""), String(r.summary ?? ""),
              "{}", null, null, null, String(r.status ?? "pending"), 0, "personal",
              null, String(r.details_json ?? "{}"), String(r.binding_hash ?? ""),
              r.decision_note ? String(r.decision_note) : null, null,
              String(r.created_at ?? nowIso()), String(r.resolved_at ?? r.created_at ?? nowIso()),
              r.resolved_at ? String(r.resolved_at) : null,
            );
          }
        }

        if (tables.includes("budget_ledger")) {
          const insertBudget = nextDb.query(
            `INSERT INTO budget_ledger (id, session_id, provider, model, status, pool, role_slot, reserved_usd,
               actual_usd, input_tokens, cached_tokens, output_tokens, created_at, settled_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM budget_ledger").all()) {
            insertBudget.run(
              String(r.id), r.session_id ? String(r.session_id) : null, String(r.provider ?? "mock"), String(r.model ?? ""),
              String(r.status ?? "settled"), String(r.pool ?? "foreground"), String(r.role_slot ?? "companion"),
              Number(r.reserved_usd ?? 0), Number(r.actual_usd ?? 0), Number(r.input_tokens ?? 0),
              Number(r.cached_tokens ?? 0), Number(r.output_tokens ?? 0), String(r.created_at ?? nowIso()),
              r.settled_at ? String(r.settled_at) : null,
            );
          }
        }

        if (tables.includes("turn_traces")) {
          const insertTrace = nextDb.query(
            `INSERT INTO turn_traces (id, session_id, message_id, role_slot, provider, model, identity_hashes_json,
               recalled_memory_ids_json, query_preview, data_class, input_tokens, cached_tokens, output_tokens,
               cost_usd, latency_ms, outcome_signal, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM turn_traces").all()) {
            insertTrace.run(
              String(r.id), r.session_id ? String(r.session_id) : null, r.message_id ? String(r.message_id) : null,
              String(r.role_slot ?? "companion"), String(r.provider ?? "mock"), String(r.model ?? ""),
              String(r.identity_hashes_json ?? "{}"), String(r.recalled_memory_ids_json ?? "[]"),
              r.query_preview ? String(r.query_preview) : null, String(r.data_class ?? "personal"),
              Number(r.input_tokens ?? 0), Number(r.cached_tokens ?? 0), Number(r.output_tokens ?? 0),
              Number(r.cost_usd ?? 0), Number(r.latency_ms ?? 0), String(r.outcome_signal ?? "normal"),
              String(r.metadata_json ?? "{}"), String(r.created_at ?? nowIso()),
            );
          }
        }
      })();

      // Export system_state + permission_rules to state.json
      if (tables.includes("system_state")) {
        for (const r of legacy.query<{ key: string; value: string }, []>("SELECT key, value FROM system_state").all()) {
          this.state.kv[r.key] = r.value;
        }
      }
      if (tables.includes("permission_rules")) {
        for (const r of legacy.query<Record<string, unknown>, []>("SELECT * FROM permission_rules").all()) {
          const name = String(r.tool_name);
          this.state.permissionRules[name] = {
            toolName: name,
            mode: String(r.mode) as PermissionMode,
            scope: parseJsonObject(r.scope_json ? String(r.scope_json) : "{}"),
            enabled: Number(r.enabled ?? 1) === 1,
            updatedAt: String(r.updated_at ?? nowIso()),
          };
        }
      }
      this.state.migrations = [{ version: 1, name: "001_core.sql", appliedAt: nowIso() }];
      this.saveStateFile();

      // Export memories & corrections for FileMemory ingestion (never violates kernel <- agent)
      const exportedMemories: Array<Record<string, unknown>> = [];
      const exportedCorrections: Array<Record<string, unknown>> = [];
      if (tables.includes("memories")) {
        const hasBotId = hasColumn(legacy, "memories", "bot_id");
        const rows = hasBotId
          ? legacy.query<Record<string, unknown>, []>("SELECT * FROM memories WHERE bot_id = 'primary' OR bot_id IS NULL ORDER BY created_at ASC").all()
          : legacy.query<Record<string, unknown>, []>("SELECT * FROM memories ORDER BY created_at ASC").all();
        for (const r of rows) {
          const content = String(r.content ?? "").trim();
          if (!content) continue;
          exportedMemories.push({
            id: String(r.id),
            kind: ["fact", "preference", "hypothesis", "task_lesson"].includes(String(r.kind)) ? String(r.kind) : "fact",
            content,
            scope: r.scope ? String(r.scope) : null,
            status: ["active", "corrected", "retired"].includes(String(r.status)) ? String(r.status) : "active",
            dataClass: ["public", "personal", "restricted"].includes(String(r.data_class)) ? String(r.data_class) : "personal",
            sourceRefs: parseJsonStringArray(r.source_refs_json ? String(r.source_refs_json) : "[]"),
            createdAt: String(r.created_at ?? nowIso()),
            updatedAt: String(r.updated_at ?? nowIso()),
          });
          migratedMemories += 1;
        }
      }
      if (tables.includes("corrections")) {
        const hasBotId = hasColumn(legacy, "corrections", "bot_id");
        const rows = hasBotId
          ? legacy.query<Record<string, unknown>, []>("SELECT * FROM corrections WHERE bot_id = 'primary' OR bot_id IS NULL ORDER BY created_at ASC").all()
          : legacy.query<Record<string, unknown>, []>("SELECT * FROM corrections ORDER BY created_at ASC").all();
        for (const r of rows) {
          const rejected = String(r.rejected_claim ?? "").trim();
          if (!rejected) continue;
          exportedCorrections.push({
            id: String(r.id),
            memoryId: r.memory_id ? String(r.memory_id) : null,
            rejectedClaim: rejected,
            correctedTruth: r.corrected_truth ? String(r.corrected_truth) : null,
            createdAt: String(r.created_at ?? nowIso()),
          });
          migratedCorrections += 1;
        }
      }
      if (exportedMemories.length > 0 || exportedCorrections.length > 0) {
        const handoffPath = path.join(this.dataDir, "memory", "legacy_import.json");
        atomicWriteJson(handoffPath, { memories: exportedMemories, corrections: exportedCorrections });
      }

      // Export identity revision metadata without touching identity/*.md files
      if (tables.includes("identity_revisions")) {
        const hasBotId = hasColumn(legacy, "identity_revisions", "bot_id");
        const rows = hasBotId
          ? legacy.query<Record<string, unknown>, []>("SELECT * FROM identity_revisions WHERE bot_id = 'primary' OR bot_id IS NULL ORDER BY created_at ASC").all()
          : legacy.query<Record<string, unknown>, []>("SELECT * FROM identity_revisions ORDER BY created_at ASC").all();
        if (rows.length > 0) {
          const revPath = path.join(this.dataDir, "identity", "revisions.json");
          if (!fs.existsSync(revPath)) {
            const mapped = rows.map((r) => ({
              id: String(r.id),
              botId: DEFAULT_BOT_ID,
              docKey: String(r.doc_key),
              version: Number(r.version),
              snapshotFilename: String(r.snapshot_filename),
              contentHash: String(r.content_hash),
              parentHash: r.parent_hash ? String(r.parent_hash) : null,
              diffText: String(r.diff_text ?? ""),
              actor: String(r.actor ?? "system_seed"),
              rationale: r.rationale ? String(r.rationale) : null,
              triggerRefs: parseJsonStringArray(r.trigger_refs_json ? String(r.trigger_refs_json) : "[]"),
              status: String(r.status ?? "active"),
              approvalId: r.approval_id ? String(r.approval_id) : null,
              createdAt: String(r.created_at ?? nowIso()),
              resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
            }));
            atomicWriteJson(revPath, mapped);
          }
        }
      }

      nextDb.close();
      legacy.close();

      const check = verifyBackupFile(tmpDbPath);
      if (!check.ok) {
        throw new Error(`Migrated database failed integrity check: ${check.error ?? check.integrity}`);
      }

      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${this.dbPath}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.renameSync(tmpDbPath, this.dbPath);

      return { coldBackupPath, migratedSessions, migratedMessages, migratedMemories, migratedCorrections };
    } catch (error) {
      try { nextDb.close(); } catch { /* already closed */ }
      try { legacy.close(); } catch { /* already closed */ }
      try { if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath); } catch { /* cleanup temp */ }
      throw error;
    }
  }

  private readSchemaVersion(): number {
    return this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  }

  public applyMigrations(): Array<{ version: number; name: string }> {
    if (!fs.existsSync(this.migrationsDir)) {
      throw new Error(`Migrations directory not found: ${this.migrationsDir}`);
    }
    const files = fs
      .readdirSync(this.migrationsDir)
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]));

    const currentVersion = this.readSchemaVersion();
    const pending = files
      .map((name) => ({ version: Number(name.split("_")[0]), name, fullPath: path.join(this.migrationsDir, name) }))
      .filter((item) => item.version > currentVersion);

    if (pending.length === 0) return [];

    // Pre-migration hot backup when upgrading an existing schema
    if (currentVersion > 0) {
      runVacuumBackup(this.db, this.backupsDir, `pre-migration-v${pending[0]!.version}`, this.maxBackups);
    }

    const newlyApplied: Array<{ version: number; name: string }> = [];
    for (const migration of pending) {
      const sql = fs.readFileSync(migration.fullPath, "utf8");
      const appliedAt = nowIso();
      this.db.transaction(() => {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${migration.version};`);
      })();
      this.state.migrations = this.state.migrations.filter((m) => m.version !== migration.version);
      this.state.migrations.push({ version: migration.version, name: migration.name, appliedAt });
      this.state.migrations.sort((a, b) => a.version - b.version);
      this.saveStateFile();
      newlyApplied.push({ version: migration.version, name: migration.name });
    }
    return newlyApplied;
  }

  public getAppliedMigrations(): Array<{ version: number; name: string; appliedAt: string }> {
    const version = this.readSchemaVersion();
    if (this.state.migrations.length > 0) return [...this.state.migrations];
    return version > 0 ? [{ version, name: "001_core.sql", appliedAt: nowIso() }] : [];
  }

  public getTableNames(): string[] {
    return listTables(this.db);
  }

  // --- Key-Value State & Permission Rules (atomic state.json, 0 extra SQLite tables) ---

  public getState(key: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.state.kv, key) ? this.state.kv[key]! : null;
  }

  public setState(key: string, value: string): void {
    this.state.kv[key] = value;
    this.saveStateFile();
  }

  public deleteState(key: string): void {
    delete this.state.kv[key];
    this.saveStateFile();
  }

  public clearRestorePause(): void {
    this.setState("restore_paused", "false");
    this.deleteState("restore_paused_reason");
    this.appendAuditEvent({ eventType: "db.restore_pause_cleared", actor: "user", dataClass: "public", payload: {} });
  }

  public getPermissionRule(toolName: string): StoredPermissionRule | null {
    return this.state.permissionRules[toolName] ?? null;
  }

  public listPermissionRules(): StoredPermissionRule[] {
    return Object.values(this.state.permissionRules).sort((a, b) => a.toolName.localeCompare(b.toolName));
  }

  public upsertPermissionRule(rule: StoredPermissionRule): void {
    this.state.permissionRules[rule.toolName] = rule;
    this.saveStateFile();
  }

  // --- Lightweight Append-Only Audit Log (audit.jsonl, 0 SQLite tables) ---

  public appendAuditEvent(params: {
    eventType: string;
    sessionId?: string | null;
    actor: AuditActor;
    dataClass?: StoredDataClass;
    payload?: Record<string, unknown>;
  }): AuditEventRecord {
    this.auditSeq += 1;
    const record: AuditEventRecord = {
      id: this.auditSeq,
      eventType: params.eventType,
      sessionId: params.sessionId ?? null,
      actor: params.actor,
      dataClass: params.dataClass ?? "public",
      payload: params.payload ?? {},
      createdAt: nowIso(),
    };
    try {
      fs.appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Audit append failure never crashes core turn execution.
    }
    return record;
  }

  public listAuditEvents(limit = 50): AuditEventRecord[] {
    if (!fs.existsSync(this.auditPath)) return [];
    const safeLimit = Math.min(Math.max(1, limit), 500);
    const lines = fs.readFileSync(this.auditPath, "utf8").trim().split("\n").filter(Boolean);
    const recent = lines.slice(-safeLimit).reverse();
    const out: AuditEventRecord[] = [];
    for (const line of recent) {
      try {
        out.push(JSON.parse(line) as AuditEventRecord);
      } catch {
        // Skip partial JSONL line if process crashed mid-write.
      }
    }
    return out;
  }

  // --- Sessions ---

  public createSession(params: {
    kind?: SessionKind;
    title?: string;
    channel?: string;
    dataClass?: StoredDataClass;
    taskSpecJson?: string | null;
    isPrimary?: boolean;
  } = {}): SessionRecord {
    const id = newId("sess");
    const now = nowIso();
    const kind: SessionKind = params.kind ?? "bot";
    const dataClass: StoredDataClass = params.dataClass ?? "personal";
    const title = params.title?.trim() || (kind === "work" ? "后台工作事务" : "日常对话");
    const channel = params.channel ?? "native";

    this.db
      .query(
        `INSERT INTO sessions (id, kind, title, status, channel, data_class, revision, task_spec_json, is_primary, created_at, updated_at)
         VALUES (?, ?, ?, 'active', ?, ?, 1, ?, ?, ?, ?)`
      )
      .run(id, kind, title, channel, dataClass, params.taskSpecJson ?? null, params.isPrimary ? 1 : 0, now, now);

    return this.getSession(id)!;
  }

  public getSession(id: string): SessionRecord | null {
    const row = this.db.query<RawSessionRow, [string]>("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? this.mapSession(row) : null;
  }

  public getOrCreatePrimaryBotSession(): SessionRecord {
    const existing = this.db
      .query<RawSessionRow, []>(
        "SELECT * FROM sessions WHERE kind = 'bot' AND is_primary = 1 ORDER BY created_at ASC LIMIT 1"
      )
      .get();
    if (existing) return this.mapSession(existing);

    const legacy = this.db
      .query<RawSessionRow, []>(
        "SELECT * FROM sessions WHERE kind = 'bot' AND channel != 'web_sidechat' ORDER BY created_at ASC LIMIT 1"
      )
      .get();
    if (legacy) {
      this.db.query("UPDATE sessions SET is_primary = 1 WHERE id = ?").run(legacy.id);
      return this.getSession(legacy.id)!;
    }
    return this.createSession({ kind: "bot", title: "日常对话", channel: "native", isPrimary: true });
  }

  public listSessions(kind?: SessionKind, options: { includeSideChats?: boolean } = {}): SessionRecord[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (kind) {
      clauses.push("kind = ?");
      args.push(kind);
    }
    if (!options.includeSideChats) {
      clauses.push("channel != 'web_sidechat'");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .query<RawSessionRow, string[]>(`SELECT * FROM sessions ${where} ORDER BY updated_at DESC`)
      .all(...args)
      .map((r) => this.mapSession(r));
  }

  public updateSessionTitle(id: string, title: string): SessionRecord {
    const now = nowIso();
    this.db.query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?").run(title.slice(0, 80), now, id);
    return this.getSession(id)!;
  }

  public updateSessionStatus(id: string, status: SessionStatus): SessionRecord {
    const now = nowIso();
    this.db.query("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?").run(status, now, id);
    return this.getSession(id)!;
  }

  public updateSessionTaskSpec(id: string, taskSpecJson: string): SessionRecord {
    const now = nowIso();
    this.db
      .query("UPDATE sessions SET task_spec_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?")
      .run(taskSpecJson, now, id);
    return this.getSession(id)!;
  }

  public updateSessionLockMetadata(
    id: string,
    patch: { lockedSlot?: ModelRoleSlot | null; lockedProvider?: string | null; lockedModel?: string | null }
  ): SessionRecord {
    const current = this.getSession(id);
    if (!current) throw new Error(`Session not found: ${id}`);
    const now = nowIso();
    this.db
      .query("UPDATE sessions SET locked_slot = ?, locked_provider = ?, locked_model = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.lockedSlot !== undefined ? patch.lockedSlot : current.lockedSlot,
        patch.lockedProvider !== undefined ? patch.lockedProvider : current.lockedProvider,
        patch.lockedModel !== undefined ? patch.lockedModel : current.lockedModel,
        now,
        id,
      );
    return this.getSession(id)!;
  }

  public lockSessionModel(
    sessionId: string,
    slot: ModelRoleSlot,
    provider: string,
    model: string,
    options: { forceRebind?: boolean } = {}
  ): SessionRecord {
    return this.db
      .transaction(() => {
        const current = this.getSession(sessionId);
        if (!current) throw new Error(`Session not found: ${sessionId}`);
        if (
          !options.forceRebind &&
          current.lockedProvider &&
          (current.lockedSlot !== slot || current.lockedProvider !== provider || current.lockedModel !== model)
        ) {
          throw new Error(`Session ${sessionId} is locked to ${current.lockedSlot}/${current.lockedProvider}/${current.lockedModel}.`);
        }
        if (current.lockedProvider && current.lockedSlot === slot && current.lockedProvider === provider && current.lockedModel === model) {
          return current;
        }
        return this.updateSessionLockMetadata(sessionId, {
          lockedSlot: slot,
          lockedProvider: provider,
          lockedModel: model,
        });
      })
      .immediate();
  }

  public updateSessionToolClearState(
    id: string,
    patch: { cutoffMessageId?: string | null; lastModelCallAt?: string | null }
  ): void {
    const current = this.getSession(id);
    if (!current) return;
    this.db
      .query("UPDATE sessions SET tool_clear_cutoff_message_id = ?, last_model_call_at = ? WHERE id = ?")
      .run(
        patch.cutoffMessageId !== undefined ? patch.cutoffMessageId : current.toolClearCutoffMessageId ?? null,
        patch.lastModelCallAt !== undefined ? patch.lastModelCallAt : current.lastModelCallAt ?? null,
        id,
      );
  }

  public getSessionCompaction(sessionId: string): SessionCompaction | null {
    const row = this.db.query<{ compaction_json: string | null }, [string]>("SELECT compaction_json FROM sessions WHERE id = ?").get(sessionId);
    if (!row?.compaction_json) return null;
    try {
      return JSON.parse(row.compaction_json) as SessionCompaction;
    } catch {
      return null;
    }
  }

  public upsertSessionCompaction(input: Omit<SessionCompaction, "updatedAt"> & { updatedAt?: string }): SessionCompaction {
    const value: SessionCompaction = { ...input, updatedAt: input.updatedAt ?? nowIso() };
    this.db.query("UPDATE sessions SET compaction_json = ? WHERE id = ?").run(JSON.stringify(value), input.sessionId);
    return value;
  }

  // --- Messages ---

  public insertMessage(params: {
    sessionId: string;
    role: MessageRole;
    content: string;
    status?: MessageStatus;
    dataClass?: StoredDataClass;
    metadata?: Record<string, unknown>;
  }): MessageRecord {
    const id = newId("msg");
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO messages (id, session_id, role, content, status, data_class, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.role,
        params.content,
        params.status ?? "committed",
        params.dataClass ?? "personal",
        JSON.stringify(params.metadata ?? {}),
        now,
        now,
      );
    this.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, params.sessionId);
    return this.getMessage(id)!;
  }

  public getMessage(id: string): MessageRecord | null {
    const row = this.db.query<RawMessageRow, [string]>("SELECT * FROM messages WHERE id = ?").get(id);
    return row ? this.mapMessage(row) : null;
  }

  public updateMessage(
    id: string,
    patch: { content?: string; status?: MessageStatus; dataClass?: StoredDataClass; metadata?: Record<string, unknown> }
  ): MessageRecord {
    const current = this.getMessage(id);
    if (!current) throw new Error(`Message not found: ${id}`);
    const now = nowIso();
    const mergedMeta = patch.metadata ? { ...current.metadata, ...patch.metadata } : current.metadata;
    this.db
      .query("UPDATE messages SET content = ?, status = ?, data_class = ?, metadata_json = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.content ?? current.content,
        patch.status ?? current.status,
        patch.dataClass ?? current.dataClass,
        JSON.stringify(mergedMeta),
        now,
        id,
      );
    this.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, current.sessionId);
    return this.getMessage(id)!;
  }

  public listMessages(sessionId: string): MessageRecord[] {
    return this.db
      .query<RawMessageRow, [string]>("SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(sessionId)
      .map((r) => this.mapMessage(r));
  }

  // --- Turn Traces ---

  public insertTurnTrace(params: {
    sessionId: string | null;
    messageId: string | null;
    roleSlot: ModelRoleSlot;
    provider: string;
    model: string;
    identityHashes: Record<string, string>;
    recalledMemoryIds: string[];
    queryPreview: string | null;
    dataClass: StoredDataClass;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    costUsd: number;
    latencyMs: number;
    outcomeSignal: TurnOutcomeSignal;
    metadata?: Record<string, unknown>;
  }): TurnTraceRecord {
    const id = newId("trc");
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO turn_traces (
           id, session_id, message_id, role_slot, provider, model, identity_hashes_json, recalled_memory_ids_json,
           query_preview, data_class, input_tokens, cached_tokens, output_tokens, cost_usd, latency_ms,
           outcome_signal, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.messageId,
        params.roleSlot,
        params.provider,
        params.model,
        JSON.stringify(params.identityHashes),
        JSON.stringify(params.recalledMemoryIds),
        params.queryPreview,
        params.dataClass,
        params.inputTokens,
        params.cachedTokens,
        params.outputTokens,
        params.costUsd,
        params.latencyMs,
        params.outcomeSignal,
        JSON.stringify(params.metadata ?? {}),
        now,
      );
    return this.mapTurnTrace(this.db.query<RawTurnTraceRow, [string]>("SELECT * FROM turn_traces WHERE id = ?").get(id)!);
  }

  public listTurnTraces(limit = 50, sessionId?: string): TurnTraceRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    const rows = sessionId
      ? this.db
          .query<RawTurnTraceRow, [string, number]>(
            "SELECT * FROM turn_traces WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?"
          )
          .all(sessionId, safeLimit)
      : this.db
          .query<RawTurnTraceRow, [number]>("SELECT * FROM turn_traces ORDER BY created_at DESC, rowid DESC LIMIT ?")
          .all(safeLimit);
    return rows.map((r) => this.mapTurnTrace(r));
  }

  public updateTurnTraceSignal(id: string, signal: TurnOutcomeSignal): void {
    this.db.query("UPDATE turn_traces SET outcome_signal = ? WHERE id = ?").run(signal, id);
  }

  public mergeTurnTraceStepMetadata(messageId: string, stepIndex: number, patch: Record<string, unknown>): void {
    const rows = this.db
      .query<{ id: string; metadata_json: string }, [string]>(
        "SELECT id, metadata_json FROM turn_traces WHERE message_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20"
      )
      .all(messageId);
    for (const row of rows) {
      const meta = parseJsonObject(row.metadata_json);
      if (meta.stepIndex === stepIndex) {
        this.db.query("UPDATE turn_traces SET metadata_json = ? WHERE id = ?").run(JSON.stringify({ ...meta, ...patch }), row.id);
        return;
      }
    }
  }

  // --- Backup Restore Swap ---

  public replaceDatabaseFile(verifiedBackupPath: string): void {
    this.db.close();
    const tmpTarget = `${this.dbPath}.restoring.${Date.now()}`;
    fs.copyFileSync(verifiedBackupPath, tmpTarget);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${this.dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    fs.renameSync(tmpTarget, this.dbPath);
    this.db = this.openConnection();
    this.applyMigrations();
  }

  public close(): void {
    this.db.close();
  }

  private mapSession(row: RawSessionRow): SessionRecord {
    return {
      id: row.id,
      botId: DEFAULT_BOT_ID,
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
      spaceId: null,
      isPrimary: row.is_primary === 1,
      toolClearCutoffMessageId: row.tool_clear_cutoff_message_id,
      lastModelCallAt: row.last_model_call_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapMessage(row: RawMessageRow): MessageRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role,
      content: row.content,
      status: row.status,
      dataClass: row.data_class,
      metadata: parseJsonObject(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapTurnTrace(row: RawTurnTraceRow): TurnTraceRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      messageId: row.message_id,
      roleSlot: row.role_slot,
      provider: row.provider,
      model: row.model,
      identityHashes: parseJsonObject(row.identity_hashes_json) as Record<string, string>,
      recalledMemoryIds: parseJsonStringArray(row.recalled_memory_ids_json),
      queryPreview: row.query_preview,
      dataClass: row.data_class,
      inputTokens: row.input_tokens,
      cachedTokens: row.cached_tokens,
      outputTokens: row.output_tokens,
      costUsd: row.cost_usd,
      latencyMs: row.latency_ms,
      outcomeSignal: row.outcome_signal,
      metadata: parseJsonObject(row.metadata_json),
      createdAt: row.created_at,
    };
  }
}
