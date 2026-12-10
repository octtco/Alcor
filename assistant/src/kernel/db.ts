import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BOT_ID } from "../types.ts";
import type {
  AuditActor, AuditEventRecord, BackupInfo, BackupVerificationResult, MessageRecord, MessageRole, MessageStatus,
  ModelRoleSlot, PermissionMode, RecoveryReport, SessionKind, SessionRecord, SessionStatus, StoredDataClass,
  TurnOutcomeSignal, TurnTraceRecord,
} from "../types.ts";

export interface KernelDatabaseOptions { dataDir: string; migrationsDir: string; maxBackups?: number; }
export interface SessionCompaction {
  sessionId: string; cutoffMessageId: string; summaryText: string; dataClass: StoredDataClass;
  tokensBefore: number; tokensAfter: number; updatedAt: string;
}
export interface StoredPermissionRule {
  toolName: string; mode: PermissionMode; scope: Record<string, unknown>; enabled: boolean; updatedAt: string;
}
export interface LegacyMigrationReport {
  coldBackupPath: string; migratedSessions: number; migratedMessages: number;
  migratedMemories: number; migratedCorrections: number;
}
export interface RestoreResult {
  restoredFrom: string; preRestoreBackupPath: string; pausedWorkSessions: number;
  interruptedStreamingMessages: number; recoveredBudgetReservations: number;
}
interface PersistedStateFile {
  kv: Record<string, string>;
  permissionRules: Record<string, StoredPermissionRule>;
  migrations: Array<{ version: number; name: string; appliedAt: string }>;
}
interface RawSessionRow {
  id: string; kind: SessionKind; title: string; status: SessionStatus; channel: string; data_class: StoredDataClass;
  revision: number; task_spec_json: string | null; locked_slot: ModelRoleSlot | null; locked_provider: string | null;
  locked_model: string | null; is_primary: number; tool_clear_cutoff_message_id: string | null;
  last_model_call_at: string | null; compaction_json: string | null; created_at: string; updated_at: string;
}
interface RawMessageRow {
  id: string; session_id: string; role: MessageRole; content: string; status: MessageStatus;
  data_class: StoredDataClass; metadata_json: string; created_at: string; updated_at: string;
}
interface RawTurnTraceRow {
  id: string; session_id: string | null; message_id: string | null; role_slot: ModelRoleSlot; provider: string;
  model: string; identity_hashes_json: string; recalled_memory_ids_json: string; query_preview: string | null;
  data_class: StoredDataClass; input_tokens: number; cached_tokens: number; output_tokens: number;
  cost_usd: number; latency_ms: number; outcome_signal: TurnOutcomeSignal; metadata_json: string; created_at: string;
}

const nowIso = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.map(String) : [];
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

const listTables = (db: Database) =>
  db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);

const hasColumn = (db: Database, table: string, col: string) =>
  db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);

// --- Hot Backup, Verification & Safe Restore (`VACUUM INTO`) ---

function formatBackupTimestamp(d: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${pad(d.getUTCMilliseconds(), 3)}`;
}

export function verifyBackupFile(backupPath: string): BackupVerificationResult {
  const resolved = path.resolve(backupPath);
  if (!fs.existsSync(resolved)) return { ok: false, integrity: "missing", tables: [], error: "Backup file does not exist" };
  let checkDb: Database | null = null;
  try {
    checkDb = new Database(resolved, { readonly: true });
    const integrity = checkDb.query<{ integrity_check: string }, []>("PRAGMA integrity_check;").get()?.integrity_check ?? "unknown";
    const tables = checkDb.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC").all().map((r) => r.name);
    const hasCore = tables.includes("sessions") && tables.includes("messages");
    const ok = integrity === "ok" && hasCore;
    return { ok, integrity, tables, error: ok ? undefined : `Integrity=${integrity}, hasCoreTables=${String(hasCore)}` };
  } catch (err) {
    return { ok: false, integrity: "error", tables: [], error: err instanceof Error ? err.message : String(err) };
  } finally {
    checkDb?.close();
  }
}

export function listBackupFiles(backupsDir: string): BackupInfo[] {
  if (!fs.existsSync(backupsDir)) return [];
  const out: BackupInfo[] = [];
  for (const filename of fs.readdirSync(backupsDir).filter((f) => f.endsWith(".sqlite")).sort().reverse()) {
    const fullPath = path.join(backupsDir, filename);
    try {
      const stat = fs.statSync(fullPath);
      const match = /^assistant-\d{8}-\d{6}-\d{3}-(.+)\.sqlite$/.exec(filename);
      out.push({ filename, path: fullPath, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), reason: match?.[1] ?? "unknown" });
    } catch {
      // Skip files removed concurrently
    }
  }
  return out;
}

export function pruneBackupFiles(backupsDir: string, maxBackups: number): void {
  for (const old of listBackupFiles(backupsDir).slice(maxBackups)) {
    try { fs.unlinkSync(old.path); } catch { /* already deleted */ }
  }
}

/** Consistent snapshot safe under active WAL mode, immediately verified before keeping. */
export function runVacuumBackup(rawDb: Database, backupsDir: string, reason: string, maxBackups: number): BackupInfo {
  fs.mkdirSync(backupsDir, { recursive: true });
  const cleanReason = reason.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "manual";
  const now = new Date();
  const filename = `assistant-${formatBackupTimestamp(now)}-${cleanReason}.sqlite`;
  const targetPath = path.join(backupsDir, filename);
  rawDb.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}';`);

  const verification = verifyBackupFile(targetPath);
  if (!verification.ok) {
    try { fs.unlinkSync(targetPath); } catch { /* ignore cleanup */ }
    throw new Error(`Backup verification failed: ${verification.error ?? verification.integrity}`);
  }
  pruneBackupFiles(backupsDir, maxBackups);
  return { filename, path: targetPath, sizeBytes: fs.statSync(targetPath).size, createdAt: now.toISOString(), reason: cleanReason };
}

/** Minimal 6-table SQLite runtime DB + atomic `state.json` + append-only `audit.jsonl` + lossless legacy migration. */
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

  public get raw(): Database { return this.db; }

  private openConnection(): Database {
    const conn = new Database(this.dbPath, { create: true });
    conn.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    return conn;
  }

  private loadStateFile(): PersistedStateFile {
    if (fs.existsSync(this.statePath)) {
      try {
        const p = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<PersistedStateFile>;
        return {
          kv: p.kv && typeof p.kv === "object" ? { ...p.kv } : {},
          permissionRules: p.permissionRules && typeof p.permissionRules === "object" ? { ...p.permissionRules } : {},
          migrations: Array.isArray(p.migrations) ? [...p.migrations] : [],
        };
      } catch {
        // Recover clean defaults if state.json was truncated.
      }
    }
    return { kv: {}, permissionRules: {}, migrations: [] };
  }

  private saveStateFile(): void { atomicWriteJson(this.statePath, this.state); }

  /** Cold-backups any pre-refactor multi-table DB, exports memories/identity metadata to disk, and builds a 6-table DB. */
  private migrateLegacyDatabaseIfNeeded(): LegacyMigrationReport | null {
    if (!fs.existsSync(this.dbPath)) return null;
    const probe = new Database(this.dbPath, { readonly: true });
    const tables = (() => { try { return listTables(probe); } finally { probe.close(); } })();
    if (tables.length === 0) return null;
    if (tables.includes("approvals_executions") && !tables.includes("memories") && !tables.includes("schema_migrations")) return null;

    const legacy = new Database(this.dbPath);
    legacy.exec("PRAGMA busy_timeout = 5000;");
    let coldBackupPath: string;
    try {
      coldBackupPath = runVacuumBackup(legacy, this.backupsDir, "pre-v2-core-cold", Math.max(this.maxBackups, 20)).path;
    } catch (error) {
      legacy.close();
      throw error;
    }

    const tmpDbPath = `${this.dbPath}.v2.${randomUUID().slice(0, 8)}.tmp`;
    const nextDb = new Database(tmpDbPath, { create: true });
    let migratedSessions = 0, migratedMessages = 0, migratedMemories = 0, migratedCorrections = 0;

    try {
      nextDb.exec("PRAGMA foreign_keys = ON;");
      nextDb.exec(fs.readFileSync(path.join(this.migrationsDir, "001_core.sql"), "utf8"));
      nextDb.exec("PRAGMA user_version = 1;");

      const allRows = (table: string, primaryOnly = false) => {
        if (!tables.includes(table)) return [] as Array<Record<string, unknown>>;
        const filter = primaryOnly && hasColumn(legacy, table, "bot_id") ? " WHERE bot_id = 'primary' OR bot_id IS NULL" : "";
        return legacy.query<Record<string, unknown>, []>(`SELECT * FROM ${table}${filter}`).all();
      };
      const str = (v: unknown, fb = "") => (v == null ? fb : String(v));
      const opt = (v: unknown) => (v == null ? null : String(v));

      const compactions = new Map<string, string>();
      for (const r of allRows("session_compactions")) {
        compactions.set(str(r.session_id), JSON.stringify({
          sessionId: str(r.session_id), cutoffMessageId: str(r.cutoff_message_id), summaryText: str(r.summary_text),
          dataClass: str(r.data_class, "personal"), tokensBefore: Number(r.tokens_before ?? 0),
          tokensAfter: Number(r.tokens_after ?? 0), updatedAt: str(r.updated_at, nowIso()),
        }));
      }

      const sessIds = new Set<string>();
      nextDb.transaction(() => {
        const insSess = nextDb.query(
          `INSERT INTO sessions (id, kind, title, status, channel, data_class, revision, task_spec_json, locked_slot,
             locked_provider, locked_model, is_primary, tool_clear_cutoff_message_id, last_model_call_at, compaction_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of allRows("sessions", true)) {
          const id = str(r.id);
          sessIds.add(id);
          insSess.run(id, r.kind === "work" ? "work" : "bot", str(r.title, "对话"), str(r.status, "active"),
            str(r.channel, "native"), str(r.data_class, "personal"), Number(r.revision ?? 1), opt(r.task_spec_json),
            opt(r.locked_slot), opt(r.locked_provider), opt(r.locked_model), Number(r.is_primary ?? 0),
            opt(r.tool_clear_cutoff_message_id), opt(r.last_model_call_at), compactions.get(id) ?? null,
            str(r.created_at, nowIso()), str(r.updated_at, nowIso()));
          migratedSessions += 1;
        }

        const insMsg = nextDb.query("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const r of allRows("messages")) {
          if (!sessIds.has(str(r.session_id))) continue;
          insMsg.run(str(r.id), str(r.session_id), str(r.role, "user"), str(r.content), str(r.status, "committed"),
            str(r.data_class, "personal"), str(r.metadata_json, "{}"), str(r.created_at, nowIso()), str(r.updated_at, nowIso()));
          migratedMessages += 1;
        }

        const insSide = nextDb.query("INSERT INTO side_chats VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const r of allRows("side_chats")) {
          if (!sessIds.has(str(r.session_id)) || !sessIds.has(str(r.parent_session_id))) continue;
          insSide.run(str(r.session_id), str(r.parent_session_id), opt(r.anchor_message_id), str(r.topic, "旁聊"),
            str(r.status, "active"), opt(r.distilled_summary), str(r.distilled_refs_json, "[]"),
            str(r.created_at, nowIso()), str(r.updated_at, nowIso()));
        }

        const insAe = nextDb.query(
          `INSERT INTO approvals_executions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of allRows("tool_executions")) {
          if (!sessIds.has(str(r.session_id))) continue;
          insAe.run(str(r.id), "execution", str(r.session_id), opt(r.message_id), null, str(r.tool_name), null, null, null,
            str(r.args_json, "{}"), str(r.args_hash), opt(r.idempotency_key), str(r.permission_mode, "auto_allow"),
            str(r.status, "completed"), Number(r.side_effect ?? 0), str(r.data_class, "personal"), opt(r.result_json),
            "{}", null, null, opt(r.error_text), str(r.created_at, nowIso()), str(r.updated_at, nowIso()), null);
        }
        for (const r of allRows("approval_requests")) {
          if (!sessIds.has(str(r.session_id))) continue;
          insAe.run(str(r.id), "approval", str(r.session_id), null, opt(r.tool_execution_id), null,
            str(r.kind, "tool_approval"), str(r.title), str(r.summary), "{}", null, null, null, str(r.status, "pending"),
            0, "personal", null, str(r.details_json, "{}"), str(r.binding_hash), opt(r.decision_note), null,
            str(r.created_at, nowIso()), str(r.resolved_at ?? r.created_at, nowIso()), opt(r.resolved_at));
        }

        const insBud = nextDb.query("INSERT INTO budget_ledger VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const r of allRows("budget_ledger")) {
          insBud.run(str(r.id), opt(r.session_id), str(r.provider, "mock"), str(r.model), str(r.status, "settled"),
            str(r.pool, "foreground"), str(r.role_slot, "companion"), Number(r.reserved_usd ?? 0), Number(r.actual_usd ?? 0),
            Number(r.input_tokens ?? 0), Number(r.cached_tokens ?? 0), Number(r.output_tokens ?? 0),
            str(r.created_at, nowIso()), opt(r.settled_at));
        }

        const insTrc = nextDb.query("INSERT INTO turn_traces VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const r of allRows("turn_traces")) {
          insTrc.run(str(r.id), opt(r.session_id), opt(r.message_id), str(r.role_slot, "companion"), str(r.provider, "mock"),
            str(r.model), str(r.identity_hashes_json, "{}"), str(r.recalled_memory_ids_json, "[]"), opt(r.query_preview),
            str(r.data_class, "personal"), Number(r.input_tokens ?? 0), Number(r.cached_tokens ?? 0), Number(r.output_tokens ?? 0),
            Number(r.cost_usd ?? 0), Number(r.latency_ms ?? 0), str(r.outcome_signal, "normal"), str(r.metadata_json, "{}"),
            str(r.created_at, nowIso()));
        }
      })();

      for (const r of allRows("system_state")) this.state.kv[str(r.key)] = str(r.value);
      for (const r of allRows("permission_rules")) {
        const name = str(r.tool_name);
        this.state.permissionRules[name] = {
          toolName: name, mode: str(r.mode) as PermissionMode, scope: parseJsonObject(opt(r.scope_json)),
          enabled: Number(r.enabled ?? 1) === 1, updatedAt: str(r.updated_at, nowIso()),
        };
      }
      this.state.migrations = [{ version: 1, name: "001_core.sql", appliedAt: nowIso() }];
      this.saveStateFile();

      // Export legacy memories & corrections for FileMemory ingestion (preserves kernel <- agent boundary).
      const exportedMemories = allRows("memories", true)
        .filter((r) => str(r.content).trim().length > 0)
        .map((r) => ({
          id: str(r.id), kind: ["fact", "preference", "hypothesis", "task_lesson"].includes(str(r.kind)) ? str(r.kind) : "fact",
          content: str(r.content).trim(), scope: opt(r.scope),
          status: ["active", "corrected", "retired"].includes(str(r.status)) ? str(r.status) : "active",
          dataClass: ["public", "personal", "restricted"].includes(str(r.data_class)) ? str(r.data_class) : "personal",
          sourceRefs: parseJsonStringArray(opt(r.source_refs_json)), createdAt: str(r.created_at, nowIso()), updatedAt: str(r.updated_at, nowIso()),
        }));
      const exportedCorrections = allRows("corrections", true)
        .filter((r) => str(r.rejected_claim).trim().length > 0)
        .map((r) => ({
          id: str(r.id), memoryId: opt(r.memory_id), rejectedClaim: str(r.rejected_claim).trim(),
          correctedTruth: opt(r.corrected_truth), createdAt: str(r.created_at, nowIso()),
        }));
      migratedMemories = exportedMemories.length;
      migratedCorrections = exportedCorrections.length;
      if (migratedMemories > 0 || migratedCorrections > 0) {
        atomicWriteJson(path.join(this.dataDir, "memory", "legacy_import.json"), { memories: exportedMemories, corrections: exportedCorrections });
      }

      const idRevs = allRows("identity_revisions", true);
      const revPath = path.join(this.dataDir, "identity", "revisions.json");
      if (idRevs.length > 0 && !fs.existsSync(revPath)) {
        atomicWriteJson(revPath, idRevs.map((r) => ({
          id: str(r.id), botId: DEFAULT_BOT_ID, docKey: str(r.doc_key), version: Number(r.version),
          snapshotFilename: str(r.snapshot_filename), contentHash: str(r.content_hash), parentHash: opt(r.parent_hash),
          diffText: str(r.diff_text), actor: str(r.actor, "system_seed"), rationale: opt(r.rationale),
          triggerRefs: parseJsonStringArray(opt(r.trigger_refs_json)), status: str(r.status, "active"),
          approvalId: opt(r.approval_id), createdAt: str(r.created_at, nowIso()), resolvedAt: opt(r.resolved_at),
        })));
      }

      nextDb.close();
      legacy.close();
      const check = verifyBackupFile(tmpDbPath);
      if (!check.ok) throw new Error(`Migrated database failed integrity check: ${check.error ?? check.integrity}`);
      for (const suffix of ["-wal", "-shm"]) if (fs.existsSync(`${this.dbPath}${suffix}`)) fs.unlinkSync(`${this.dbPath}${suffix}`);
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
    if (!fs.existsSync(this.migrationsDir)) throw new Error(`Migrations directory not found: ${this.migrationsDir}`);
    const currentVersion = this.readSchemaVersion();
    const pending = fs.readdirSync(this.migrationsDir)
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]))
      .map((name) => ({ version: Number(name.split("_")[0]), name, fullPath: path.join(this.migrationsDir, name) }))
      .filter((item) => item.version > currentVersion);
    if (pending.length === 0) return [];
    if (currentVersion > 0) runVacuumBackup(this.db, this.backupsDir, `pre-migration-v${pending[0]!.version}`, this.maxBackups);

    const applied: Array<{ version: number; name: string }> = [];
    for (const m of pending) {
      const sql = fs.readFileSync(m.fullPath, "utf8");
      this.db.transaction(() => {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${m.version};`);
      })();
      this.state.migrations = [...this.state.migrations.filter((x) => x.version !== m.version), { version: m.version, name: m.name, appliedAt: nowIso() }]
        .sort((a, b) => a.version - b.version);
      this.saveStateFile();
      applied.push({ version: m.version, name: m.name });
    }
    return applied;
  }

  public getAppliedMigrations(): Array<{ version: number; name: string; appliedAt: string }> {
    if (this.state.migrations.length > 0) return [...this.state.migrations];
    const v = this.readSchemaVersion();
    return v > 0 ? [{ version: v, name: "001_core.sql", appliedAt: nowIso() }] : [];
  }

  public getTableNames(): string[] { return listTables(this.db); }

  // --- Atomic State & Permission Rules (`state.json`) + Append-Only Audit (`audit.jsonl`) ---

  public getState(key: string): string | null { return Object.prototype.hasOwnProperty.call(this.state.kv, key) ? this.state.kv[key]! : null; }
  public setState(key: string, value: string): void { this.state.kv[key] = value; this.saveStateFile(); }
  public deleteState(key: string): void { delete this.state.kv[key]; this.saveStateFile(); }

  public clearRestorePause(): void {
    this.setState("restore_paused", "false");
    this.deleteState("restore_paused_reason");
    this.appendAuditEvent({ eventType: "db.restore_pause_cleared", actor: "user", dataClass: "public", payload: {} });
  }

  public getPermissionRule(toolName: string): StoredPermissionRule | null { return this.state.permissionRules[toolName] ?? null; }
  public listPermissionRules(): StoredPermissionRule[] { return Object.values(this.state.permissionRules).sort((a, b) => a.toolName.localeCompare(b.toolName)); }
  public upsertPermissionRule(rule: StoredPermissionRule): void { this.state.permissionRules[rule.toolName] = rule; this.saveStateFile(); }

  public appendAuditEvent(params: {
    eventType: string; sessionId?: string | null; actor: AuditActor;
    dataClass?: StoredDataClass; payload?: Record<string, unknown>;
  }): AuditEventRecord {
    const record: AuditEventRecord = {
      id: ++this.auditSeq, eventType: params.eventType, sessionId: params.sessionId ?? null,
      actor: params.actor, dataClass: params.dataClass ?? "public", payload: params.payload ?? {}, createdAt: nowIso(),
    };
    try { fs.appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 }); }
    catch { /* Audit failure never blocks core execution */ }
    return record;
  }

  public listAuditEvents(limit = 50): AuditEventRecord[] {
    if (!fs.existsSync(this.auditPath)) return [];
    const lines = fs.readFileSync(this.auditPath, "utf8").trim().split("\n").filter(Boolean);
    const out: AuditEventRecord[] = [];
    for (const line of lines.slice(-Math.min(Math.max(1, limit), 500)).reverse()) {
      try { out.push(JSON.parse(line) as AuditEventRecord); } catch { /* skip partial line */ }
    }
    return out;
  }

  // --- Sessions ---

  public createSession(params: {
    kind?: SessionKind; title?: string; channel?: string; dataClass?: StoredDataClass;
    taskSpecJson?: string | null; isPrimary?: boolean;
  } = {}): SessionRecord {
    const id = newId("sess"), now = nowIso(), kind = params.kind ?? "bot";
    this.db.query(
      `INSERT INTO sessions (id, kind, title, status, channel, data_class, revision, task_spec_json, is_primary, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, 1, ?, ?, ?, ?)`
    ).run(id, kind, params.title?.trim() || (kind === "work" ? "后台工作事务" : "日常对话"),
      params.channel ?? "native", params.dataClass ?? "personal", params.taskSpecJson ?? null, params.isPrimary ? 1 : 0, now, now);
    return this.getSession(id)!;
  }

  public getSession(id: string): SessionRecord | null {
    const row = this.db.query<RawSessionRow, [string]>("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? this.mapSession(row) : null;
  }

  public getOrCreatePrimaryBotSession(): SessionRecord {
    const primary = this.db.query<RawSessionRow, []>("SELECT * FROM sessions WHERE kind = 'bot' AND is_primary = 1 ORDER BY created_at ASC LIMIT 1").get();
    if (primary) return this.mapSession(primary);
    const fallback = this.db.query<RawSessionRow, []>("SELECT * FROM sessions WHERE kind = 'bot' AND channel != 'web_sidechat' ORDER BY created_at ASC LIMIT 1").get();
    if (fallback) {
      this.db.query("UPDATE sessions SET is_primary = 1 WHERE id = ?").run(fallback.id);
      return this.getSession(fallback.id)!;
    }
    return this.createSession({ kind: "bot", title: "日常对话", channel: "native", isPrimary: true });
  }

  public listSessions(kind?: SessionKind, options: { includeSideChats?: boolean } = {}): SessionRecord[] {
    const clauses: string[] = [], args: string[] = [];
    if (kind) { clauses.push("kind = ?"); args.push(kind); }
    if (!options.includeSideChats) clauses.push("channel != 'web_sidechat'");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.query<RawSessionRow, string[]>(`SELECT * FROM sessions ${where} ORDER BY updated_at DESC`).all(...args).map((r) => this.mapSession(r));
  }

  public updateSessionTitle(id: string, title: string): SessionRecord {
    this.db.query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?").run(title.slice(0, 80), nowIso(), id);
    return this.getSession(id)!;
  }

  public updateSessionStatus(id: string, status: SessionStatus): SessionRecord {
    this.db.query("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
    return this.getSession(id)!;
  }

  public updateSessionTaskSpec(id: string, taskSpecJson: string): SessionRecord {
    this.db.query("UPDATE sessions SET task_spec_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(taskSpecJson, nowIso(), id);
    return this.getSession(id)!;
  }

  public updateSessionLockMetadata(id: string, patch: { lockedSlot?: ModelRoleSlot | null; lockedProvider?: string | null; lockedModel?: string | null }): SessionRecord {
    const cur = this.getSession(id);
    if (!cur) throw new Error(`Session not found: ${id}`);
    this.db.query("UPDATE sessions SET locked_slot = ?, locked_provider = ?, locked_model = ?, updated_at = ? WHERE id = ?").run(
      patch.lockedSlot !== undefined ? patch.lockedSlot : cur.lockedSlot,
      patch.lockedProvider !== undefined ? patch.lockedProvider : cur.lockedProvider,
      patch.lockedModel !== undefined ? patch.lockedModel : cur.lockedModel,
      nowIso(), id,
    );
    return this.getSession(id)!;
  }

  public lockSessionModel(sessionId: string, slot: ModelRoleSlot, provider: string, model: string, options: { forceRebind?: boolean } = {}): SessionRecord {
    return this.db.transaction(() => {
      const cur = this.getSession(sessionId);
      if (!cur) throw new Error(`Session not found: ${sessionId}`);
      if (!options.forceRebind && cur.lockedProvider && (cur.lockedSlot !== slot || cur.lockedProvider !== provider || cur.lockedModel !== model)) {
        throw new Error(`Session ${sessionId} is locked to ${cur.lockedSlot}/${cur.lockedProvider}/${cur.lockedModel}.`);
      }
      if (cur.lockedProvider && cur.lockedSlot === slot && cur.lockedProvider === provider && cur.lockedModel === model) return cur;
      return this.updateSessionLockMetadata(sessionId, { lockedSlot: slot, lockedProvider: provider, lockedModel: model });
    }).immediate();
  }

  public updateSessionToolClearState(id: string, patch: { cutoffMessageId?: string | null; lastModelCallAt?: string | null }): void {
    const cur = this.getSession(id);
    if (!cur) return;
    this.db.query("UPDATE sessions SET tool_clear_cutoff_message_id = ?, last_model_call_at = ? WHERE id = ?").run(
      patch.cutoffMessageId !== undefined ? patch.cutoffMessageId : (cur.toolClearCutoffMessageId ?? null),
      patch.lastModelCallAt !== undefined ? patch.lastModelCallAt : (cur.lastModelCallAt ?? null),
      id,
    );
  }

  public getSessionCompaction(sessionId: string): SessionCompaction | null {
    const row = this.db.query<{ compaction_json: string | null }, [string]>("SELECT compaction_json FROM sessions WHERE id = ?").get(sessionId);
    if (!row?.compaction_json) return null;
    try { return JSON.parse(row.compaction_json) as SessionCompaction; } catch { return null; }
  }

  public upsertSessionCompaction(input: Omit<SessionCompaction, "updatedAt"> & { updatedAt?: string }): SessionCompaction {
    const value: SessionCompaction = { ...input, updatedAt: input.updatedAt ?? nowIso() };
    this.db.query("UPDATE sessions SET compaction_json = ? WHERE id = ?").run(JSON.stringify(value), input.sessionId);
    return value;
  }

  // --- Messages & Turn Traces ---

  public insertMessage(params: {
    sessionId: string; role: MessageRole; content: string; status?: MessageStatus;
    dataClass?: StoredDataClass; metadata?: Record<string, unknown>;
  }): MessageRecord {
    const id = newId("msg"), now = nowIso();
    this.db.query("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, params.sessionId, params.role, params.content, params.status ?? "committed",
        params.dataClass ?? "personal", JSON.stringify(params.metadata ?? {}), now, now);
    this.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, params.sessionId);
    return this.getMessage(id)!;
  }

  public getMessage(id: string): MessageRecord | null {
    const row = this.db.query<RawMessageRow, [string]>("SELECT * FROM messages WHERE id = ?").get(id);
    return row ? this.mapMessage(row) : null;
  }

  public updateMessage(id: string, patch: { content?: string; status?: MessageStatus; dataClass?: StoredDataClass; metadata?: Record<string, unknown> }): MessageRecord {
    const cur = this.getMessage(id);
    if (!cur) throw new Error(`Message not found: ${id}`);
    const now = nowIso();
    this.db.query("UPDATE messages SET content = ?, status = ?, data_class = ?, metadata_json = ?, updated_at = ? WHERE id = ?").run(
      patch.content ?? cur.content, patch.status ?? cur.status, patch.dataClass ?? cur.dataClass,
      JSON.stringify(patch.metadata ? { ...cur.metadata, ...patch.metadata } : cur.metadata), now, id,
    );
    this.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, cur.sessionId);
    return this.getMessage(id)!;
  }

  public listMessages(sessionId: string): MessageRecord[] {
    return this.db.query<RawMessageRow, [string]>("SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(sessionId).map((r) => this.mapMessage(r));
  }

  public insertTurnTrace(params: {
    sessionId: string | null; messageId: string | null; roleSlot: ModelRoleSlot; provider: string; model: string;
    identityHashes: Record<string, string>; recalledMemoryIds: string[]; queryPreview: string | null;
    dataClass: StoredDataClass; inputTokens: number; cachedTokens: number; outputTokens: number;
    costUsd: number; latencyMs: number; outcomeSignal: TurnOutcomeSignal; metadata?: Record<string, unknown>;
  }): TurnTraceRecord {
    const id = newId("trc");
    this.db.query("INSERT INTO turn_traces VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, params.sessionId, params.messageId, params.roleSlot, params.provider, params.model,
      JSON.stringify(params.identityHashes), JSON.stringify(params.recalledMemoryIds), params.queryPreview,
      params.dataClass, params.inputTokens, params.cachedTokens, params.outputTokens, params.costUsd,
      params.latencyMs, params.outcomeSignal, JSON.stringify(params.metadata ?? {}), nowIso(),
    );
    return this.mapTurnTrace(this.db.query<RawTurnTraceRow, [string]>("SELECT * FROM turn_traces WHERE id = ?").get(id)!);
  }

  public listTurnTraces(limit = 50, sessionId?: string): TurnTraceRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    const rows = sessionId
      ? this.db.query<RawTurnTraceRow, [string, number]>("SELECT * FROM turn_traces WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(sessionId, safeLimit)
      : this.db.query<RawTurnTraceRow, [number]>("SELECT * FROM turn_traces ORDER BY created_at DESC, rowid DESC LIMIT ?").all(safeLimit);
    return rows.map((r) => this.mapTurnTrace(r));
  }

  public updateTurnTraceSignal(id: string, signal: TurnOutcomeSignal): void {
    this.db.query("UPDATE turn_traces SET outcome_signal = ? WHERE id = ?").run(signal, id);
  }

  public mergeTurnTraceStepMetadata(messageId: string, stepIndex: number, patch: Record<string, unknown>): void {
    for (const row of this.db.query<{ id: string; metadata_json: string }, [string]>("SELECT id, metadata_json FROM turn_traces WHERE message_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20").all(messageId)) {
      const meta = parseJsonObject(row.metadata_json);
      if (meta.stepIndex === stepIndex) {
        this.db.query("UPDATE turn_traces SET metadata_json = ? WHERE id = ?").run(JSON.stringify({ ...meta, ...patch }), row.id);
        return;
      }
    }
  }

  public replaceDatabaseFile(verifiedBackupPath: string): void {
    this.db.close();
    const tmpTarget = `${this.dbPath}.restoring.${Date.now()}`;
    fs.copyFileSync(verifiedBackupPath, tmpTarget);
    for (const suffix of ["-wal", "-shm"]) if (fs.existsSync(`${this.dbPath}${suffix}`)) fs.unlinkSync(`${this.dbPath}${suffix}`);
    fs.renameSync(tmpTarget, this.dbPath);
    this.db = this.openConnection();
    this.applyMigrations();
  }

  public close(): void { this.db.close(); }

  private mapSession(r: RawSessionRow): SessionRecord {
    return {
      id: r.id, botId: DEFAULT_BOT_ID, kind: r.kind, title: r.title, status: r.status, channel: r.channel,
      dataClass: r.data_class, revision: r.revision, taskSpecJson: r.task_spec_json, lockedSlot: r.locked_slot,
      lockedProvider: r.locked_provider, lockedModel: r.locked_model, spaceId: null, isPrimary: r.is_primary === 1,
      toolClearCutoffMessageId: r.tool_clear_cutoff_message_id, lastModelCallAt: r.last_model_call_at,
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  private mapMessage(r: RawMessageRow): MessageRecord {
    return {
      id: r.id, sessionId: r.session_id, role: r.role, content: r.content, status: r.status,
      dataClass: r.data_class, metadata: parseJsonObject(r.metadata_json), createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  private mapTurnTrace(r: RawTurnTraceRow): TurnTraceRecord {
    return {
      id: r.id, sessionId: r.session_id, messageId: r.message_id, roleSlot: r.role_slot, provider: r.provider,
      model: r.model, identityHashes: parseJsonObject(r.identity_hashes_json) as Record<string, string>,
      recalledMemoryIds: parseJsonStringArray(r.recalled_memory_ids_json), queryPreview: r.query_preview,
      dataClass: r.data_class, inputTokens: r.input_tokens, cachedTokens: r.cached_tokens, outputTokens: r.output_tokens,
      costUsd: r.cost_usd, latencyMs: r.latency_ms, outcomeSignal: r.outcome_signal,
      metadata: parseJsonObject(r.metadata_json), createdAt: r.created_at,
    };
  }
}

export class BackupService {
  constructor(private readonly db: KernelDatabase, private readonly maxBackups = db.maxBackups) {}

  public createBackup(reason = "manual"): BackupInfo {
    const info = runVacuumBackup(this.db.raw, this.db.backupsDir, reason, this.maxBackups);
    this.db.appendAuditEvent({ eventType: "db.backup_created", actor: "kernel", dataClass: "public", payload: { filename: info.filename, sizeBytes: info.sizeBytes, reason: info.reason } });
    return info;
  }

  public listBackups(): BackupInfo[] { return listBackupFiles(this.db.backupsDir); }
  public verifyBackup(backupPath: string): BackupVerificationResult { return verifyBackupFile(backupPath); }

  public resolveManagedBackup(filename: string): string {
    const base = path.basename(filename);
    if (base !== filename || !base.endsWith(".sqlite")) throw new Error(`Invalid backup filename: ${filename}`);
    const candidate = path.resolve(this.db.backupsDir, base);
    if (!candidate.startsWith(`${this.db.backupsDir}${path.sep}`)) throw new Error(`Backup path escapes backups directory: ${filename}`);
    return candidate;
  }

  /** Safe restore: verifies target, takes pre-restore snapshot, swaps DB, and pauses active work sessions (`restore_paused = true`). */
  public restoreFromBackup(backupPath: string): RestoreResult {
    const resolved = path.resolve(backupPath);
    const verification = verifyBackupFile(resolved);
    if (!verification.ok) throw new Error(`Cannot restore invalid backup (${resolved}): ${verification.error ?? verification.integrity}`);
    const preRestore = runVacuumBackup(this.db.raw, this.db.backupsDir, "pre-restore", this.maxBackups);
    this.db.replaceDatabaseFile(resolved);

    const now = nowIso();
    let pausedWorkSessions = 0, interruptedStreamingMessages = 0, recoveredBudgetReservations = 0;
    this.db.raw.transaction(() => {
      pausedWorkSessions = this.db.raw.query("UPDATE sessions SET status = 'paused', updated_at = ? WHERE kind = 'work' AND status = 'active'").run(now).changes;
      interruptedStreamingMessages = this.db.raw.query("UPDATE messages SET status = 'interrupted', updated_at = ? WHERE status = 'streaming'").run(now).changes;
      recoveredBudgetReservations = this.db.raw.query("UPDATE budget_ledger SET status = 'stale_recovered', settled_at = ? WHERE status = 'reserved'").run(now).changes;
      this.db.raw.query("UPDATE approvals_executions SET status = 'unknown', error_text = 'Restored from backup while pending', updated_at = ? WHERE record_kind = 'execution' AND status = 'pending'").run(now);
      this.db.setState("restore_paused", "true");
      this.db.setState("restore_paused_reason", `已于 ${now} 从备份 ${path.basename(resolved)} 恢复；所有未完成后台事务已默认暂停，请核实后手动恢复。`);
      this.db.appendAuditEvent({
        eventType: "db.restored_paused", actor: "kernel", dataClass: "public",
        payload: { restoredFrom: path.basename(resolved), preRestoreBackup: preRestore.filename, pausedWorkSessions, interruptedStreamingMessages, recoveredBudgetReservations },
      });
    })();
    return { restoredFrom: resolved, preRestoreBackupPath: preRestore.path, pausedWorkSessions, interruptedStreamingMessages, recoveredBudgetReservations };
  }
}

/** Deterministic startup recovery: marks crashed streaming messages interrupted, settles stale budget holds, marks pending tools unknown. */
export function runStartupRecovery(db: KernelDatabase): RecoveryReport {
  const now = nowIso();
  let interruptedMessagesRecovered = 0, staleBudgetReservationsRecovered = 0;
  db.raw.transaction(() => {
    for (const row of db.raw.query<{ id: string; session_id: string; metadata_json: string }, []>("SELECT id, session_id, metadata_json FROM messages WHERE status = 'streaming'").all()) {
      const meta = { ...parseJsonObject(row.metadata_json), interruptedReason: "process_restart", recoveredAt: now };
      db.raw.query("UPDATE messages SET status = 'interrupted', metadata_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now, row.id);
      db.appendAuditEvent({ eventType: "recovery.streaming_interrupted", sessionId: row.session_id, actor: "kernel", dataClass: "public", payload: { messageId: row.id, reason: "process_restart" } });
      interruptedMessagesRecovered += 1;
    }
    staleBudgetReservationsRecovered = db.raw.query("UPDATE budget_ledger SET status = 'stale_recovered', settled_at = ? WHERE status = 'reserved'").run(now).changes;
    if (staleBudgetReservationsRecovered > 0) {
      db.appendAuditEvent({ eventType: "recovery.stale_budget_recovered", actor: "kernel", dataClass: "public", payload: { count: staleBudgetReservationsRecovered } });
    }
    const pendingTools = db.raw.query("UPDATE approvals_executions SET status = 'unknown', error_text = 'Process restarted while pending', updated_at = ? WHERE record_kind = 'execution' AND status = 'pending'").run(now).changes;
    if (pendingTools > 0) {
      db.appendAuditEvent({ eventType: "recovery.pending_tools_marked_unknown", actor: "kernel", dataClass: "public", payload: { count: pendingTools } });
    }
  })();
  return {
    interruptedMessagesRecovered, staleBudgetReservationsRecovered,
    restorePaused: db.getState("restore_paused") === "true",
    restorePausedReason: db.getState("restore_paused_reason") || null,
  };
}
