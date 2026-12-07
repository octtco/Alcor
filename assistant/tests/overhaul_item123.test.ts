import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { bootstrapAssistant } from "../src/main.ts";
import { createWebTools } from "../src/agent/tools/web_tools.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { PermissionPolicyStore } from "../src/kernel/policy.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";
import { KernelToolGateway } from "../src/kernel/tool_gateway.ts";
import type { ModelProvider, ModelProviderRequest } from "../src/types.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function setupApp(replyFn?: (req: ModelProviderRequest) => string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-overhaul-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests: ModelProviderRequest[] = [];
  const provider: ModelProvider = {
    name: "overhaul-test",
    model: "test-v1",
    isMock: true,
    async *stream(req) {
      requests.push({ ...req, messages: req.messages.slice(), items: req.items?.slice() });
      const text = replyFn ? replyFn(req) : "ok";
      yield {
        type: "completed",
        text,
        usage: { inputTokens: 40, cachedTokens: 10, outputTokens: 12, estimatedCostUsd: 0 },
      };
    },
  };
  const app = bootstrapAssistant(
    {
      ...loadConfig([], {}),
      dataDir: path.join(root, "data"),
      migrationsDir: MIGRATIONS_DIR,
      webDir: root,
      host: "127.0.0.1",
      port: 0,
      providerMode: "mock",
    },
    {
      provider,
      sandboxRoot: path.join(root, "sandbox"),
      disableBackgroundTimers: true,
      env: { ASSISTANT_PIM_BACKEND: "memory" },
      secretStore: { kind: "local_file", get: () => null, set: () => {}, delete: () => {} },
    }
  );
  cleanups.push(app.shutdown);
  return { app, root, requests };
}

describe("Overhaul Items 1-3: subjective wake, side chat, space context, clarification resume, web tools, aliases", () => {
  test("subjective event wake preserves route_space preview, obeys guardrails, and followup_timer speaks to targetSessionId", async () => {
    let mode: "chat" | "silent" | "timer" = "chat";
    const { app, requests } = setupApp((req) => {
      const prompt = req.messages.at(-1)?.content ?? "";
      if (mode === "silent") return JSON.stringify({ decision: "silent", text: "只是噪音，不用打扰" });
      if (mode === "timer" && prompt.includes("自设闹钟到期唤醒")) {
        return JSON.stringify({ decision: "chat", text: "到点了，我来提醒你看看刚聊的方案。" });
      }
      if (prompt.includes("Slow Path 唤醒")) {
        return JSON.stringify({ decision: "chat", text: "看到你的空间有新 PR 线索了，要不要我现在帮你看一下？" });
      }
      return "正常对话回复";
    });

    const primary = app.db.getOrCreatePrimaryBotSession();
    const space = app.spaces.createSpace({ title: "前端重构", briefMarkdown: "迁移到新组件库" });
    app.db.setState("proactive_outreach_enabled", "true");
    app.fastPath.createRule({
      name: "PR 线索进空间",
      source: "github",
      threadPattern: "pr:*",
      action: "route_space",
      targetSpaceId: space.id,
    });
    app.fastPath.ingestTrigger({
      source: "github",
      threadKey: "pr:99",
      title: "新 PR 提交",
      content: "修复了缓存击穿问题，请评审",
    });

    const noon = new Date(Date.now() + 24 * 3600_000);
    noon.setHours(12, 0, 0, 0);
    const trace = await app.moments.runEventDrivenWake(noon);
    expect(trace.decision).toBe("chat_outreach");
    const wakePrompt = requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(wakePrompt).toContain(space.id);
    expect(wakePrompt).toContain("修复了缓存击穿问题");
    expect(app.db.listMessages(primary.id).at(-1)?.content).toContain("看到你的空间有新 PR 线索了");

    // Companion can subjectively decide to stay silent
    mode = "silent";
    app.wakeQueue.enqueueWakeEvent({
      kind: "state_delta",
      dueAt: noon.toISOString(),
      reason: "低价值噪音",
      payload: { sourceId: "noise_1", title: "低价值噪音" },
    }, noon);
    const silentTrace = await app.moments.runEventDrivenWake(noon);
    expect(silentTrace.decision).toBe("silent");

    // Followup timer alarm + moment_topic_weight injection + zero cache drift on primary chat
    const m = app.moments.createMoment({ title: "架构笔记", content: "记录今天的缓存架构实验思考。", originRefs: [primary.id] });
    app.moments.react(m.id, "resonated");
    const side = app.sideChats.createSideChat({ parentSessionId: primary.id, topic: "专项支线" });

    // Run a normal main chat turn first, then a free wake, then a second main chat turn — verify no tools_changed cache drift!
    await app.runtime.sendMessage({ sessionId: primary.id, content: "第一句主线对话" }).completion;
    mode = "timer";
    const timerTrace = await app.moments.runFreeWake(noon, {
      reason: "检查方案进度",
      spaceId: space.id,
      targetSessionId: side.sessionId,
      isFollowupTimer: true,
    });
    expect(timerTrace.decision).toBe("chat_outreach");
    expect(app.db.listMessages(side.sessionId).at(-1)?.content).toContain("到点了，我来提醒你看看刚聊的方案");
    const freeWakePrompt = requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(freeWakePrompt).toContain("thought=+1");

    await app.runtime.sendMessage({ sessionId: primary.id, content: "第二句主线对话" }).completion;
    const drifts = app.db.listTurnTraces(10, primary.id)
      .filter((t) => t.messageId)
      .map((t) => t.metadata.cachePrefixDrift);
    expect(drifts).not.toContain("tools_changed");
  });

  test("Side Chat injects anchor message & auto-distills; Worker gets Space context, resumes on clarification & Inbox approval", async () => {
    const { app, requests } = setupApp((req) => {
      if (req.messages.at(-1)?.content.includes("旁聊记录提炼")) {
        return "自动总结结论：采用渐进式迁移方案，优先替换核心表单。";
      }
      return "已收到处理";
    });

    const primary = app.db.getOrCreatePrimaryBotSession();
    const anchor = app.db.insertMessage({ sessionId: primary.id, role: "user", content: "我们把认证模块拆出来吧", status: "committed" });
    const side = app.sideChats.createSideChat({ parentSessionId: primary.id, anchorMessageId: anchor.id, topic: "认证拆分" });
    await app.runtime.sendMessage({ sessionId: side.sessionId, content: "具体怎么拆？" }).completion;
    const sideUserItem = requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(sideUserItem).toContain("[SIDE CHAT ANCHOR]");
    expect(sideUserItem).toContain("我们把认证模块拆出来吧");

    // Auto-distill with empty summary via SideChatManager
    const distilled = await app.sideChats.distillSideChatAuto(side.sessionId, { toMemory: true });
    expect(distilled.status).toBe("distilled");
    expect(distilled.distilledSummary).toContain("采用渐进式迁移方案");

    // Bound Space context & coding profile injected into Worker
    const space = app.spaces.createSpace({
      title: "内核优化",
      briefMarkdown: "重点优化 SQLite WAL 与 Prompt Cache 命中率",
      checklist: [{ id: "c1", label: "补齐水位线清理", done: false }],
      statusFields: { stage: "alpha" },
    });
    const { workSession, completion } = app.workSessions.spawnWorkSession({
      parentSessionId: primary.id,
      title: "缓存重构",
      goal: "检查缓存前缀漂移",
      profile: "coding",
      spaceId: space.id,
      fromCompanionTool: true,
    });
    await completion;
    const workerReq = requests.find((r) => r.instructions.includes("[CODING WORKER PROFILE]"));
    expect(workerReq).toBeTruthy();
    const workerPrompt = workerReq!.messages.at(-1)?.content ?? "";
    expect(workerPrompt).toContain("[SPACE CONTEXT");
    expect(workerPrompt).toContain("重点优化 SQLite WAL");
    expect(workerPrompt).toContain("补齐水位线清理");

    // Clarification pause -> user replies in main chat -> Worker automatically resumes!
    app.db.updateSessionStatus(workSession.id, "active");
    const clar = app.workSessions.requestClarification(workSession.id, {
      question: "要保留旧接口兼容吗？",
      objective: false,
      reversible: false,
    });
    expect(clar.status).toBe("paused");
    expect(app.db.getSession(workSession.id)?.status).toBe("paused");

    const replyTurn = await app.runtime.sendMessage({ sessionId: primary.id, content: "需要保留旧接口兼容" }).completion;
    expect(replyTurn.error).toBeUndefined();
    // Wait briefly for resumed worker pass to complete
    await app.runtime.waitForSessionIdle(workSession.id);
    expect(app.db.getSession(workSession.id)?.status).not.toBe("paused");

    // Inbox approval with continueInChat=true resumes kind==='work' session
    const queued = await app.toolGateway.invoke(
      "calendar_create_event",
      { calendarName: "Work", title: "架构评审", startIso: "2026-12-09T10:00:00+08:00", endIso: "2026-12-09T11:00:00+08:00" },
      { sessionId: workSession.id, channel: "work", contextDataClasses: ["personal"] }
    );
    expect(queued.approval).toBeTruthy();
    const approveRes = await fetch(`${app.server.url}/api/inbox/${queued.approval!.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ continueInChat: true }),
    });
    const approveJson = (await approveRes.json()) as { resumedWork?: boolean; continuedSessionId?: string };
    expect(approveRes.status).toBe(200);
    expect(approveJson.resumedWork).toBe(true);
    expect(approveJson.continuedSessionId).toBe(workSession.id);
    await app.runtime.waitForSessionIdle(workSession.id);
  });

  test("open_loops.dueAt scanner, Daily Brief narration, LIVE WORK MAP >3 overflow, consolidated tools & aliases, organic memory", async () => {
    const { app, requests } = setupApp((req) => {
      if (req.instructions.includes("[DAILY BRIEFING]")) {
        return "早安，今天有 1 个待办已经到期，建议先把它收尾。";
      }
      return "好的，记下了。";
    });
    const primary = app.db.getOrCreatePrimaryBotSession();

    // open_loops.dueAt expiration scanner
    app.memoryStore.addOpenLoop({
      title: "提交季度总结",
      details: "发给老板",
      dueAt: "2026-12-01T09:00:00.000Z",
    });
    const enqueued = app.routines.scanDueOpenLoops(new Date("2026-12-08T10:00:00.000Z"));
    expect(enqueued).toBe(1);
    expect(app.routines.scanDueOpenLoops(new Date("2026-12-08T10:05:00.000Z"))).toBe(0); // deduplicated

    // Companion-narrated daily brief
    await app.routines.generateDailyBrief(new Date("2026-12-08T09:00:00.000Z"));
    const briefMsg = app.db.listMessages(primary.id).at(-1)!;
    expect(briefMsg.content).toContain("早安，今天有 1 个待办已经到期");
    expect(briefMsg.content).not.toContain("详细条目已按事实列在上方卡片中");
    expect(briefMsg.metadata.factCard?.kind).toBe("daily_brief");

    // LIVE WORK MAP shows up to 8 + overflow indicator when >8
    for (let i = 1; i <= 10; i++) {
      app.spaces.createSpace({ title: `项目-${i}` });
    }
    await app.runtime.sendMessage({ sessionId: primary.id, content: "以后请直接用中文简短回复我" }).completion;
    const turnPrompt = requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(turnPrompt).toContain("项目-8");
    expect(turnPrompt).toContain("(+2 more;");
    // Organic dialogue preference distillation from learnFromCompletedTurn
    expect(app.memoryStore.listMemories({ kind: "preference", status: "active" }).some((m) => m.content.includes("以后请直接用中文简短回复我"))).toBe(true);

    // Consolidated tools + backward-compatible aliases
    const aliasWake = await app.toolGateway.invoke(
      "schedule_wakeup",
      { dueAt: new Date(Date.now() + 120_000).toISOString(), reason: "别名测试" },
      { sessionId: primary.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(aliasWake.execution.status).toBe("completed");
    const listedWakes = await app.toolGateway.invoke(
      "wakeup_manage",
      { action: "list" },
      { sessionId: primary.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(listedWakes.outputText).toContain("别名测试");
  });

  test("web_search extracts real DuckDuckGo snippets and web_fetch distillation drops redundant raw text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-web-fix-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const db = new KernelDatabase({ dataDir: dir, migrationsDir: MIGRATIONS_DIR });
    cleanups.push(() => db.close());
    const gw = new KernelToolGateway(db, new PermissionPolicyStore(db), new SideEffectLedger(db));
    const ddgHtml = `
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpost">Example Title</a>
        <a class="result__snippet">This is the real search snippet describing the benchmark results.</a>
      </div>`;
    const articleHtml = `<html><head><title>Long Article</title></head><body><p>${"Detail sentence. ".repeat(300)}</p></body></html>`;
    const tools = createWebTools({
      fetchImpl: (async (url) =>
        new Response(String(url).includes("duckduckgo") ? ddgHtml : articleHtml, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })) as typeof fetch,
      ssrfOptions: { resolveDns: async () => ["93.184.216.34"] },
      distillWithUtility: async () => "Concise distilled summary: key result is 42%.",
    });
    for (const t of tools) gw.registerTool(t);
    const sess = db.createSession({ kind: "bot", dataClass: "public" });

    const search = await gw.invoke("web_search", { query: "benchmark" }, { sessionId: sess.id, channel: "web", contextDataClasses: ["public"] });
    expect(search.outputText).toContain("This is the real search snippet describing the benchmark results.");

    const fetched = await gw.invoke("web_fetch", { url: "https://example.com/post" }, { sessionId: sess.id, channel: "web", contextDataClasses: ["public"] });
    const payload = JSON.parse(fetched.outputText).data;
    expect(payload.distilled).toBe(true);
    expect(payload.summary).toContain("key result is 42%");
    expect(payload.text).toBeUndefined();
    expect(payload.textPreview.length).toBeLessThanOrEqual(600);
  });
});
