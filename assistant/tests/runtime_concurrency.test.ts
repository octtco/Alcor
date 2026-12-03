import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PersonaStore } from "../src/agent/persona.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
import { SessionConcurrencyController } from "../src/agent/scheduler_lock.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";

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

describe("Runtime concurrency, foreground priority, streaming abort & restricted title hygiene", () => {
  test("Same session serializes strictly while foreground slot is never starved by saturated background tasks", async () => {
    const controller = new SessionConcurrencyController(3); // 2 background max, 1 reserved foreground
    const timeline: string[] = [];

    // Per-session strict serialization check
    let activeInSameSession = 0;
    let maxOverlapInSameSession = 0;
    const sameSessionRuns = [1, 2].map((i) =>
      controller.runInSession("sess_serial", "foreground", async () => {
        activeInSameSession += 1;
        maxOverlapInSameSession = Math.max(maxOverlapInSameSession, activeInSameSession);
        timeline.push(`serial-start-${i}`);
        await Bun.sleep(25);
        timeline.push(`serial-end-${i}`);
        activeInSameSession -= 1;
      })
    );
    await Promise.all(sameSessionRuns);
    expect(maxOverlapInSameSession).toBe(1);
    expect(timeline).toEqual(["serial-start-1", "serial-end-1", "serial-start-2", "serial-end-2"]);

    // Saturate both background slots (2/2) + queue a 3rd background task -> foreground MUST finish immediately!
    let releaseBg1!: () => void;
    let releaseBg2!: () => void;
    const bg1Done = new Promise<void>((r) => {
      releaseBg1 = r;
    });
    const bg2Done = new Promise<void>((r) => {
      releaseBg2 = r;
    });

    const pBg1 = controller.runInSession("work_1", "background", () => bg1Done);
    const pBg2 = controller.runInSession("work_2", "background", () => bg2Done);
    let bg3Started = false;
    const pBg3 = controller.runInSession("work_3", "background", async () => {
      bg3Started = true;
    });

    await Bun.sleep(15);
    expect(controller.getStats().activeBackground).toBe(2);
    expect(controller.getStats().queuedBackground).toBe(1);
    expect(bg3Started).toBe(false);

    let fgCompletedWhileBgBlocked = false;
    await controller.runInSession("bot_main", "foreground", async () => {
      fgCompletedWhileBgBlocked = true;
    });
    expect(fgCompletedWhileBgBlocked).toBe(true);
    expect(bg3Started).toBe(false);

    releaseBg1();
    releaseBg2();
    await Promise.all([pBg1, pBg2, pBg3]);
    expect(bg3Started).toBe(true);
  });

  test("Immediate abort control channel interrupts streaming cleanly and preserves partial content", async () => {
    const dataDir = makeTempDir("pa-abort-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const personaStore = new PersonaStore(db);
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const slowMock = new MockModelProvider({
      chunkDelayMs: 30,
      responseBuilder: () => "这是一段用于测试流式生成中途立即中断的足够长的文本内容，确保至少能产生多个分块。",
    });
    const gateway = new KernelGateway({ db, budget, provider: slowMock, maxOutputTokensCap: 512 });
    const runtime = new AssistantRuntime({ db, gateway, personaStore });

    const session = db.createSession({ kind: "bot", title: "中断测试" });
    const turn = runtime.sendMessage({ sessionId: session.id, content: "请长回复" });

    // Wait for a couple chunks to arrive, then abort immediately
    await Bun.sleep(95);
    const aborted = runtime.abortSession(session.id);
    expect(aborted).toBe(true);

    const res = await turn.completion;
    expect(res.aborted).toBe(true);
    expect(res.assistantMessage.status).toBe("interrupted");
    expect(res.assistantMessage.content.length).toBeGreaterThan(0);

    const stored = db.getMessage(res.assistantMessage.id);
    expect(stored?.status).toBe("interrupted");
    db.close();
  });

  test("Restricted first message never leaks sensitive text into auto-generated session title (Freeze Note #4)", async () => {
    const dataDir = makeTempDir("pa-title-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const personaStore = new PersonaStore(db);
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      maxOutputTokensCap: 512,
    });
    const runtime = new AssistantRuntime({ db, gateway, personaStore });

    const session = db.createSession({ kind: "bot", title: "新对话" });
    const turn = runtime.sendMessage({
      sessionId: session.id,
      content: "超级私密的病历诊断记录内容",
      dataClass: "restricted",
      allowRestrictedModelEgress: true,
    });
    await turn.completion;

    const updated = db.getSession(session.id)!;
    expect(updated.title).not.toContain("病历");
    expect(updated.title).toContain("受限会话");
    db.close();
  });
});
