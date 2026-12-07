import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PersonaStore } from "../src/agent/persona.ts";
import { IdentityStore } from "../src/agent/identity.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { AssistantRuntime, COMPANION_PROTOCOL_PREFIX } from "../src/agent/runtime.ts";
import { WorkSessionManager } from "../src/agent/work_sessions.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";
import type { ModelProvider, ModelProviderRequest } from "../src/types.ts";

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

  test("IdentityStore separates Companion persona from Worker AGENTS.md and Companion digests full Worker output", async () => {
    const dataDir = makeTempDir("pa-companion-worker-split-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const persona = new PersonaStore(db);
    const ledger = new SideEffectLedger(db);
    const identity = new IdentityStore(db, ledger);

    const botPrompt = identity.compileSystemInstructions(COMPANION_PROTOCOL_PREFIX, "bot");
    expect(botPrompt).toContain("[SOUL.md]");
    expect(botPrompt).toContain("[STYLE.md]");
    expect(botPrompt).toContain("[USER.md]");
    expect(botPrompt).toContain("[COMPANION FACTUALITY GUARDRAIL]");
    expect(botPrompt).not.toContain("[AGENTS.md]");
    expect(botPrompt).not.toContain("[LOW-PRIORITY COGNITIVE MATERIAL");

    const workPrompt = identity.compileSystemInstructions(persona.compileSystemInstructions(persona.getActive(), "work"), "work");
    expect(workPrompt).toContain("[AGENTS.md]");
    expect(workPrompt).toContain("[WORK SESSION MODE — NEUTRAL EXECUTION]");
    expect(workPrompt).not.toContain("[SOUL.md]");
    expect(workPrompt).not.toContain("[STYLE.md]");
    expect(workPrompt).not.toContain("[USER.md]");

    const captured: ModelProviderRequest[] = [];
    const provider: ModelProvider = {
      name: "split-capture",
      model: "test",
      isMock: true,
      async *stream(req) {
        captured.push(req);
        const text = req.instructions.includes("[WORK SESSION MODE")
          ? "完整调研结果：发现 3 个关键瓶颈，核心指标提升 42%。"
          : "我帮你把调研跑完了，一共定位到 3 个关键瓶颈，核心指标能提升 42%，报告我也存好了。";
        yield { type: "completed", text, usage: { inputTokens: 30, cachedTokens: 0, outputTokens: 15, estimatedCostUsd: 0 } };
      },
    };
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({ db, budget, provider, maxOutputTokensCap: 512 });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: persona, identityStore: identity });
    const workMgr = new WorkSessionManager(db, ledger, runtime, gateway, undefined, identity, persona);

    const botSession = db.createSession({ kind: "bot", title: "主对话" });
    const { completion } = workMgr.spawnWorkSession({
      parentSessionId: botSession.id,
      title: "性能调研",
      goal: "分析系统瓶颈",
      fromCompanionTool: true,
    });
    await completion;

    expect(captured).toHaveLength(2);
    expect(captured[0]!.instructions).toContain("[WORK SESSION MODE — NEUTRAL EXECUTION]");
    expect(captured[1]!.instructions).toContain("[WORKER RESULT HANDOFF]");
    const handoffMsg = captured[1]!.messages.at(-1)?.content ?? "";
    expect(handoffMsg).toContain("发现 3 个关键瓶颈，核心指标提升 42%");

    const parentMsgs = db.listMessages(botSession.id);
    // No robotic spawn announcement when spawned from Companion tool; only the Companion-digested final report!
    expect(parentMsgs).toHaveLength(1);
    expect(parentMsgs[0]!.content).toContain("3 个关键瓶颈");
    expect(parentMsgs[0]!.content).not.toContain("详细真实状态见上方结构化事实卡片");
    expect(parentMsgs[0]!.metadata.factCard?.kind).toBe("work_session");
    db.close();
  });
});
