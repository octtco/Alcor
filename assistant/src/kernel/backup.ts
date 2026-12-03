import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { BackupInfo, BackupVerificationResult } from "../types.ts";
import type { KernelDatabase } from "./db.ts";

export interface RestoreResult {
  restoredFrom: string;
  preRestoreBackupPath: string;
  pausedWorkSessions: number;
  interruptedStreamingMessages: number;
  recoveredBudgetReservations: number;
}

function sanitizeBackupReason(reason: string): string {
  const cleaned = reason.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "manual";
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    "-",
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    "-",
    pad(date.getUTCMilliseconds(), 3),
  ].join("");
}

/**
 * Verifies a SQLite backup file in readonly mode using `PRAGMA integrity_check`
 * and verifies that core migration/session tables exist.
 */
export function verifyBackupFile(backupPath: string): BackupVerificationResult {
  const resolved = path.resolve(backupPath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, integrity: "missing", tables: [], error: "Backup file does not exist" };
  }

  let checkDb: Database | null = null;
  try {
    checkDb = new Database(resolved, { readonly: true });
    const integrityRow = checkDb
      .query<{ integrity_check: string }, []>("PRAGMA integrity_check;")
      .get();
    const integrity = integrityRow?.integrity_check ?? "unknown";
    const tableRows = checkDb
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .all();
    const tables = tableRows.map((r) => r.name);

    const hasCoreTables = tables.includes("schema_migrations") && tables.includes("sessions");
    const ok = integrity === "ok" && hasCoreTables;
    return {
      ok,
      integrity,
      tables,
      error: ok ? undefined : `Integrity=${integrity}, hasCoreTables=${String(hasCoreTables)}`,
    };
  } catch (err) {
    return {
      ok: false,
      integrity: "error",
      tables: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    checkDb?.close();
  }
}

export function listBackupFiles(backupsDir: string): BackupInfo[] {
  if (!fs.existsSync(backupsDir)) return [];
  const files = fs
    .readdirSync(backupsDir)
    .filter((f) => f.endsWith(".sqlite"))
    .sort()
    .reverse();

  const result: BackupInfo[] = [];
  for (const filename of files) {
    const fullPath = path.join(backupsDir, filename);
    try {
      const stat = fs.statSync(fullPath);
      const match = /^assistant-\d{8}-\d{6}-\d{3}-(.+)\.sqlite$/.exec(filename);
      result.push({
        filename,
        path: fullPath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        reason: match?.[1] ?? "unknown",
      });
    } catch {
      // Ignore files deleted concurrently
    }
  }
  return result;
}

export function pruneBackupFiles(backupsDir: string, maxBackups: number): void {
  const backups = listBackupFiles(backupsDir);
  if (backups.length <= maxBackups) return;
  for (const old of backups.slice(maxBackups)) {
    try {
      fs.unlinkSync(old.path);
    } catch {
      // Ignore already-deleted files
    }
  }
}

/**
 * Low-level consistent snapshot using `VACUUM INTO`, followed immediately by integrity verification
 * and retention pruning. Safe to run under active WAL mode.
 */
export function runVacuumBackup(
  rawDb: Database,
  backupsDir: string,
  reason: string,
  maxBackups: number
): BackupInfo {
  fs.mkdirSync(backupsDir, { recursive: true });
  const now = new Date();
  const cleanReason = sanitizeBackupReason(reason);
  const filename = `assistant-${formatBackupTimestamp(now)}-${cleanReason}.sqlite`;
  const targetPath = path.join(backupsDir, filename);
  const escapedPath = targetPath.replace(/'/g, "''");

  rawDb.exec(`VACUUM INTO '${escapedPath}';`);

  const verification = verifyBackupFile(targetPath);
  if (!verification.ok) {
    try {
      fs.unlinkSync(targetPath);
    } catch {
      // Ignore cleanup failure
    }
    throw new Error(`Backup verification failed: ${verification.error ?? verification.integrity}`);
  }

  pruneBackupFiles(backupsDir, Math.max(1, maxBackups));

  const stat = fs.statSync(targetPath);
  return {
    filename,
    path: targetPath,
    sizeBytes: stat.size,
    createdAt: now.toISOString(),
    reason: cleanReason,
  };
}

/**
 * High-level backup & safe restore coordinator bound to a KernelDatabase instance.
 */
export class BackupService {
  constructor(
    private readonly db: KernelDatabase,
    private readonly maxBackups: number = 10
  ) {}

  public createBackup(reason = "manual"): BackupInfo {
    const info = runVacuumBackup(this.db.raw, this.db.backupsDir, reason, this.maxBackups);
    this.db.setState("last_backup_at", info.createdAt);
    this.db.appendAuditEvent({
      eventType: "db.backup_created",
      actor: "kernel",
      dataClass: "public",
      payload: { filename: info.filename, reason: info.reason, sizeBytes: info.sizeBytes },
    });
    return info;
  }

  public listBackups(): BackupInfo[] {
    return listBackupFiles(this.db.backupsDir);
  }

  public verifyBackup(backupPath: string): BackupVerificationResult {
    return verifyBackupFile(backupPath);
  }

  /**
   * Resolves a backup filename inside `backupsDir` safely (prevents path traversal).
   */
  public resolveManagedBackup(filename: string): string {
    const base = path.basename(filename);
    if (base !== filename || !base.endsWith(".sqlite")) {
      throw new Error(`Invalid backup filename: ${filename}`);
    }
    const candidate = path.resolve(this.db.backupsDir, base);
    if (!candidate.startsWith(`${this.db.backupsDir}${path.sep}`)) {
      throw new Error(`Backup path escapes backups directory: ${filename}`);
    }
    return candidate;
  }

  /**
   * Restores a verified backup with Freeze Note #1 safety discipline:
   * - Verifies target backup before modifying anything.
   * - Captures a pre-restore safety snapshot of the current DB.
   * - Atomically swaps DB file and removes stale WAL/SHM sidecars.
   * - Re-applies migrations, sets `restore_paused = true`, pauses active `work` sessions,
   *   marks `streaming` messages as `interrupted`, and marks `reserved` budget rows as `stale_recovered`.
   */
  public restoreFromBackup(backupPath: string): RestoreResult {
    const resolvedBackup = path.resolve(backupPath);
    const verification = verifyBackupFile(resolvedBackup);
    if (!verification.ok) {
      throw new Error(`Cannot restore invalid backup (${resolvedBackup}): ${verification.error ?? verification.integrity}`);
    }

    const preRestore = runVacuumBackup(this.db.raw, this.db.backupsDir, "pre-restore", this.maxBackups);

    this.db.replaceDatabaseFile(resolvedBackup);

    const now = new Date().toISOString();
    let pausedWorkSessions = 0;
    let interruptedStreamingMessages = 0;
    let recoveredBudgetReservations = 0;

    const finalize = this.db.raw.transaction(() => {
      pausedWorkSessions = this.db.raw
        .query("UPDATE sessions SET status = 'paused', updated_at = ? WHERE kind = 'work' AND status = 'active'")
        .run(now).changes;

      interruptedStreamingMessages = this.db.raw
        .query("UPDATE messages SET status = 'interrupted', updated_at = ? WHERE status = 'streaming'")
        .run(now).changes;

      recoveredBudgetReservations = this.db.raw
        .query("UPDATE budget_ledger SET status = 'stale_recovered', settled_at = ? WHERE status = 'reserved'")
        .run(now).changes;

      const hasToolExec = this.db.raw
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tool_executions'"
        )
        .get();
      if (hasToolExec) {
        this.db.raw
          .query("UPDATE tool_executions SET status = 'unknown', error_text = 'Restored from backup while pending', updated_at = ? WHERE status = 'pending'")
          .run(now);
      }

      const reasonText = `已于 ${now} 从备份 ${path.basename(resolvedBackup)} 恢复；为防重复触发历史外部操作，所有未完成后台事务与外部调度已默认暂停，请核实状态后手动恢复。`;
      this.db.setState("restore_paused", "true");
      this.db.setState("restore_paused_reason", reasonText);

      this.db.appendAuditEvent({
        eventType: "db.restored_paused",
        actor: "kernel",
        dataClass: "public",
        payload: {
          restoredFrom: path.basename(resolvedBackup),
          preRestoreBackup: preRestore.filename,
          pausedWorkSessions,
          interruptedStreamingMessages,
          recoveredBudgetReservations,
        },
      });
    });

    finalize();

    return {
      restoredFrom: resolvedBackup,
      preRestoreBackupPath: preRestore.path,
      pausedWorkSessions,
      interruptedStreamingMessages,
      recoveredBudgetReservations,
    };
  }
}
