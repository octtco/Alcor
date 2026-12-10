import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentTurnToolOutputs } from "../src/agent/conversation_items.ts";
import { loadConfig } from "../src/config.ts";
import { bootstrapAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest, ModelToolCall, RuntimeEvent } from "../src/types.ts";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-step5-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests: ModelProviderRequest[] = [];
  let respond: (req: ModelProviderRequest) => ModelToolCall[] | Promise<ModelToolCall[]> = () => [];
  const provider: ModelProvider = {
    name: "step5-capture", model: "test", isMock: true,
    async *stream(request) {
      const snapshot = { ...request, items: request.items?.slice() };
      requests.push(snapshot);
      const toolCalls = await respond(snapshot);
      yield { type: "completed", text: toolCalls.length ? "" : "Worker or Companion response", toolCalls,
        usage: { inputTokens: 20, cachedTokens: 0, outputTokens: 4, estimatedCostUsd: 0 } };
    },
  };
  const app = bootstrapAssistant({ ...loadConfig([], {}), dataDir: path.join(root, "data"),
    migrationsDir: path.resolve(import.meta.dir, "../migrations"), webDir: root,
    host: "127.0.0.1", port: 0, providerMode: "mock" }, {
    provider, sandboxRoot: path.join(root, "sandbox"), disableBackgroundTimers: true,
    env: { ASSISTANT_PIM_BACKEND: "memory" },
    secretStore: { kind: "local_file", get: () => null, set: () => {}, delete: () => {} },
  });
  cleanups.push(app.shutdown);
  const primary = app.db.getOrCreatePrimaryBotSession();
  return { app, root, requests, primary,
    setResponse: (handler: typeof respond) => { respond = handler; },
    send: (content = "Help me with this", dataClass?: "public") =>
      app.runtime.sendMessage({ sessionId: primary.id, content, dataClass }).completion,
  };
}

function call(name: string, args: object = {}): ModelToolCall {
  return { name, callId: name, argumentsJson: JSON.stringify(args) };
}
const names = (request: ModelProviderRequest) => request.tools?.map((tool) => tool.name) ?? [];
const outputs = (request: ModelProviderRequest) => currentTurnToolOutputs(request.items);
const core = ["web_search", "memory_search", "memory_write", "open_loop_manage",
  "work_session", "wakeup_manage", "skill_load", "life_log_query", "tool_search"];
const usageData = { source: "github", threadKey: "pr:42" };

describe("Companion tools and live work map", () => {
  test("starts with the core schemas and discovers deferred tools for the next step only", async () => {
    const { app, requests, send, setResponse } = setup();
    setResponse((request) => outputs(request).length ? [] : [call("tool_search", { query: "CaLeNdAr" })]);
    const turn = await send();
    expect(turn.error).toBeUndefined();
    expect(turn.toolExecutions).toEqual([]);
    expect(requests).toHaveLength(2);
    expect(names(requests[0]!).sort()).toEqual([...core].sort());
    const next = names(requests[1]!);
    expect(next).toContain("calendar_create_event");
    expect(next).toContain("calendar_list_events");
    for (const hidden of ["space_manage", "fast_path_subscribe", "work_request_clarification", "sandbox_bash"])
      expect(next).not.toContain(hidden);
    expect(JSON.parse(outputs(requests[1]!)[0]!.output)).toMatchObject({
      unlocked: expect.arrayContaining([{ name: "calendar_create_event", description: expect.any(String) }]),
      totalDeferred: expect.any(Number),
    });

    setResponse((request) => outputs(request).length ? [] : [call("tool_search", { query: "fast path" })]);
    await send("Find a thread tool");
    expect(names(requests[2]!)).not.toContain("calendar_create_event");
    expect(names(requests[3]!)).toContain("fast_path_subscribe");

    setResponse((request) => outputs(request).length ? [] : [call("tool_search")]);
    await send("Find extension tools");
    const unlockedCount = JSON.parse(outputs(requests[5]!)[0]!.output).unlocked.length;
    expect(unlockedCount).toBe(8);
    expect(names(requests[5]!)).toHaveLength(core.length + unlockedCount);
    expect(app.toolGateway.getDescriptor("tool_search")).toBeNull();
  });

  test("direct deferred calls still work and disabling slimming keeps Worker-only tools blocked", async () => {
    const { app, requests, send, setResponse } = setup();
    setResponse((request) => outputs(request).length ? [] : [
      call("space_manage", { action: "list" }), call("sandbox_bash", { command: "pwd" }),
      call("work_request_clarification", { question: "Can I continue?", objective: true, reversible: true }),
      call("coding_list"),
    ]);
    const turn = await send();
    expect(turn.error).toBeUndefined();
    expect(turn.toolExecutions.map(({ toolName, status }) => ({ toolName, status })))
      .toEqual([{ toolName: "space_manage", status: "completed" }]);
    expect(outputs(requests[1]!).filter((item) => item.output.includes("unavailable in this session harness"))).toHaveLength(3);

    setResponse(() => []);
    const { companionToolSlimming, liveWorkMapEnabled, ...oldSettings } = app.autonomy.getSettings();
    app.db.setState("autonomy_v021", JSON.stringify(oldSettings));
    expect(app.autonomy.getSettings()).toMatchObject({ companionToolSlimming: true, liveWorkMapEnabled: true });
    app.autonomy.updateSettings({ companionToolSlimming: false });
    await send();
    const visible = names(requests[2]!);
    expect(visible).toEqual(expect.arrayContaining(["calendar_create_event", "wakeup_manage", "space_manage", "fast_path_subscribe"]));
    expect(visible.some((name) => /^(?:sandbox_|coding_)|^(?:work_request_clarification|tool_search)$/.test(name))).toBe(false);
  });

  test("shows bounded Space, Worker, diff and subscription references without their raw contents", async () => {
    const { app, root, requests, send } = setup();
    const repo = path.join(root, "example-repo");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, "example"), "BEFORE_RAW_DIFF\n");
    const space = app.spaces.createSpace({ title: "Project\nOverview", boundRepoPath: repo, briefMarkdown: "PRIVATE_SPACE_BRIEF" });
    const worker = app.db.createSession({ kind: "work", title: "Follow up" });
    app.db.updateSessionStatus(worker.id, "paused");
    app.db.insertMessage({ sessionId: worker.id, role: "user", content: "PRIVATE_WORKER_CONTENT", status: "committed" });
    app.fastPath.subscribeThread({ ...usageData, workSessionId: worker.id, title: "PRIVATE_THREAD_TITLE" });
    const { workDir } = app.sandboxWorkspace.resolveContext(space.id);
    fs.writeFileSync(path.join(workDir, "example"), "AFTER_RAW_DIFF\n");
    const delivery = app.sandboxWorkspace.proposeDelivery(space.id, { summary: "PRIVATE_DIFF_SUMMARY" });

    await send();
    const latestUser = (request: ModelProviderRequest) => request.messages.findLast((msg) => msg.role === "user")!.content;
    expect(latestUser(requests[0]!)).toStartWith("[TURN CONTEXT");
    expect(requests[0]!.instructions).not.toContain("[LIVE WORK MAP");
    const map = latestUser(requests[0]!).match(/\[LIVE WORK MAP[^\n]*\][\s\S]+?\[\/LIVE WORK MAP\]/)?.[0] ?? "";
    expect(map.split("\n")).toHaveLength(6);
    expect(map).toContain(`space: ${space.id} "Project Overview" (mode=isolated_copy, repo=example-repo)`);
    expect(map).toContain(`worker: ${worker.id} "Follow up" (status=paused, space=none)`);
    expect(map).toContain(`pending_diff: ${delivery.id} space=${space.id} (1 files)`);
    expect(map).toContain(`thread: github:pr:42 -> worker=${worker.id} (events=0)`);
    expect(latestUser(requests[0]!)).not.toMatch(/RAW_DIFF|PRIVATE_|example-repo\//);

    app.gateway.setSlotScope("companion", "public_only");
    await send("A public query", "public");
    expect(latestUser(requests[1]!)).not.toContain("[LIVE WORK MAP");
    app.gateway.setSlotScope("companion", "full_trust");
    app.autonomy.updateSettings({ liveWorkMapEnabled: false });
    await send();
    expect(latestUser(requests[2]!)).not.toContain("[LIVE WORK MAP");
    expect(requests[2]!.instructions).toBe(requests[0]!.instructions);
  });
});

describe("Fast Path event router", () => {
  test("filters echoes, empty bodies, priority rules, cooldown and duplicates with zero model calls", () => {
    const { app, primary, requests } = setup();
    const { fastPath } = app;
    const worker = app.db.createSession({ kind: "work" });
    fastPath.subscribeThread({ ...usageData, workSessionId: worker.id });
    fastPath.createRule({ name: "Fallback", action: "route_worker", targetWorkSessionId: worker.id, priority: 50 });
    const noise = fastPath.createRule({ name: "Drop status spam", source: " GITHUB ", threadPattern: "pr:*",
      matchRegex: "^automatic status", action: "drop_noise", priority: 10 });
    const echo = fastPath.ingestTrigger({ ...usageData, senderIsBot: true, content: "echo" }).event;
    const empty = fastPath.ingestTrigger({ ...usageData, content: "  \n  " }).event;
    const dropped = fastPath.ingestTrigger({ source: " GiTHub ", threadKey: " pr:42 ", content: "AUTOMATIC STATUS posted" }).event;
    expect(echo).toMatchObject({ route: "filtered_noise", reason: "Bot echo ignored" });
    expect(empty).toMatchObject({ route: "filtered_noise", reason: "Empty trigger content" });
    expect(dropped).toMatchObject({ route: "filtered_noise", matchedRuleId: noise.id, source: "github", threadKey: "pr:42" });

    const cooldown = fastPath.createRule({ name: "Cooldown", action: "route_space", source: "mail", cooldownSeconds: 60, priority: 0 });
    const external = { source: "mail", threadKey: "inbox", content: "A new item", dedupeKey: "mail:1" };
    const original = fastPath.ingestTrigger(external);
    expect(original.event.route).toBe("slow_path_router");
    expect(fastPath.ingestTrigger({ ...external, content: "A redelivery" })).toEqual({ event: original.event, deduped: true });
    expect(fastPath.ingestTrigger({ ...external, dedupeKey: "mail:2" }).event)
      .toMatchObject({ route: "filtered_noise", reason: "Cooldown active", matchedRuleId: cooldown.id });
    expect(fastPath.getStats()).toMatchObject({ totalEvents: 5, filteredNoise: 4, fastPathWorker: 0, slowPathRouter: 1 });
    expect(app.wakeQueue.list()).toHaveLength(1);
    expect(app.db.listMessages(primary.id)).toEqual([]);
    expect(requests).toEqual([]);
    for (const pattern of ["(a+)+$", "((a+))+$", "(a|aa)+$", "(?=a)", "(a)\\1", "x".repeat(121)])
      expect(() => fastPath.createRule({ name: "Unsafe", action: "drop_noise", matchRegex: pattern })).toThrow(/Unsafe rule regex/);
  });

  test("re-engages a completed Worker, records receipt, and keeps Companion chat quiet", async () => {
    const { app, primary, requests } = setup();
    const { workSession, completion } = app.workSessions.spawnWorkSession({ parentSessionId: primary.id,
      title: "Follow this PR", goal: "Track pull request updates" });
    await completion;
    expect(app.db.getSession(workSession.id)?.status).toBe("completed");
    await app.moments.runEventDrivenWake();
    const before = app.db.listMessages(primary.id);
    const sub = app.fastPath.subscribeThread({ ...usageData, workSessionId: workSession.id });
    const observed: RuntimeEvent[] = [];
    app.runtime.subscribe((event) => observed.push(event));
    const routed = app.fastPath.ingestTrigger({ ...usageData, title: " Review received ", content: "One approval",
      dedupeKey: "review-1", metadata: { attempt: 1 } });
    expect(routed.event).toMatchObject({ route: "fast_path_worker", subscriptionId: sub.id,
      targetWorkSessionId: workSession.id, title: "Review received", metadata: { attempt: 1 } });
    expect(routed.workerCompletion).toBeInstanceOf(Promise);
    await routed.workerCompletion;
    // 0: initial Worker; 1: Companion digest; 2: subjective event-driven wake; 3: Fast Path silent Worker pass.
    expect(requests).toHaveLength(4);
    expect(requests[1]!.instructions).toContain("[WORKER RESULT HANDOFF]");
    expect(requests[3]!.instructions).toContain("[WORK SESSION MODE — NEUTRAL EXECUTION]");
    expect(requests[3]!.messages.at(-1)?.content).toBe("[FAST-PATH TRIGGER | github:pr:42]\n标题：Review received\nOne approval");
    expect(names(requests[3]!)).toContain("work_request_clarification");
    expect(names(requests[3]!)).not.toContain("tool_search");
    expect(app.db.getSession(workSession.id)?.status).toBe("completed");
    expect(app.workSessions.listArtifacts(workSession.id)).toHaveLength(2);
    expect(app.fastPath.listSubscriptions("active")).toMatchObject([{ id: sub.id, eventCount: 1, lastEventAt: expect.any(String) }]);
    expect(observed).toContainEqual({ type: "fastpath.routed", event: routed.event });
    expect(app.db.listAuditEvents()).toContainEqual(expect.objectContaining({ eventType: "fastpath.routed", sessionId: workSession.id }));
    expect((await app.moments.runEventDrivenWake()).reason).toContain("No state delta");
    expect(app.db.listMessages(primary.id)).toEqual(before);
  });

  test("buffers busy and paused Worker triggers until the next safe pass, once and silently", async () => {
    const { app, primary, requests, setResponse } = setup();
    const worker = app.db.createSession({ kind: "work", taskSpecJson: JSON.stringify({ parentSessionId: primary.id }) });
    app.fastPath.subscribeThread({ ...usageData, workSessionId: worker.id });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    setResponse(async () => { await hold; return []; });
    const first = app.fastPath.ingestTrigger({ ...usageData, content: "First update" });
    const second = app.fastPath.ingestTrigger({ ...usageData, content: "While busy" });
    expect(second.event.reason).toContain("Worker busy");
    release();
    await first.workerCompletion;
    expect(requests).toHaveLength(2);
    expect(requests[1]!.messages.at(-1)?.content).toContain("While busy");
    expect(app.workSessions.getWorkSessionDetail(worker.id).spec.pendingUpdates).toEqual([]);

    app.workSessions.controlWorkSession(worker.id, "pause");
    const third = app.fastPath.ingestTrigger({ ...usageData, content: "While paused" });
    expect(third.event.reason).toContain("queued for next resume");
    expect(requests).toHaveLength(2);
    const done = new Promise<void>((resolve) => {
      const unsubscribe = app.runtime.subscribe((event) => {
        if (event.type === "work.updated" && event.sessionId === worker.id && event.status === "completed") {
          unsubscribe();
          resolve();
        }
      });
    });
    app.workSessions.controlWorkSession(worker.id, "resume");
    await done;
    expect(requests).toHaveLength(3);
    expect(requests[2]!.messages.at(-1)?.content).toContain("While paused");
    expect(app.workSessions.getWorkSessionDetail(worker.id).spec.pendingUpdates).toEqual([]);
    expect(app.db.listMessages(primary.id)).toEqual([]);
  });

  test("uses slow path with a Space or a rejected Worker and auto-subscribes only new threads", async () => {
    const { app, primary, requests } = setup();
    const worker = app.db.createSession({ kind: "work" });
    const space = app.spaces.createSpace({ title: "Triage" });
    const spaceRule = app.fastPath.createRule({ name: "Triage", source: "mail", action: "route_space", targetSpaceId: space.id });
    const slow = app.fastPath.ingestTrigger({ source: "mail", threadKey: "msg:1", content: "new mail received" });
    expect(slow.event).toMatchObject({ route: "slow_path_router", matchedRuleId: spaceRule.id, wakeEventId: expect.any(String) });
    expect(app.wakeQueue.list()[0]).toMatchObject({ id: slow.event.wakeEventId, kind: "state_delta", status: "pending",
      spaceId: space.id, dedupeKey: `trigger:${slow.event.id}`, payload: { triggerEventId: slow.event.id, contentPreview: "new mail received" } });

    const rule = app.fastPath.createRule({ name: "PRs", source: "github", threadPattern: "pr:*", action: "route_worker",
      targetWorkSessionId: worker.id });
    app.db.setState("pause_all_background", "true");
    const paused = app.fastPath.ingestTrigger({ ...usageData, content: "Wait for resume" }).event;
    expect(paused).toMatchObject({ route: "slow_path_router", matchedRuleId: rule.id, reason: expect.stringContaining("Global background pause") });
    expect(app.wakeQueue.list()[0]?.id).toBe(paused.wakeEventId ?? undefined);
    expect(app.fastPath.listSubscriptions()).toMatchObject([{ status: "active", eventCount: 0 }]);
    expect(requests).toEqual([]);

    app.db.setState("pause_all_background", "false");
    const unpaused = app.fastPath.ingestTrigger({ ...usageData, threadKey: "pr:43", content: "New PR" });
    expect(unpaused.event).toMatchObject({ route: "fast_path_worker", matchedRuleId: rule.id, targetWorkSessionId: worker.id });
    await unpaused.workerCompletion;
    const subscribed = app.fastPath.listSubscriptions("active").find((sub) => sub.threadKey === "pr:43")!;
    expect(subscribed.eventCount).toBe(1);
    app.fastPath.updateSubscriptionStatus(subscribed.id, "paused");
    expect(app.fastPath.ingestTrigger({ ...usageData, threadKey: "pr:43", content: "Still paused" }).event.route).toBe("slow_path_router");
    expect(app.fastPath.listSubscriptions("paused")[0]?.id).toBe(subscribed.id);
    app.workSessions.controlWorkSession(worker.id, "cancel");
    expect(app.fastPath.ingestTrigger({ ...usageData, content: "Worker was cancelled" }).event)
      .toMatchObject({ route: "slow_path_router", reason: expect.stringContaining("Worker session is cancelled.") });
    expect(app.db.listAuditEvents()).toContainEqual(expect.objectContaining({ eventType: "fastpath.slow_path" }));
    expect(requests).toHaveLength(1);
    expect(app.db.listMessages(primary.id)).toEqual([]);
  });

  test("flushes queued triggers after a manual Worker conversation turn", async () => {
    const { app, primary, requests, setResponse } = setup();
    const worker = app.db.createSession({ kind: "work", taskSpecJson: JSON.stringify({ parentSessionId: primary.id }) });
    app.fastPath.subscribeThread({ ...usageData, workSessionId: worker.id });
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    setResponse(async () => { started.resolve(); await release.promise; return []; });
    const manual = app.runtime.sendMessage({ sessionId: worker.id, content: "A manual Worker chat turn" });
    await started.promise;
    const queued = app.fastPath.ingestTrigger({ ...usageData, content: "Triggered during manual chat" });
    expect(queued.event.reason).toContain("Worker busy");
    const done = new Promise<void>((resolve) => {
      const unsubscribe = app.runtime.subscribe((event) => {
        if (event.type === "work.updated" && event.sessionId === worker.id && event.status === "completed") {
          unsubscribe();
          resolve();
        }
      });
    });
    release.resolve();
    await manual.completion;
    await done;
    expect(requests).toHaveLength(2);
    expect(requests[1]!.messages.at(-1)?.content).toContain("Triggered during manual chat");
    expect(app.db.listMessages(primary.id)).toEqual([]);
  });

  test("work_session_spawn subscribes to an external thread in the same operation", async () => {
    const { app, primary } = setup();
    const args = { title: "Review watcher", goal: "Track new pull request reviews",
      subscribeThread: { source: " GITHUB ", threadKey: "pr:42", title: "Review" } };
    const invoke = (value: object) => app.toolGateway.invoke("work_session_spawn", { ...value },
      { sessionId: primary.id, channel: "web", contextDataClasses: ["personal"] });
    const invalid = await invoke({ ...args, subscribeThread: { source: "github" } });
    expect(invalid.execution.status).toBe("failed");
    expect(app.db.listSessions("work")).toEqual([]);

    const done = new Promise<void>((resolve) => {
      const unsubscribe = app.runtime.subscribe((event) => {
        if (event.type === "work.updated" && event.status === "completed") { unsubscribe(); resolve(); }
      });
    });
    const result = await invoke(args);
    expect(result.execution.status).toBe("completed");
    const { workSessionId } = JSON.parse(result.outputText);
    expect(app.fastPath.listSubscriptions("active")).toMatchObject([{ ...usageData, workSessionId, title: "Review" }]);
    await done;
  });
});

test("HTTP Fast Path ingestion, rules, threads, history and autonomy end-to-end", async () => {
  const { app, requests } = setup();
  const worker = app.db.createSession({ kind: "work" });
  const request = async <T>(url: string, method = "GET", body?: object, status = 200): Promise<T> => {
    const response = await fetch(app.server.url + url, { method, ...(body && {
      body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
    }) });
    const payload = await response.json();
    expect({ status: response.status, payload }).toMatchObject({ status });
    return payload as T;
  };
  const rules = "/api/fast-path/rules", threads = "/api/fast-path/threads";
  const { rule } = await request<{ rule: { id: string } }>(rules, "POST",
    { name: "Ignore previews", source: "github", threadPattern: "preview:*", action: "drop_noise" }, 201);
  expect(await request(rules)).toMatchObject({ rules: [{ id: rule.id, enabled: true }] });
  expect(await request(`${rules}/${rule.id}`, "PATCH", { enabled: false })).toMatchObject({ rule: { enabled: false } });
  expect(await request(`${rules}/${rule.id}`, "PATCH", { enabled: true })).toMatchObject({ rule: { enabled: true } });

  const { subscription } = await request<{ subscription: { id: string } }>(threads, "POST", { ...usageData, workSessionId: worker.id }, 201);
  const threadRoute = `${threads}/${subscription.id}`;
  expect(await request(threadRoute, "PATCH", { status: "paused" })).toMatchObject({ subscription: { status: "paused" } });
  expect(await request(`${threads}?status=active`)).toEqual({ subscriptions: [] });
  expect(await request(`${threads}?status=paused`)).toMatchObject({ subscriptions: [{ id: subscription.id }] });
  expect(await request(threads, "POST", { ...usageData, workSessionId: worker.id }, 201))
    .toMatchObject({ subscription: { id: subscription.id, status: "active" } });
  await request(threadRoute, "PATCH", { status: "bad" }, 400);

  const trigger = { source: "github", threadKey: "preview:1", content: "preview", dedupeKey: "external-preview" };
  const posted = await request<{ event: { id: string }; deduped: boolean }>("/api/events/trigger", "POST", trigger, 201);
  expect(posted).toMatchObject({ event: { route: "filtered_noise", matchedRuleId: rule.id }, deduped: false });
  expect(await request("/api/events/trigger", "POST", trigger)).toEqual({ event: posted.event, deduped: true });
  expect(await request("/api/fast-path/events?limit=1&route=filtered_noise")).toEqual({ events: [posted.event] });
  expect(await request("/api/fast-path/status")).toMatchObject({ stats: { filteredNoise: 1, enabledRules: 1, activeSubscriptions: 1 } });
  expect(await request("/api/status")).toMatchObject({ fastPathStats: { totalEvents: 1 } });
  expect(await request(`${rules}/${rule.id}`, "DELETE")).toEqual({ deleted: true });
  expect(await request(threadRoute, "DELETE")).toEqual({ deleted: true });
  expect(await request(threadRoute, "DELETE")).toEqual({ deleted: false });
  const settings = { companionToolSlimming: false, liveWorkMapEnabled: false };
  expect(await request("/api/settings/autonomy", "PUT", settings)).toMatchObject({ settings });
  expect(await request("/api/settings/autonomy")).toMatchObject({ settings });
  await request("/api/settings/autonomy", "PUT", { companionToolSlimming: "false" }, 400);
  await request("/api/settings/autonomy", "PUT", { liveWorkMapEnabled: 1 }, 400);
  expect(requests).toEqual([]);
});
