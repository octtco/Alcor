import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentTurnToolOutputs } from "../src/agent/conversation_items.ts";
import { assertSafeHostReadFile, readSafeUtf8File } from "../src/agent/tools/knowledge_tools.ts";
import { createWebTools } from "../src/agent/tools/web_tools.ts";
import { loadConfig } from "../src/config.ts";
import { computeApprovalBindingHash } from "../src/kernel/policy.ts";
import type { ToolInvokeOutcome } from "../src/kernel/tool_gateway.ts";
import { bootstrapAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest, ModelToolCall, RuntimeEvent } from "../src/types.ts";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

const fileWrite = (filename: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content);
  return filename;
};

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-step6-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests: ModelProviderRequest[] = [];
  let respond: (request: ModelProviderRequest) => ModelToolCall[] | Promise<ModelToolCall[]> = () => [];
  const provider: ModelProvider = {
    name: "step6-capture", model: "test", isMock: true,
    async *stream(request) {
      const snapshot = { ...request, items: request.items?.slice() };
      requests.push(snapshot);
      const toolCalls = await respond(snapshot);
      yield { type: "completed", text: toolCalls.length ? "" : "已处理", toolCalls,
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
  const session = app.db.getOrCreatePrimaryBotSession();
  cleanups.push(app.shutdown);
  return { app, root, requests, session,
    setResponse: (handler: typeof respond) => { respond = handler; },
    send: (dataClass?: "public") => app.runtime.sendMessage({ sessionId: session.id, content: "请检查文件", dataClass }),
    invoke: (name: string, args: Record<string, unknown>) => app.toolGateway.invoke(name, args, {
      sessionId: session.id, channel: session.channel, contextDataClasses: ["personal"],
    }),
    async request<T>(url: string, body: object | null, status: number, method = "POST"): Promise<T> {
      const response = await fetch(app.server.url + url, {
        method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
      });
      const payload = await response.json();
      expect({ status: response.status, payload }).toMatchObject({ status });
      return payload as T;
    },
  };
}

function call(name: string, args: object = {}, callId = name): ModelToolCall {
  return { name, callId, argumentsJson: JSON.stringify(args) };
}
const hasToolOutput = (request: ModelProviderRequest) => currentTurnToolOutputs(request.items).length > 0;
const started = "tool.started", completed = "tool.completed";
const isActivity = (event: RuntimeEvent) => event.type === started || event.type === completed;

test("streams discovery and asynchronous execution in order to subscribers and WebSocket clients", async () => {
  const { app, session, send, setResponse } = setup();
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const events: RuntimeEvent[] = [];
  app.runtime.subscribe((event) => events.push(event));
  app.toolGateway.registerTool({
    descriptor: {
      name: "step6_delayed", description: "Test tool", parameters: { type: "object", properties: {} },
      defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public",
    },
    async execute() {
      entered.resolve();
      await release.promise;
      return { output: "Done" };
    },
  });
  const ws = new WebSocket(app.server.url.replace(/^http/, "ws") + "/ws");
  cleanups.push(() => ws.close());
  const open = Promise.withResolvers<void>(), completeOverWs = Promise.withResolvers<void>();
  const received: RuntimeEvent[] = [];
  ws.onopen = () => open.resolve();
  ws.onerror = () => open.reject(new Error("WebSocket did not open"));
  ws.onmessage = ({ data }) => {
    const event = JSON.parse(String(data)) as RuntimeEvent;
    if (isActivity(event)) received.push(event);
    if (event.type === completed && event.callId === "run") completeOverWs.resolve();
  };
  await open.promise;
  setResponse((request) => hasToolOutput(request) ? [] : [
    call("tool_search", { query: "step6_delayed" }, "discover"), call("step6_delayed", {}, "run"),
  ]);
  const turn = send();
  try {
    await entered.promise;
    expect(events.filter(isActivity)).toEqual([
      expect.objectContaining({ type: started, callId: "discover", summary: "查找扩展工具：step6_delayed" }),
      expect.objectContaining({ type: completed, callId: "discover", status: "completed" }),
      expect.objectContaining({ type: started, callId: "run", toolName: "step6_delayed" }),
    ]);
  } finally {
    release.resolve();
  }
  const result = await turn.completion;
  await completeOverWs.promise;
  expect(result.error).toBeUndefined();
  const activity = events.filter(isActivity);
  expect(activity).toHaveLength(4);
  expect(activity[3]).toMatchObject({ type: completed, callId: "run", status: "completed" });
  for (const event of activity) {
    expect(event).toMatchObject({ sessionId: session.id, messageId: result.assistantMessage.id });
  }
  expect(received).toEqual(JSON.parse(JSON.stringify(activity)));
  expect(events.findIndex((event) => event.type === "message.completed")).toBeGreaterThan(events.indexOf(activity[3]!));
});

test("replays native tool pairs, declares historical deferred tools and clears older outputs", async () => {
  const { app, requests, send, setResponse, session } = setup();
  const blockedUrl = `https://example.com/blocked/${"x".repeat(450)}`;
  const firstUrl = "https://example.com/first";
  const nextUrl = "https://example.com/next";
  const firstOutput = "first-result-marker";
  const nextOutput = "recent-result-marker";
  const fetchImpl = (async (input) => {
    if (input === blockedUrl) return new Response("Forbidden", { status: 403 });
    return new Response(`${input === firstUrl ? firstOutput : nextOutput} ${"a".repeat(2_000)}`);
  }) as typeof fetch;
  const [webFetch] = createWebTools({ fetchImpl, ssrfOptions: { skipDnsLookup: true } });
  app.toolGateway.registerTool(webFetch!);
  const deferredName = "step6_deferred_lookup";
  const deferredArgs = { text: "long argument ".repeat(400) };
  const descriptor = {
    name: deferredName, description: "Step 6 deferred lookup",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public",
  } as const;
  app.toolGateway.registerTool({ descriptor, async execute() { return { output: "deferred result" }; } });

  setResponse((request) => {
    const outputs = currentTurnToolOutputs(request.items);
    if (outputs.length === 0) return [
      call("tool_search", { query: deferredName }, "discover"),
      call("web_fetch", { url: blockedUrl }, "fc|bad:id"),
      call("web_fetch", { url: firstUrl }, "first"),
    ];
    if (outputs.length === 3 && request.tools?.some((tool) => tool.name === deferredName))
      return [call(deferredName, deferredArgs)];
    return [];
  });
  const first = await send("public").completion;
  expect(first.assistantMessage.status).toBe("committed");
  const saved = app.db.getMessage(first.assistantMessage.id)!;
  const trace = saved.metadata.toolTrace!;
  expect(trace.map(({ callId, toolName, status }) => [callId, toolName, status])).toEqual([
    ["discover", "tool_search", "completed"], ["fc|bad:id", "web_fetch", "failed"], ["first", "web_fetch", "completed"],
    [deferredName, deferredName, "completed"],
  ]);
  expect(requests[0]!.tools?.some((tool) => tool.name === deferredName)).toBe(false);
  expect(trace[1]!.argsPreview).toHaveLength(240);
  expect(trace[1]!.errorText).toHaveLength(400);
  expect(trace[1]!.errorText).toContain("HTTP 403");
  const outputPreview = trace[2]!.outputPreview!;
  expect(outputPreview).toHaveLength(1_500);
  expect(outputPreview).toContain(firstOutput);
  expect(JSON.parse(trace[1]!.argumentsJson!)).toEqual({ url: blockedUrl });
  expect(trace[3]!.argumentsJson!.length).toBeLessThanOrEqual(4_000);
  expect(JSON.parse(trace[3]!.argumentsJson!)).toEqual({
    _truncated: true, preview: JSON.stringify(deferredArgs).slice(0, 240),
  });

  setResponse(() => []);
  const followup = await send("public").completion;
  expect(followup.assistantMessage.metadata.toolTrace).toBeUndefined();
  const secondRequest = requests.at(-1)!;
  const calls = secondRequest.items!.filter((item) => item.type === "function_call");
  const outputs = secondRequest.items!.filter((item) => item.type === "function_call_output");
  expect(calls.map(({ name }) => name)).toEqual(["tool_search", "web_fetch", "web_fetch", deferredName]);
  expect(calls.map(({ callId }) => callId)).toEqual(outputs.map(({ callId }) => callId));
  expect(calls[1]!.callId).toMatch(/^hist_[a-zA-Z0-9_-]{1,59}$/);
  expect(calls[1]!.argumentsJson).toBe(trace[1]!.argumentsJson!);
  expect(outputs[1]!.output).toContain("HTTP 403");
  expect(outputs[2]!.output).toBe(outputPreview);
  expect(secondRequest.items!.indexOf(outputs[1]!)).toBe(secondRequest.items!.indexOf(calls[1]!) + 1);
  expect(secondRequest.messages.find(({ role }) => role === "assistant")?.content).toBe(saved.content);
  expect(secondRequest.items).toContainEqual({ type: "message", role: "assistant", content: saved.content });
  expect(secondRequest.messages.some(({ content }) => content.includes("[内核记录"))).toBe(false);
  expect(secondRequest.tools?.some((tool) => tool.name === deferredName)).toBe(true);

  setResponse((request) => hasToolOutput(request) ? [] : [call("web_fetch", { url: nextUrl }, calls[1]!.callId)]);
  for (let i = 0; i < 4; i += 1) {
    expect((await send("public").completion).assistantMessage.status).toBe("committed");
  }
  setResponse(() => []);
  // Hot cache window (<5 min, <40k clearable chars) keeps historical outputs frozen to preserve Prompt Cache.
  await send("public").completion;
  const hotOutputs = requests.at(-1)!.items!.filter((item) => item.type === "function_call_output");
  expect(hotOutputs[2]!.output).toContain(firstOutput);
  // Once the 5-minute Prompt Cache window cools down, the monotonic watermark advances and clears older outputs in a batch.
  app.db.updateSessionToolClearState(session.id, { lastModelCallAt: new Date(Date.now() - 6 * 60_000).toISOString() });
  await send("public").completion;
  const replay = requests.at(-1)!.items!;
  const replayCalls = replay.filter((item) => item.type === "function_call");
  const replayOutputs = replay.filter((item) => item.type === "function_call_output");
  expect(replayCalls).toHaveLength(8);
  expect(new Set(replayCalls.map(({ callId }) => callId)).size).toBe(replayCalls.length);
  expect(replayCalls.map(({ callId }) => callId)).toEqual(replayOutputs.map(({ callId }) => callId));
  expect(replayCalls[2]!.argumentsJson).toBe(JSON.stringify({ url: firstUrl }));
  expect(replayOutputs[2]!.output).toBe("[tool output cleared; status=completed]");
  expect(replayOutputs[1]!.output).toBe(`[tool output cleared; status=failed; error=${trace[1]!.errorText!.slice(0, 200)}]`);
  for (const { output } of replayOutputs.slice(4)) expect(output).toContain(nextOutput);

  app.toolGateway.policy.setRule(descriptor, { mode: "auto_allow", enabled: false });
  app.toolGateway.unregisterTool("web_fetch");
  await send("public").completion;
  const afterRemoval = requests.at(-1)!;
  expect(afterRemoval.items!.filter((item) => item.type === "function_call").map(({ name }) => name)).toEqual(["tool_search"]);
  expect(afterRemoval.tools?.some(({ name }) => name === deferredName || name === "web_fetch")).toBe(false);
});

test("replays an empty interrupted assistant turn without an empty text block or private outputs", async () => {
  const { app, requests, send, session } = setup();
  app.gateway.setSlotScope("companion", "public_only");
  app.db.insertMessage({ sessionId: session.id, role: "user", dataClass: "public", status: "committed", content: "Prior task" });
  app.db.insertMessage({ sessionId: session.id, role: "assistant", dataClass: "public", status: "interrupted", content: "",
    metadata: { toolTrace: [
      { callId: "public", toolName: "web_fetch", status: "completed", argsPreview: '{"url":"https://example.com"}',
        dataClass: "public", outputPreview: "Public output" },
      { callId: "private", toolName: "workspace_read", status: "completed", argsPreview: '{"path":"sensitive.txt"}',
        dataClass: "personal", outputPreview: "Private output" },
    ] } });

  expect((await send("public").completion).assistantMessage.status).toBe("committed");
  const items = requests[0]!.items!;
  expect(items.map(({ type }) => type)).toEqual(["message", "function_call", "function_call_output", "message"]);
  expect(items[1]).toMatchObject({ type: "function_call", name: "web_fetch", argumentsJson: '{"url":"https://example.com"}' });
  expect(items[2]).toMatchObject({ type: "function_call_output", output: "Public output" });
  expect(requests[0]!.messages.map(({ content }) => content)).toEqual(["Prior task", "请检查文件"]);
});

test("imports UTF-8 attachments with previews, safe names, unique paths and a local-file audit", async () => {
  type Attachment = { workspacePath: string; basename: string; preview: string; content?: string };
  const { app, root, request } = setup();
  const upload = "/api/workspace/import-upload";
  const content = "笔记 café\n";
  const uploaded = await request<Attachment>(upload, { filename: "..//笔记\\清单!.md", content }, 201);
  expect(uploaded).toMatchObject({ basename: "笔记清单.md", sizeBytes: Buffer.byteLength(content),
    preview: content, content, fullIncluded: true });
  expect(uploaded.workspacePath).toMatch(/^inbox_files\/[^/]+-笔记清单\.md$/);
  expect(fs.readFileSync(path.join(app.workspace.workspaceDir, uploaded.workspacePath), "utf8")).toBe(content);
  const duplicate = await request<Attachment>(upload, { filename: "笔记清单.md", content: "" }, 201);
  expect(duplicate.workspacePath).not.toBe(uploaded.workspacePath);
  expect(duplicate.content).toBe("");
  const longName = await request<Attachment>(upload, { filename: "界".repeat(100), content }, 201);
  expect(longName.basename.length).toBeLessThanOrEqual(80);
  expect(fs.readFileSync(path.join(app.workspace.workspaceDir, longName.workspacePath), "utf8")).toBe(content);

  const body = "知识".repeat(9_000);
  const hostPath = fileWrite(path.join(root, "notes", "日志.md"), body);
  const imported = await request<Attachment>("/api/workspace/import-local-path", { hostPath }, 201);
  expect(imported).toMatchObject({ hostPath, basename: "日志.md", sizeBytes: Buffer.byteLength(body),
    truncated: false, preview: body.slice(0, 4_000), fullIncluded: false });
  expect(imported.content).toBeUndefined();
  expect(fs.readFileSync(path.join(app.workspace.workspaceDir, imported.workspacePath), "utf8")).toBe(body);
  expect(app.db.listAuditEvents()).toContainEqual(expect.objectContaining({
    eventType: "workspace.user_imported_local_file", actor: "user",
    payload: { hostPath, workspacePath: imported.workspacePath, sizeBytes: Buffer.byteLength(body) },
  }));
});

test("rejects protected, linked, non-text, oversized and invalid import inputs", async () => {
  const { app, root, request } = setup();
  const host = path.join(root, "notes");
  const regular = fileWrite(path.join(host, "regular.txt"), "ok");
  const alias = path.join(root, "alias");
  fs.symlinkSync(regular, path.join(host, "file-link"));
  fs.symlinkSync(host, alias);
  const hardlink = path.join(host, "hard-link");
  fs.linkSync(regular, hardlink);
  const binary = fileWrite(path.join(host, "binary.txt"), "binary\0text");
  const invalidUtf8 = fileWrite(path.join(host, "invalid.txt"), Buffer.from([0xff, 0xfe]));
  const large = fileWrite(path.join(host, "large.txt"), "界".repeat(170_667));
  const prod = fileWrite(path.join(app.db.dataDir, "protected.txt"), "private");
  const secret = path.join(os.homedir(), ".ssh", "step6-private");
  const local = "/api/workspace/import-local-path";
  for (const hostPath of [prod, secret, "/etc/hosts", path.join(host, "file-link"), path.join(alias, "regular.txt"),
    hardlink, binary, invalidUtf8, large, host, "relative.txt", "", "bad\0path", path.join(host, "missing.txt")]) {
    await request(local, { hostPath }, 400);
  }
  const upload = "/api/workspace/import-upload";
  for (const body of [null, { filename: "" }, { filename: "a", content: "bad\0content" },
    { filename: "a", content: false }, { filename: "a", content: "界".repeat(170_667) }]) {
    await request(upload, body, 400);
  }
  expect(fs.existsSync(path.join(app.workspace.workspaceDir, "inbox_files"))).toBe(false);
  expect(app.db.listAuditEvents().some((event) => event.eventType === "workspace.user_imported_local_file")).toBe(false);
  const mockHome = path.join(root, "fake-home");
  const kube = fileWrite(path.join(mockHome, ".kube", "config"), "private");
  expect(() => assertSafeHostReadFile(kube, { homeDir: mockHome, productionDataDir: app.db.dataDir })).toThrow(/protected/);
  const sample = fileWrite(path.join(host, "truncate.txt"), "a世界");
  expect(readSafeUtf8File(sample, 3, true)).toEqual({ content: "a", sizeBytes: 7, truncated: true });
});

test("authorizes canonical knowledge roots and searches and reads only safe text inside them", async () => {
  const { app, root, request, invoke } = setup();
  const doc = fileWrite(path.join(root, "knowledge", "sub", "notes.md"), "first\nNeedle in text\nlast\n");
  const knowledge = path.join(root, "knowledge");
  const alias = path.join(root, "knowledge-alias");
  fs.symlinkSync(knowledge, alias);
  const outside = fileWrite(path.join(root, "other", "outside.md"), "needle outside");
  fileWrite(path.join(knowledge, "Needle-file.md"), "match by name");
  fileWrite(path.join(knowledge, ".git", "ignored.md"), "needle");
  fs.symlinkSync(outside, path.join(knowledge, "doc-link"));
  fs.symlinkSync(path.dirname(outside), path.join(knowledge, "dir-link"));
  fs.linkSync(outside, path.join(knowledge, "hard-link"));
  const route = "/api/settings/autonomy";
  const read = async (args: Record<string, unknown>) => {
    const { execution, outputText } = await invoke("knowledge_read", args);
    expect(execution).toMatchObject({ status: "completed", dataClass: "personal" });
    return JSON.parse(outputText) as unknown;
  };

  const { readOnlyKnowledgeDirs, allowReadBoundSpaces, ...oldSettings } = app.autonomy.getSettings();
  expect({ readOnlyKnowledgeDirs, allowReadBoundSpaces }).toEqual({ readOnlyKnowledgeDirs: [], allowReadBoundSpaces: true });
  app.db.setState("autonomy_v021", JSON.stringify(oldSettings));
  expect(app.autonomy.getSettings()).toMatchObject({ readOnlyKnowledgeDirs: [], allowReadBoundSpaces: true });
  expect(await read({ action: "roots" })).toMatchObject({ roots: [], message: expect.any(String) });
  expect(await request(route, { readOnlyKnowledgeDirs: [knowledge, alias] }, 200, "PUT"))
    .toMatchObject({ settings: { readOnlyKnowledgeDirs: [knowledge] } });
  for (const bad of ["/", os.homedir(), app.db.dataDir, root, path.join(os.homedir(), ".ssh"), doc, "relative"]) {
    await request(route, { readOnlyKnowledgeDirs: [bad] }, 400, "PUT");
  }
  await request(route, { readOnlyKnowledgeDirs: Array(21).fill(knowledge) }, 400, "PUT");
  await request(route, { readOnlyKnowledgeDirs: [1] }, 400, "PUT");
  await request(route, { allowReadBoundSpaces: "true" }, 400, "PUT");

  expect(await read({ action: "roots" })).toEqual({ roots: [knowledge] });
  expect(await read({ action: "list" })).toMatchObject({
    path: knowledge, entries: expect.arrayContaining([{ name: "sub", path: path.dirname(doc), type: "directory" }]),
  });
  expect(JSON.stringify(await read({ action: "list" }))).not.toMatch(/\.git|doc-link|dir-link/);
  expect(await read({ action: "search", query: "nEeDlE" })).toEqual({ matches: expect.arrayContaining([
    { path: doc, line: 2, text: "Needle in text" },
    { path: path.join(knowledge, "Needle-file.md"), line: 1, text: "match by name" },
  ]) });
  expect(await read({ action: "search", path: "sub", query: "needle" })).toEqual({
    matches: [{ path: doc, line: 2, text: "Needle in text" }],
  });
  expect(await read({ action: "read", path: "sub/notes.md", startLine: 2, maxLines: 1 })).toEqual({
    path: doc, startLine: 2, endLine: 2, totalLines: 3, truncated: true, content: "2: Needle in text",
  });
  const repeated = fileWrite(path.join(knowledge, "repeated.md"), "repeated text\n".repeat(60));
  expect(await read({ action: "search", query: "repeated text" })).toMatchObject({
    matches: Array.from({ length: 50 }, (_, index) => ({ path: repeated, line: index + 1, text: "repeated text" })),
  });
  for (const target of [outside, "../other/outside.md", "sub/../Needle-file.md", "doc-link", "dir-link/outside.md", "hard-link"]) {
    const { execution } = await invoke("knowledge_read", { action: "read", path: target });
    expect(execution.status).toBe("failed");
  }
  const spacePath = path.join(root, "space");
  const spaceDoc = fileWrite(path.join(spacePath, "reference.md"), "space reference");
  app.spaces.createSpace({ title: "Bound Space", boundRepoPath: spacePath });
  expect(await read({ action: "roots" })).toEqual({ roots: [knowledge, spacePath] });
  expect(await read({ action: "read", path: spaceDoc })).toMatchObject({ content: "1: space reference" });
  app.autonomy.updateSettings({ allowReadBoundSpaces: false });
  expect(await read({ action: "roots" })).toEqual({ roots: [knowledge] });
  expect((await invoke("knowledge_read", { action: "read", path: spaceDoc })).execution.status).toBe("failed");
  app.autonomy.updateSettings({ preset: "balanced" });
  expect(app.autonomy.getSettings()).toMatchObject({ readOnlyKnowledgeDirs: [knowledge], allowReadBoundSpaces: false });
});

test("public-only Companion hides and blocks both host-reading tools", async () => {
  const { app, requests, send, setResponse } = setup();
  app.gateway.setSlotScope("companion", "public_only");
  setResponse((request) => hasToolOutput(request) ? [] : [
    call("knowledge_read", { action: "roots" }), call("host_read_file", { path: "/some/file" }),
  ]);
  const result = await send("public").completion;
  expect(result.error).toBeUndefined();
  expect(result.toolExecutions).toHaveLength(0);
  const names = requests[0]!.tools?.map((tool) => tool.name);
  expect(names).not.toContain("knowledge_read");
  expect(names).not.toContain("host_read_file");
  expect(requests[1]!.items?.filter((item) => item.type === "function_call_output")).toEqual([
    { type: "function_call_output", callId: "knowledge_read", output: "Tool unavailable in public-only scope." },
    { type: "function_call_output", callId: "host_read_file", output: "Tool unavailable in public-only scope." },
  ]);
});

test("binds inline elevation to the exact arguments and continues chat after approval without waiting", async () => {
  const { app, root, send, setResponse, request, session, requests } = setup();
  const filename = fileWrite(path.join(root, "unbound", "notes.txt"), "approved note content");
  const args = { path: filename, reason: "Read the document" };
  const events: RuntimeEvent[] = [];
  app.runtime.subscribe((event) => events.push(event));
  setResponse((modelRequest) => hasToolOutput(modelRequest) ? [] : [call("host_read_file", args)]);
  const result = await send().completion;
  const execution = result.toolExecutions[0]!;
  expect(execution).toMatchObject({ permissionMode: "single_approval", status: "awaiting_approval", result: null });
  const descriptor = app.toolGateway.getDescriptor("host_read_file")!;
  expect(() => app.toolGateway.policy.setRule(descriptor, { mode: "auto_allow", enabled: true })).toThrow();
  const [approval] = app.db.getMessage(result.assistantMessage.id)!.metadata.inlineApprovals!;
  expect(approval).toMatchObject({ status: "pending", toolExecutionId: execution.id,
    bindingHash: computeApprovalBindingHash("host_read_file", args), details: { args } });
  expect(events).toContainEqual(expect.objectContaining({
    type: completed, callId: "host_read_file", status: "awaiting_approval", approval,
  }));

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  setResponse(async () => { entered.resolve(); await release.promise; return []; });
  const route = `/api/inbox/${approval!.id}/approve`;
  try {
    const approved = await request<{ outcome: ToolInvokeOutcome; continuedMessageId: string }>(route, { continueInChat: true }, 200);
    const { continuedMessageId } = approved;
    expect(typeof continuedMessageId).toBe("string");
    expect(approved).toMatchObject({ continuedSessionId: session.id,
      outcome: { execution: { status: "completed", dataClass: "restricted",
        result: { path: filename, basename: "notes.txt", content: "approved note content", truncated: false } } } });
    await entered.promise;
    expect(app.db.getMessage(continuedMessageId)).toMatchObject({ role: "user",
      content: expect.stringContaining("approved note content"), dataClass: "restricted" });
    expect(requests[2]!.messages.at(-1)?.content).toContain("请基于上述已批准获取的内容");
    expect(events).toContainEqual(expect.objectContaining({ type: "inbox.updated", approvalId: approval!.id, botId: "primary" }));
  } finally {
    release.resolve();
    await app.runtime.waitForSessionIdle(session.id);
  }
  expect(app.db.listMessages(session.id).at(-1)).toMatchObject({ role: "assistant", status: "committed" });
  await request(route, { continueInChat: true }, 400);
  expect(requests).toHaveLength(3);

  const blocked = await app.toolGateway.invoke("host_read_file", { path: path.join(app.db.dataDir, "protected.txt") },
    { sessionId: session.id, channel: session.channel, contextDataClasses: ["personal"] });
  const failure = await request<{ continuedMessageId?: string }>(`/api/inbox/${blocked.approval!.id}/approve`, { continueInChat: true }, 200);
  expect(failure).toMatchObject({ outcome: { execution: { status: "failed", errorText: expect.stringContaining("protected") } } });
  expect(failure.continuedMessageId).toBeUndefined();
  expect(requests).toHaveLength(3);
});

for (const status of ["interrupted", "error"] as const) {
  test(`persists approval cards when the turn ends as ${status}`, async () => {
    const { app, root, session, send, setResponse } = setup();
    const filename = fileWrite(path.join(root, "note.txt"), "text");
    setResponse((request) => {
      if (hasToolOutput(request)) throw new Error("Test follow-up failure");
      return [call("host_read_file", { path: filename })];
    });
    app.runtime.subscribe((event) => {
      if (status === "interrupted" && event.type === completed && event.approval) app.runtime.abortSession(session.id);
    });
    const result = await send().completion;
    const message = app.db.getMessage(result.assistantMessage.id)!;
    const approvalId = message.metadata.inlineApprovals?.[0]?.id;
    expect(approvalId).toBeDefined();
    expect(message).toMatchObject({
      status, metadata: {
        inlineApprovals: [{ toolExecutionId: result.toolExecutions[0]!.id, status: "pending" }],
        toolTrace: [{ toolName: "host_read_file", status: "awaiting_approval", approvalId }],
      },
    });
  });
}
