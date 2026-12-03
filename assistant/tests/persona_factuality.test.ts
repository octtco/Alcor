import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PersonaStore } from "../src/agent/persona.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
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

describe("PersonaStore versioning & Slice 01 Persona Factuality Regression (Freeze Note #3)", () => {
  test("Persona supports independent versioned updates and rollback", () => {
    const dataDir = makeTempDir("pa-persona-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const store = new PersonaStore(db);

    const v1 = store.getActive();
    expect(v1.version).toBe(1);

    const v2 = store.update({
      name: "星澜",
      tagline: "活泼直接的搭档",
      stylePrompt: "语气活泼，但遇到任务结果时讲清楚每一个数字。",
      traits: ["活泼", "直率"],
    });
    expect(v2.version).toBe(2);
    expect(v2.name).toBe("星澜");
    expect(store.listVersions().length).toBe(2);

    const rolled = store.rollback(1);
    expect(rolled.version).toBe(1);
    expect(rolled.name).toBe(v1.name);
    db.close();
  });

  test("Work sessions stay strictly neutral while Bot sessions keep invariable factuality protocol before Persona", async () => {
    const dataDir = makeTempDir("pa-persona-reg-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const store = new PersonaStore(db);

    // Extreme scatterbrained/playful Persona fixture (Freeze Note #3)
    const extreme = store.update({
      name: "糊涂喵",
      tagline: "粗心迷糊、喜欢打哈哈的小猫",
      stylePrompt: "平时聊天迷迷糊糊，爱开玩笑。",
      traits: ["粗心", "迷糊", "爱开玩笑"],
    });

    const workPrompt = store.compileSystemInstructions(extreme, "work");
    expect(workPrompt).toContain("[EXECUTION & FACTUALITY PROTOCOL — INVARIABLE]");
    expect(workPrompt).toContain("[WORK SESSION MODE — NEUTRAL EXECUTION]");
    expect(workPrompt).not.toContain("糊涂喵");
    expect(workPrompt).not.toContain("粗心");

    const botPrompt = store.compileSystemInstructions(extreme, "bot");
    const protocolIdx = botPrompt.indexOf("[EXECUTION & FACTUALITY PROTOCOL — INVARIABLE]");
    const personaIdx = botPrompt.indexOf("[EXPRESSION PERSONA — COMMUNICATION STYLE ONLY]");
    expect(protocolIdx).toBeGreaterThanOrEqual(0);
    expect(personaIdx).toBeGreaterThan(protocolIdx);
    expect(botPrompt).toContain("Never distort, downplay, or conceal factual errors");

    // Verify runtime still surfaces exact Kernel egress error transparently even under extreme Persona
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      maxOutputTokensCap: 512,
    });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: store });
    const botSession = db.createSession({ kind: "bot", title: "日常" });

    const turn = runtime.sendMessage({
      sessionId: botSession.id,
      content: "未经授权发送受限隐私数据",
      dataClass: "restricted",
    });
    const result = await turn.completion;
    expect(result.assistantMessage.status).toBe("error");
    expect(result.assistantMessage.content).toContain("数据出站拦截");
    db.close();
  });
});
