import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../src/agent/memory.ts";
import { PersonaStore } from "../src/agent/persona.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { RoutineScheduler } from "../src/agent/routines.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
import { InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Slice 05: Deterministic Routines, 5-Class Mac Sleep Recovery, Daily Brief & Global Kill Switch", () => {
  test("Global background pause switch halts routines; quiet hours & wake sleep policies prevent notification storms", async () => {
    const dataDir = makeTempDir("pa-s05-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const persona = new PersonaStore(db);
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      maxOutputTokensCap: 256,
    });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: persona });
    const memory = new MemoryStore(db);
    const pim = new InMemoryPimBackend();
    const scheduler = new RoutineScheduler(db, memory, pim, runtime, {
      quietHoursStartHour: 23,
      quietHoursEndHour: 7,
      dailyNotificationCap: 2,
      briefCatchupWindowHours: 4,
    });

    const routines = scheduler.listRoutines();
    expect(routines.length).toBe(2);
    const brief = routines.find((r) => r.category === "daily_brief")!;
    const consolidation = routines.find((r) => r.category === "consolidation")!;

    // Add an exploration routine to verify wake-skip rule
    const explore = scheduler.createRoutine({
      name: "自主探索（测试）",
      category: "exploration",
      scheduleKind: "interval_minutes",
      scheduleValue: "60",
      enabled: true,
    });

    // Simulate Mac waking up 8 hours later at 17:00 (overdue > 4h brief window)
    const wakeTime = new Date(2026, 11, 2, 17, 0, 0);
    const overdueTime = new Date(2026, 11, 2, 9, 0, 0).toISOString();
    db.raw.query("UPDATE routines SET next_run_at = ?").run(overdueTime);

    // First prime lastTickMs to 8 hours earlier
    await scheduler.tick(new Date(2026, 11, 2, 8, 50, 0));
    db.raw.query("UPDATE routines SET next_run_at = ?").run(overdueTime);

    const wakeRes = await scheduler.tick(wakeTime);
    expect(wakeRes.wakeDetected).toBe(true);

    // Daily brief overdue 8h > 4h catchup window -> skipped cleanly (no storm!)
    expect(wakeRes.runs.find((r) => r.routineId === brief.id)?.status).toBe("skipped_sleep_policy");
    // Exploration always skipped on wake
    expect(wakeRes.runs.find((r) => r.routineId === explore.id)?.status).toBe("skipped_sleep_policy");
    // Consolidation coalesced into 1 run
    expect(wakeRes.runs.find((r) => r.routineId === consolidation.id)?.status).toBe("completed");

    // Global kill switch (Freeze Note #6) halts all background routines & work sessions
    scheduler.setGlobalBackgroundPaused(true);
    db.raw.query("UPDATE routines SET next_run_at = ?").run(new Date(2026, 11, 2, 17, 1, 0).toISOString());
    const pausedTick = await scheduler.tick(new Date(2026, 11, 2, 17, 2, 0));
    expect(pausedTick.runs.every((r) => r.status === "skipped_paused")).toBe(true);

    // Work session refuses to run while global pause is ON
    const workSess = db.createSession({ kind: "work", title: "测试后台" });
    expect(() => runtime.sendMessage({ sessionId: workSess.id, content: "run" })).toThrow(/Global background pause/);

    // Resume & run Daily Brief manually -> posts to Chat with StructuredFactCard and NEVER pollutes Inbox!
    scheduler.setGlobalBackgroundPaused(false);
    const inboxLedger = new SideEffectLedger(db);
    expect(inboxLedger.listApprovals("pending").length).toBe(0);

    const briefRun = await scheduler.runNow(brief.id, new Date(2026, 11, 2, 9, 5, 0));
    expect(briefRun.status).toBe("completed");
    expect(inboxLedger.listApprovals("pending").length).toBe(0);

    const botSess = db.listSessions("bot")[0]!;
    const msgs = db.listMessages(botSess.id);
    expect(msgs.some((m) => m.metadata.routineBrief === true && Boolean(m.metadata.factCard))).toBe(true);

    db.close();
  });
});
