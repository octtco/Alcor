import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BackupService } from "../src/kernel/backup.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { runStartupRecovery } from "../src/kernel/recovery.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("KernelDatabase, incremental migrations, hot backup & safe restore", () => {
  test("Slice 01 creates only required core tables and runs pre-migration backup on schema upgrade", () => {
    const dataDir = makeTempDir("pa-mig-data-");
    const customMigDir = makeTempDir("pa-mig-sql-");
    fs.copyFileSync(
      path.join(MIGRATIONS_DIR, "001_slice01_core.sql"),
      path.join(customMigDir, "001_slice01_core.sql")
    );

    const db1 = new KernelDatabase({ dataDir, migrationsDir: customMigDir });
    const tables = db1.raw
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      .all()
      .map((r) => r.name);

    expect(tables).toEqual([
      "audit_events",
      "budget_ledger",
      "messages",
      "persona_versions",
      "schema_migrations",
      "sessions",
      "system_state",
    ]);
    expect(db1.getAppliedMigrations().map((m) => m.version)).toEqual([1]);
    db1.close();

    // Add migration 002 and reopen -> should auto-create a pre-migration backup
    fs.writeFileSync(
      path.join(customMigDir, "002_test_addon.sql"),
      "CREATE TABLE IF NOT EXISTS test_addon (id INTEGER PRIMARY KEY);"
    );

    const db2 = new KernelDatabase({ dataDir, migrationsDir: customMigDir });
    const backupService = new BackupService(db2);
    const backups = backupService.listBackups();
    expect(backups.length).toBe(1);
    expect(backups[0]!.reason).toBe("pre-migration-v2");
    expect(db2.getAppliedMigrations().map((m) => m.version)).toEqual([1, 2]);
    db2.close();
  });

  test("Startup recovery marks crashed streaming messages as interrupted and cleans dangling budget reservations", () => {
    const dataDir = makeTempDir("pa-recovery-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const session = db.createSession({ kind: "bot", title: "恢复测试" });

    const committed = db.insertMessage({
      sessionId: session.id,
      role: "user",
      content: "这条已提交的历史消息重启后必须在",
      status: "committed",
    });
    const crashed = db.insertMessage({
      sessionId: session.id,
      role: "assistant",
      content: "生成到一半突然进程崩溃...",
      status: "streaming",
    });

    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    budget.reserve({ sessionId: session.id, provider: "openai", model: "gpt-4.1", reserveUsd: 0.05 });
    db.close();

    // Simulate process restart
    const reopened = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const report = runStartupRecovery(reopened);

    expect(report.interruptedMessagesRecovered).toBe(1);
    expect(report.staleBudgetReservationsRecovered).toBe(1);
    expect(report.restorePaused).toBe(false);

    expect(reopened.getMessage(committed.id)?.status).toBe("committed");
    expect(reopened.getMessage(crashed.id)?.status).toBe("interrupted");
    expect(reopened.getMessage(crashed.id)?.metadata.interruptedReason).toBe("process_restart");

    const postBudget = new BudgetLedger(reopened, { dailyLimitUsd: 5, turnLimitUsd: 1 }).getSummary();
    expect(postBudget.reservedUsd).toBe(0);
    reopened.close();
  });

  test("Consistent VACUUM INTO backup, retention pruning, verification, and safe restore pause mode", () => {
    const dataDir = makeTempDir("pa-backup-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR, maxBackups: 3 });
    const backups = new BackupService(db, 3);

    const botSession = db.createSession({ kind: "bot", title: "日常聊天" });
    const workSession = db.createSession({ kind: "work", title: "后台调研任务" });
    db.insertMessage({
      sessionId: botSession.id,
      role: "user",
      content: "备份前的记录",
      status: "committed",
    });
    db.insertMessage({
      sessionId: botSession.id,
      role: "assistant",
      content: "备份时未完成的流",
      status: "streaming",
    });

    const snap = backups.createBackup("checkpoint-1");
    expect(backups.verifyBackup(snap.path).ok).toBe(true);

    // Add newer message AFTER backup
    const afterMsg = db.insertMessage({
      sessionId: botSession.id,
      role: "user",
      content: "备份之后的新消息",
      status: "committed",
    });
    expect(db.getMessage(afterMsg.id)).not.toBeNull();

    // Path traversal guard
    expect(() => backups.resolveManagedBackup("../assistant.sqlite")).toThrow();

    // Safe restore (Freeze Note #1)
    const restoreRes = backups.restoreFromBackup(snap.path);
    expect(restoreRes.pausedWorkSessions).toBe(1);
    expect(restoreRes.interruptedStreamingMessages).toBe(1);
    expect(fs.existsSync(restoreRes.preRestoreBackupPath)).toBe(true);

    // Post-backup message is gone, restored work session is PAUSED, and restore_paused flag is active
    expect(db.getMessage(afterMsg.id)).toBeNull();
    expect(db.getSession(workSession.id)?.status).toBe("paused");
    expect(db.getState("restore_paused")).toBe("true");

    // Pruning respects maxBackups
    backups.createBackup("extra-1");
    backups.createBackup("extra-2");
    backups.createBackup("extra-3");
    expect(backups.listBackups().length).toBeLessThanOrEqual(3);

    db.clearRestorePause();
    expect(db.getState("restore_paused")).toBe("false");
    db.close();
  });
});
