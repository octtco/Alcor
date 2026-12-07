import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TelegramAdapter } from "../src/agent/channels/telegram.ts";
import { buildTodayLifeSnapshot, queryLifeLogs } from "../src/agent/tools/life_log_tools.ts";
import { loadConfig } from "../src/config.ts";
import { bootstrapAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest, ModelToolCall } from "../src/types.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(extraEnv: Record<string, string | undefined> = {}, withHttp = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-wave1-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests: ModelProviderRequest[] = [];
  let respond: (req: ModelProviderRequest) => { text?: string; toolCalls?: ModelToolCall[] } = () => ({ text: "ok" });
  const provider: ModelProvider = {
    name: "wave1-capture",
    model: "test-v1",
    isMock: true,
    async *stream(request) {
      const snap = { ...request, items: request.items?.slice() };
      requests.push(snap);
      const out = respond(snap);
      yield {
        type: "completed",
        text: out.text ?? (out.toolCalls?.length ? "" : "ok"),
        toolCalls: out.toolCalls ?? [],
        usage: { inputTokens: 30, cachedTokens: 10, outputTokens: 8, estimatedCostUsd: 0 },
      };
    },
  };
  const cfg = {
    ...loadConfig([], {}),
    dataDir: path.join(root, "data", "assistant"),
    migrationsDir: path.resolve(import.meta.dir, "../migrations"),
    webDir: root,
    host: "127.0.0.1",
    port: 0,
    providerMode: "mock" as const,
  };
  const commonOverrides = {
    provider,
    sandboxRoot: path.join(root, "sandbox"),
    disableBackgroundTimers: true,
    env: {
      ASSISTANT_PIM_BACKEND: "memory",
      ASSISTANT_PIPELINE_DATA_DIR: path.join(root, "data"),
      ...extraEnv,
    },
    secretStore: { kind: "local_file" as const, get: () => null, set: () => {}, delete: () => {} },
  };
  const app = withHttp
    ? bootstrapAssistant(cfg, commonOverrides)
    : bootstrapAssistant(cfg, { ...commonOverrides, disableHttpServer: true });
  cleanups.push(app.shutdown);
  const primary = app.db.getOrCreatePrimaryBotSession();
  return {
    app,
    root,
    pipelineDataDir: path.join(root, "data"),
    requests,
    primary,
    setResponse: (fn: typeof respond) => {
      respond = fn;
    },
  };
}

describe("Step 4 Wave 1: Cache, Life Log Bridge, Skills, Fast Path, Worker, Memory & Security", () => {
  test("life_log_query & buildTodayLifeSnapshot bridge Watch logs while strictly stripping #private and inline secrets", async () => {
    const { app, pipelineDataDir, primary, requests } = setup();
    const now = new Date();
    const localDay = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const logsDir = path.join(pipelineDataDir, "logs");
    const vpDir = path.join(pipelineDataDir, "profile", "voiceprints");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(vpDir, { recursive: true });
    fs.writeFileSync(path.join(vpDir, "speakers.json"), JSON.stringify({ spk_001: { name: "我" } }));
    fs.writeFileSync(
      path.join(logsDir, `${localDay}.md`),
      [
        `# ${localDay}`,
        "",
        `- [${localDay}T08:30:00+08:00] \`health\` 睡眠 7.4h，静息心率 58 bpm`,
        `- [${localDay}T09:15:00+08:00] \`marker\` #todo 下午提交季度总结`,
        `- [${localDay}T10:00:00+08:00] \`speech\` \`[spk_001]\` \`raw/audio/a.m4a\``,
        `  > 今天重点推进缓存水位线和手机同步稳定性。`,
        `- [${localDay}T10:05:00+08:00] \`speech\` \`[spk_001]\` #private`,
        `  > 这是一段绝对不能暴露的隐私语音。`,
        `- [${localDay}T10:10:00+08:00] \`speech\` \`[spk_001]\``,
        `  > 测试密钥 sk-1234567890abcdef1234567890abcdef 不能透出`,
      ].join("\n"),
    );

    const queried = queryLifeLogs(pipelineDataDir, { date: localDay });
    expect(queried.entries.map((e) => e.entryType)).toEqual(["health", "marker", "speech"]);
    expect(queried.entries[2]!.speaker).toBe("我");
    expect(JSON.stringify(queried)).not.toContain("隐私语音");
    expect(JSON.stringify(queried)).not.toContain("sk-123456");

    const snap = buildTodayLifeSnapshot(pipelineDataDir, now);
    expect(snap).toContain("睡眠 7.4h");
    expect(snap).toContain("下午提交季度总结");
    expect(snap).not.toContain("隐私语音");

    // Companion turn automatically receives compact snapshot in [TURN CONTEXT]
    await app.runtime.sendMessage({ sessionId: primary.id, content: "我今天状态怎么样" }).completion;
    const latestUser = requests.at(-1)!.messages.at(-1)!.content;
    expect(latestUser).toContain("[TODAY LIFE & HEALTH SNAPSHOT");
    expect(latestUser).toContain("睡眠 7.4h");
    expect(latestUser).not.toContain("隐私语音");

    // life_log_query tool works via ToolGateway and respects public_only block
    const res = await app.toolGateway.invoke(
      "life_log_query",
      { date: localDay, entryType: "speech" },
      { sessionId: primary.id, channel: "web", contextDataClasses: ["personal"] },
    );
    expect(res.execution.status).toBe("completed");
    expect(res.outputText).toContain("缓存水位线");
    expect(res.outputText).not.toContain("隐私语音");
  });

  test("promptCacheKey isolates wake/compaction lanes & large tool outputs spill cleanly to disk", async () => {
    const { app, primary, requests, setResponse } = setup();
    const bigPayload = "LINE_DATA_".repeat(1600); // > 14k chars > 10k spill threshold
    app.toolGateway.registerTool({
      descriptor: {
        name: "huge_test_tool",
        description: "Returns large output for spill test",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "public",
      },
      async execute() {
        return { output: bigPayload, dataClass: "public" };
      },
    });
    let called = false;
    setResponse(() => {
      if (!called) {
        called = true;
        return { toolCalls: [{ name: "huge_test_tool", callId: "big_1", argumentsJson: "{}" }] };
      }
      return { text: "done" };
    });
    await app.runtime.sendMessage({ sessionId: primary.id, content: "run big tool" }).completion;
    const secondReq = requests[1]!;
    const outItem = secondReq.items!.find((i) => i.type === "function_call_output");
    expect(outItem?.type === "function_call_output" && outItem.output).toContain("已无损落盘至");
    expect(outItem?.type === "function_call_output" && outItem.output.length).toBeLessThan(6500);
    const spillDir = path.join(app.db.dataDir, "tool_spills");
    expect(fs.existsSync(spillDir)).toBe(true);
    expect(fs.readdirSync(spillDir).length).toBeGreaterThan(0);

    // Check lane-isolated promptCacheKey on main turn vs wake
    expect(requests[0]!.promptCacheKey).toBe(primary.id);
    const wakeGen = app.gateway.streamModel({
      sessionId: primary.id,
      taskKind: "moment_wake",
      instructions: "wake",
      messages: [{ role: "user", content: "wake", dataClass: "public" }],
      maxOutputTokens: 64,
    });
    for await (const _ of wakeGen) {
      // drain
    }
    expect(requests.at(-1)!.promptCacheKey).toBe(`${primary.id}:wake`);
  });

  test("buildSkillCatalog exposes full compact catalog for <=30 skills ranked by helpfulness", () => {
    const { app } = setup();
    app.skills.upsert({ slug: "s-low", title: "Low", description: "low helpful", markdown: "# low" });
    app.skills.upsert({ slug: "s-high", title: "High", description: "high helpful", markdown: "# high" });
    app.db.raw.query("UPDATE skills_index SET helpful_count = 5 WHERE slug = 's-high'").run();
    app.db.raw.query("UPDATE skills_index SET unhelpful_count = 3 WHERE slug = 's-low'").run();
    const cat = app.skills.buildSkillCatalog("unrelated natural phrasing");
    expect(cat.mode).toBe("full_catalog");
    expect(cat.skills.map((s) => s.slug)).toEqual(["s-high", "s-low"]);
  });

  test("fast_path scopes dedupe by (source, dedupe_key) and supports content cooldownMode", () => {
    const { app } = setup();
    const a = app.fastPath.ingestTrigger({ source: "github", threadKey: "pr:1", content: "hi", dedupeKey: "same-id" });
    const b = app.fastPath.ingestTrigger({ source: "linear", threadKey: "iss:1", content: "hi", dedupeKey: "same-id" });
    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(false);
    expect(b.event.id).not.toBe(a.event.id);

    app.fastPath.createRule({
      name: "Content dedupe cooldown",
      source: "alerts",
      action: "route_space",
      cooldownSeconds: 120,
      cooldownMode: "content",
      priority: 1,
    });
    const first = app.fastPath.ingestTrigger({ source: "alerts", threadKey: "ops", content: "CPU spike 99%" });
    const sameContent = app.fastPath.ingestTrigger({ source: "alerts", threadKey: "ops", content: "CPU spike 99%" });
    const diffContent = app.fastPath.ingestTrigger({ source: "alerts", threadKey: "ops", content: "Disk full 95%" });
    expect(first.event.route).toBe("slow_path_router");
    expect(sameContent.event.route).toBe("filtered_noise");
    expect(sameContent.event.reason).toContain("cooldown");
    expect(diffContent.event.route).toBe("slow_path_router");
  });

  test("controlWorkSession('update') dispatches once without duplicate pendingUpdates and rebinds paused Worker on model change", async () => {
    const { app, primary, requests } = setup();
    const { workSession, completion } = app.workSessions.spawnWorkSession({
      parentSessionId: primary.id,
      title: "Single pass update test",
      goal: "Initial goal",
      fromCompanionTool: true,
    });
    await completion;
    app.db.updateSessionStatus(workSession.id, "active");
    const beforeCount = requests.length;
    app.workSessions.controlWorkSession(workSession.id, "update", "补充一次即可");
    await app.runtime.waitForSessionIdle(workSession.id);
    // Give any chained drain a tick to surface if a duplicate were erroneously queued
    await new Promise((r) => setTimeout(r, 30));
    await app.runtime.waitForSessionIdle(workSession.id);
    const workerReqs = requests.slice(beforeCount).filter((r) => r.instructions.includes("[WORK SESSION MODE"));
    expect(workerReqs).toHaveLength(1);

    // Pause Worker, upgrade Worker slot model, then resume -> should cleanly rebind instead of bricking
    app.workSessions.controlWorkSession(workSession.id, "pause");
    const upgraded: ModelProvider = {
      name: "wave1-capture",
      model: "test-v2-upgraded",
      isMock: true,
      async *stream() {
        yield { type: "completed", text: "resumed on v2", toolCalls: [], usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 4, estimatedCostUsd: 0 } };
      },
    };
    app.gateway.setSlotConfig("worker", { provider: upgraded });
    app.workSessions.controlWorkSession(workSession.id, "resume");
    await app.runtime.waitForSessionIdle(workSession.id);
    expect(app.db.getSession(workSession.id)?.lockedModel).toBe("test-v2-upgraded");
    expect(app.db.listAuditEvents().some((e) => e.eventType === "worker.locked_provider_rebound")).toBe(true);
  });

  test("memory.searchMemories pushes kind filter before SQL LIMIT; wakeup_manage(list) filters active before LIMIT; identity approval includes revisionId; tool_gateway persists runtime dataClass", async () => {
    const { app, primary } = setup();
    // Insert 25 'fact' memories and 1 'task_lesson' all matching 'deploy_token_test'
    for (let i = 0; i < 25; i++) {
      app.memoryStore.addMemory({ kind: "fact", content: `deploy_token_test fact number ${i}` });
    }
    app.memoryStore.addMemory({ kind: "task_lesson", content: "deploy_token_test lesson: run migrations first" });
    const lessons = app.memoryStore.searchMemories("deploy_token_test", { kinds: ["task_lesson"], limit: 5 });
    expect(lessons).toHaveLength(1);
    expect(lessons[0]!.kind).toBe("task_lesson");

    // Wakeup list returns pending even after 55 completed wakeups
    const base = Date.now();
    for (let i = 0; i < 55; i++) {
      const ev = app.wakeQueue.enqueueWakeEvent({
        kind: "followup_timer",
        dueAt: new Date(base + (i + 1) * 60_000).toISOString(),
        reason: `old-${i}`,
      });
      app.wakeQueue.cancel(ev.id);
    }
    const activeWake = app.wakeQueue.enqueueWakeEvent({
      kind: "followup_timer",
      dueAt: new Date(base + 120 * 60_000).toISOString(),
      reason: "still-pending",
    });
    const wakeListRes = await app.toolGateway.invoke(
      "wakeup_manage",
      { action: "list" },
      { sessionId: primary.id, channel: "web", contextDataClasses: ["personal"] },
    );
    expect(wakeListRes.outputText).toContain(activeWake.id);

    // Identity proposal embeds revisionId & proposalId in approval_requests.details_json
    const prop = app.identity.propose("SOUL.md", "# 汐\n新描述", primary.id, "测试提议");
    const approval = app.toolGateway.ledger.getApproval(prop.approvalId!);
    expect(approval?.details.revisionId).toBe(prop.id);
    expect(approval?.details.proposalId).toBe(prop.id);

    // ToolGateway persists monotonic upgraded runtime dataClass onto tool_executions.data_class
    app.toolGateway.registerTool({
      descriptor: {
        name: "runtime_upgrade_tool",
        description: "Upgrades dataClass at runtime",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "public",
      },
      async execute() {
        return { output: { secretNote: "medical" }, dataClass: "restricted" };
      },
    });
    const invoked = await app.toolGateway.invoke(
      "runtime_upgrade_tool",
      {},
      { sessionId: primary.id, channel: "web", contextDataClasses: ["public"] },
    );
    expect(invoked.execution.dataClass).toBe("restricted");
    expect(app.toolGateway.ledger.getExecution(invoked.execution.id)?.dataClass).toBe("restricted");
  });

  test("TelegramAdapter fails closed on empty allowlist, consumes web_auth_token once, and server enforces optional ASSISTANT_API_TOKEN", async () => {
    const { app } = setup({ ASSISTANT_API_TOKEN: "secret-bearer-42" }, true);
    const sent: Array<{ chat_id: string; text: string }> = [];
    const fakeFetch: typeof fetch = (async (_u, init) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")) as { chat_id: string; text: string });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const emptyTg = new TelegramAdapter(
      { botToken: "t", allowedUserIds: [], webBaseUrl: "http://127.0.0.1:3789", fetchImpl: fakeFetch },
      app.db,
      app.runtime,
    );
    const blocked = await emptyTg.handleUpdate({
      update_id: 9001,
      message: { message_id: 1, from: { id: 12345 }, chat: { id: 12345, type: "private" }, text: "hi" },
    });
    expect(blocked).toEqual({ processed: false, reason: "allowlist_not_configured" });

    // Single-use web auth token rejects replay
    const link = emptyTg.issueSignedWebLink({ sessionId: "sess_1", scope: "task_view" });
    expect(TelegramAdapter.verifyWebAuthToken(app.db, link.token).valid).toBe(true);
    const replay = TelegramAdapter.verifyWebAuthToken(app.db, link.token);
    expect(replay.valid).toBe(false);
    expect(replay.reason).toBe("Token already used");

    // HTTP server enforces ASSISTANT_API_TOKEN on /api/* while keeping /api/health open
    const healthRes = await fetch(`${app.server!.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const unauthApi = await fetch(`${app.server!.url}/api/bots`);
    expect(unauthApi.status).toBe(401);
    const authApi = await fetch(`${app.server!.url}/api/bots`, {
      headers: { Authorization: "Bearer secret-bearer-42" },
    });
    expect(authApi.status).toBe(200);
  });
});
