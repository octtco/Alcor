import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AnthropicMessagesProvider } from "../src/agent/providers/anthropic.ts";
import { MemoryStore } from "../src/agent/memory.ts";
import { PersonaStore } from "../src/agent/persona.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
import { OpenAIChatCompletionsProvider } from "../src/agent/providers/chat_completions.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { OpenAIResponsesProvider } from "../src/agent/providers/openai.ts";
import { BudgetExceededError, BudgetLedger } from "../src/kernel/budget.ts";
import { CredentialBroker, type ManagedSecretName, type SecretStoreBackend } from "../src/kernel/cred_broker.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { EgressBlockedError, KernelGateway, minimizeWorkerContext } from "../src/kernel/gateway.ts";
import { MacOSSeatbeltSandboxRunner, SandboxUnavailableError } from "../src/kernel/sandbox.ts";
import type { ModelProvider, ModelProviderRequest, ModelStreamChunk } from "../src/types.ts";

const migrationsDir = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-step0-"));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => { for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

async function drain(stream: AsyncGenerator<ModelStreamChunk, void, unknown>): Promise<ModelStreamChunk[]> {
  const chunks: ModelStreamChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

function fakeSse(frames: Array<Record<string, unknown> | "[DONE]">): typeof fetch {
  return (async () => new Response(frames.map((frame) => `data: ${frame === "[DONE]" ? frame : JSON.stringify(frame)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  })) as unknown as typeof fetch;
}

describe("Step 0: v0.2 kernel, providers and Seatbelt", () => {
  test("006 incrementally migrates legacy rows; trace and primary-session repositories are typed", () => {
    const dir = tempDir();
    const oldMigrations = path.join(dir, "old");
    fs.mkdirSync(oldMigrations);
    for (const file of fs.readdirSync(migrationsDir).filter((name) => /^00[1-5]_/.test(name))) {
      fs.copyFileSync(path.join(migrationsDir, file), path.join(oldMigrations, file));
    }
    const dataDir = path.join(dir, "data");
    const oldDb = new KernelDatabase({ dataDir, migrationsDir: oldMigrations });
    expect(oldDb.getAppliedMigrations().at(-1)?.version).toBe(5);
    const oldSession = { id: "sess_before_006" };
    oldDb.raw.query(`INSERT INTO sessions (id,kind,title,status,created_at,updated_at)
      VALUES (?, 'bot','Legacy','active',datetime('now'),datetime('now'))`).run(oldSession.id);
    oldDb.raw.query("INSERT INTO memories (id, kind, content, created_at, updated_at) VALUES ('m1', 'fact', 'old', ?, ?)")
      .run(new Date().toISOString(), new Date().toISOString());
    oldDb.raw.query("INSERT INTO budget_ledger (id, provider, model, status, reserved_usd, created_at) VALUES ('b1', 'mock', 'old', 'released', 0, ?)")
      .run(new Date().toISOString());
    oldDb.close();
    const db = new KernelDatabase({ dataDir, migrationsDir });
    expect(db.getAppliedMigrations().map((migration) => migration.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(db.raw.query<{ subject: string }, []>("SELECT subject FROM memories WHERE id = 'm1'").get()?.subject).toBe("user");
    expect(db.raw.query<{ pool: string; role_slot: string }, []>("SELECT pool, role_slot FROM budget_ledger WHERE id = 'b1'").get())
      .toMatchObject({ pool: "foreground", role_slot: "companion" });
    expect(db.getOrCreatePrimaryBotSession().id).toBe(oldSession.id);
    expect(db.getOrCreatePrimaryBotSession().isPrimary).toBe(true);
    const side = db.createSession({ channel: "web_sidechat" });
    expect(db.listSessions("bot").some((session) => session.id === side.id)).toBe(false);
    expect(db.listSessions("bot", { includeSideChats: true }).some((session) => session.id === side.id)).toBe(true);
    const locked = db.updateSessionLockMetadata(oldSession.id, { lockedSlot: "worker", lockedProvider: "openai", lockedModel: "test" });
    expect(locked.lockedSlot).toBe("worker");
    const trace = db.insertTurnTrace({
      sessionId: oldSession.id, messageId: null, roleSlot: "companion", provider: "mock", model: "test",
      identityHashes: { "SOUL.md": "sha256" }, recalledMemoryIds: ["m1"], queryPreview: "hello", dataClass: "public",
      inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd: 0, latencyMs: 2,
      outcomeSignal: "normal", metadata: {},
    });
    db.updateTurnTraceSignal(trace.id, "user_corrected");
    expect(db.listTurnTraces(1, oldSession.id)[0]).toMatchObject({ outcomeSignal: "user_corrected", recalledMemoryIds: ["m1"] });
    db.insertWakeTrace({ wakeKind: "free_wake", decision: "silent", channelTopic: null, backoffLevel: 0,
      seedRefs: ["m1"], reason: "sleep", outputRef: null, costUsd: 0 });
    expect(db.listWakeTraces(1)[0]?.seedRefs).toEqual(["m1"]);
    const tables = db.raw.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
    for (const name of ["identity_revisions", "spaces", "side_chats", "moments", "turn_traces", "wake_traces", "evolution_ledger"]) {
      expect(tables).toContain(name);
    }
    db.close();
  });

  test("research reservations atomically obey both caps and report independent cache rates", async () => {
    const db = new KernelDatabase({ dataDir: tempDir(), migrationsDir });
    const budget = new BudgetLedger(db, { dailyLimitUsd: 0.25, turnLimitUsd: 0.2, researchDailyLimitUsd: 0.12 });
    const settled = await Promise.allSettled([0, 1].map(() => Promise.resolve().then(() => budget.reserve({
      sessionId: null, provider: "mock", model: "m", reserveUsd: 0.08, pool: "background_research", roleSlot: "worker",
    }))));
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(BudgetExceededError);
    const first = settled.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<ReturnType<typeof budget.reserve>>;
    budget.settle(first.value.id, { inputTokens: 100, cachedTokens: 40, outputTokens: 20, estimatedCostUsd: 0.08 });
    const fg = budget.reserve({ sessionId: null, provider: "mock", model: "m", reserveUsd: 0.1 });
    budget.settle(fg.id, { inputTokens: 100, cachedTokens: 20, outputTokens: 20, estimatedCostUsd: 0.1 });
    const summary = budget.getSummary();
    expect(summary.researchPool.settledUsd).toBe(0.08);
    expect(summary.researchPool.promptCacheHitRate).toBe(0.4);
    expect(summary.promptCacheHitRate).toBe(0.3);
    expect(() => budget.reserve({ sessionId: null, provider: "mock", model: "m", reserveUsd: 0.08, pool: "background_research" }))
      .toThrow(BudgetExceededError);
    db.setState("research_daily_budget_usd", "0.02");
    expect(budget.getSummary().researchPool.dailyLimitUsd).toBe(0.02);
    db.setState("research_daily_budget_usd", "0.20");
    expect(() => budget.reserve({ sessionId: null, provider: "mock", model: "m", reserveUsd: 0.08,
      pool: "background_research" })).toThrow(BudgetExceededError);
    db.close();
  });

  test("Credential Broker exposes masked provider status and never returns raw values in status", () => {
    const secrets = new Map<ManagedSecretName, string>();
    const store: SecretStoreBackend = {
      kind: "local_file", get: (name) => secrets.get(name) ?? null,
      set: (name, value) => { secrets.set(name, value); }, delete: (name) => { secrets.delete(name); },
    };
    const broker = new CredentialBroker({}, { store });
    broker.setManagedSecret("ANTHROPIC_API_KEY", "private-test-token-1234567890");
    expect(broker.getProviderApiKey("ANTHROPIC_API_KEY")).toBe("private-test-token-1234567890");
    const status = broker.getProviderSecretStatus("ANTHROPIC_API_KEY");
    expect(status.present).toBe(true);
    expect(status.maskedPreview).not.toContain("private-test-token");
  });

  test("Chat Completions accumulates indexed tool deltas and separate usage frame", async () => {
    const frames = [
      { id: "chat_1", choices: [{ delta: { content: "Hi", tool_calls: [{ index: 0, id: "call_1", function: { name: "search", arguments: '{"q":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"lab"}' } }] } }] },
      { choices: [], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 50 }, completion_tokens: 20 } },
      "[DONE]" as const,
    ];
    const provider = new OpenAIChatCompletionsProvider({ apiKey: "test", model: "m", vendor: "gemini", fetchImpl: fakeSse(frames) });
    const result = await drain(provider.stream({ instructions: "Task", messages: [{ role: "user", content: "Hi" }], maxOutputTokens: 100 }));
    const completed = result.find((chunk) => chunk.type === "completed");
    expect(completed).toMatchObject({ type: "completed", text: "Hi", toolCalls: [{ callId: "call_1", name: "search", argumentsJson: '{"q":"lab"}' }],
      usage: { inputTokens: 100, cachedTokens: 50, outputTokens: 20 } });
  });

  test("Anthropic SSE accumulates text, tool_use input and cache read tokens", async () => {
    const frames = [
      { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 120, cache_read_input_tokens: 40 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tool_1", name: "lookup", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"id":' } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "1}" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", usage: { output_tokens: 30 } },
      { type: "message_stop" },
    ];
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return fakeSse(frames)("https://example.invalid");
    }) as typeof fetch;
    const provider = new AnthropicMessagesProvider({ apiKey: "test", model: "claude-test", fetchImpl });
    const result = await drain(provider.stream({ instructions: "Task", messages: [], items: [
      { type: "message", role: "user", content: "Look up the record" },
      { type: "message", role: "assistant", content: "" },
      { type: "function_call", callId: "fc|bad:id", name: "lookup", argumentsJson: "{}" },
      { type: "function_call_output", callId: "fc|bad:id", output: "done" },
      { type: "message", role: "assistant", content: "" },
    ], maxOutputTokens: 100 }));
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Look up the record" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "fc_bad_id", name: "lookup", input: {}, cache_control: { type: "ephemeral" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "fc_bad_id", content: "done", cache_control: { type: "ephemeral" } }] },
    ]);
    expect(result.find((chunk) => chunk.type === "completed")).toMatchObject({
      type: "completed", text: "Hello", toolCalls: [{ callId: "tool_1", name: "lookup", argumentsJson: '{"id":1}' }],
      usage: { inputTokens: 160, cachedTokens: 40, outputTokens: 30 },
    });
  });

  test("Chat Completions groups parallel tool calls and remaps colliding IDs consistently", async () => {
    let payload: { messages?: unknown[] } = {};
    const fetchImpl = (async (_url, init) => {
      payload = JSON.parse(String(init?.body));
      return fakeSse(["[DONE]"])("https://example.invalid");
    }) as typeof fetch;
    const provider = new OpenAIChatCompletionsProvider({ apiKey: "test", model: "m", vendor: "custom_relay", fetchImpl });
    await drain(provider.stream({ instructions: "Task", messages: [], maxOutputTokens: 100, items: [
      { type: "message", role: "user", content: "Run both lookups" },
      { type: "function_call", callId: "fc|bad:id", name: "a", argumentsJson: '{"id":1}' },
      { type: "function_call", callId: "fc_bad_id", name: "b", argumentsJson: "" },
      { type: "function_call_output", callId: "fc|bad:id", output: "one" },
      { type: "function_call_output", callId: "fc_bad_id", output: "two" },
    ] }));
    expect(payload.messages?.slice(2)).toEqual([
      { role: "assistant", content: "", tool_calls: [
        { id: "fc_bad_id", type: "function", function: { name: "a", arguments: '{"id":1}' } },
        { id: "fc_bad_id_1", type: "function", function: { name: "b", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "fc_bad_id", content: "one" },
      { role: "tool", tool_call_id: "fc_bad_id_1", content: "two" },
    ]);
  });

  test("Responses normalizes matching replay IDs and sends a valid nonempty argument object", async () => {
    let payload: { input?: unknown[] } = {};
    const fetchImpl = (async (_url, init) => {
      payload = JSON.parse(String(init?.body));
      return fakeSse([{ type: "response.completed" }])("https://example.invalid");
    }) as typeof fetch;
    const provider = new OpenAIResponsesProvider({ apiKey: "test", model: "m", fetchImpl });
    await drain(provider.stream({ instructions: "Task", messages: [], maxOutputTokens: 100, items: [
      { type: "message", role: "user", content: "Look up the record" },
      { type: "function_call", callId: "fc|bad:id", name: "lookup", argumentsJson: " " },
      { type: "function_call_output", callId: "fc|bad:id", output: "done" },
    ] }));
    expect(payload.input?.slice(1)).toEqual([
      { type: "function_call", call_id: "fc_bad_id", name: "lookup", arguments: "{}" },
      { type: "function_call_output", call_id: "fc_bad_id", output: "done" },
    ]);
  });

  test("Mock reacts only to tool outputs after its latest user message", async () => {
    const provider = new MockModelProvider({ chunkDelayMs: 0 });
    const request: ModelProviderRequest = {
      instructions: "Task", maxOutputTokens: 100, messages: [{ role: "user", content: "/tool lookup {}" }],
      tools: [{ name: "lookup", description: "Lookup", parameters: { type: "object", properties: {} },
        defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public" }],
      items: [
        { type: "message", role: "user", content: "Prior task" },
        { type: "function_call", callId: "hist_0", name: "lookup", argumentsJson: "{}" },
        { type: "function_call_output", callId: "hist_0", output: "Old result" },
        { type: "message", role: "user", content: "/tool lookup {}" },
      ],
    };
    const chunks = await drain(provider.stream(request));
    const call = chunks.find((chunk) => chunk.type === "tool_call")?.call;
    expect(call?.name).toBe("lookup");
    const finished = await drain(provider.stream({ ...request, items: [...request.items!,
      { type: "function_call", ...call! },
      { type: "function_call_output", callId: call!.callId, output: "Current result" },
    ] }));
    expect(finished.some((chunk) => chunk.type === "tool_call")).toBe(false);
    expect(finished.at(-1)).toMatchObject({ type: "completed", text: expect.stringContaining("已完成本步工具执行") });
  });

  test("stream EOF without protocol completion fails instead of reporting success", async () => {
    const request = { instructions: "Task", messages: [{ role: "user" as const, content: "Hi" }], maxOutputTokens: 100 };
    const chat = new OpenAIChatCompletionsProvider({ apiKey: "test", model: "m", maxRetries: 0, fetchImpl: fakeSse([
      { choices: [{ delta: { content: "partial" } }] },
    ]) });
    await expect(drain(chat.stream(request))).rejects.toThrow(/ended prematurely/);
    const anthropic = new AnthropicMessagesProvider({ apiKey: "test", model: "m", maxRetries: 0, fetchImpl: fakeSse([
      { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } },
    ]) });
    await expect(drain(anthropic.stream(request))).rejects.toThrow(/ended prematurely/);
  });

  test("three slots inherit, cross-vendor restricted data needs two grants, and every call traces", async () => {
    expect(minimizeWorkerContext([
      { role: "user", content: "old task", dataClass: "public" },
      { role: "assistant", content: "unrelated chat", dataClass: "personal" },
      { role: "user", content: "current task", dataClass: "public" },
    ]).map((message) => message.content)).toEqual(["current task"]);
    const db = new KernelDatabase({ dataDir: tempDir(), migrationsDir });
    const main = db.createSession({ kind: "bot" });
    const work = db.createSession({ kind: "work" });
    const companion = new MockModelProvider({ chunkDelayMs: 0 });
    const worker: ModelProvider = { ...companion, name: "anthropic", model: "worker",
      stream: companion.stream.bind(companion) };
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }),
      provider: companion, maxOutputTokensCap: 256 });
    expect(gateway.getSlotInfo("utility").inherited).toBe(true);
    gateway.setSlotConfig("worker", { provider: worker });
    const request = { sessionId: work.id, roleSlot: "worker" as const, instructions: "Task",
      messages: [{ role: "user" as const, content: "private", dataClass: "restricted" as const }], maxOutputTokens: 128 };
    await expect(drain(gateway.streamModel({ ...request, allowRestrictedModelEgress: true }))).rejects.toBeInstanceOf(EgressBlockedError);
    gateway.setSlotConfig("worker", { provider: worker, allowCrossProviderRestricted: true });
    await drain(gateway.streamModel({ ...request, allowRestrictedModelEgress: true, queryPreview: "do not store" }));
    expect(db.getSession(work.id)).toMatchObject({ lockedSlot: "worker", lockedProvider: "anthropic", lockedModel: "worker" });
    gateway.setProvider(new MockModelProvider({ model: "next", chunkDelayMs: 0 }));
    await drain(gateway.streamModel({ sessionId: main.id, instructions: "Hi", messages: [], maxOutputTokens: 64 }));
    expect(gateway.getProviderInfo().model).toBe("next");
    expect(db.listTurnTraces().length).toBe(3);
    expect(db.listTurnTraces(3, work.id)[0]).toMatchObject({ queryPreview: null, roleSlot: "worker", outcomeSignal: "normal" });
    expect(db.listTurnTraces(3, work.id)[1]).toMatchObject({ queryPreview: null, outcomeSignal: "error" });
    gateway.setSlotConfig("worker", { provider: { ...worker, model: "worker-new" }, allowCrossProviderRestricted: true });
    await expect(drain(gateway.streamModel({ ...request, allowRestrictedModelEgress: true }))).rejects.toThrow(/locked/);
    expect(db.listTurnTraces(1, work.id)[0]?.outcomeSignal).toBe("error");
    db.close();
  });

  test("runtime forwards actual identity hashes, recalled IDs and memory sensitivity to traces", async () => {
    const dataDir = tempDir();
    const identityDir = path.join(dataDir, "identity");
    fs.mkdirSync(identityDir);
    fs.writeFileSync(path.join(identityDir, "SOUL.md"), "stable identity");
    const db = new KernelDatabase({ dataDir, migrationsDir });
    const session = db.createSession({ kind: "bot", dataClass: "personal" });
    const memory = new MemoryStore(db);
    const stored = memory.addMemory({ kind: "preference", content: "prefers concise replies",
      confirmation: "confirmed", dataClass: "restricted" });
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }),
      provider: new MockModelProvider({ chunkDelayMs: 0 }), maxOutputTokensCap: 128 });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: new PersonaStore(db),
      contextAugmenter: (params) => memory.buildContextAugmentationWithRefs(params) });
    const result = await runtime.sendMessage({ sessionId: session.id, content: "Hi",
      allowRestrictedModelEgress: true }).completion;
    expect(result.assistantMessage.dataClass).toBe("restricted");
    const trace = db.listTurnTraces(1, session.id)[0]!;
    expect(trace.identityHashes["SOUL.md"]).toMatch(/^[a-f0-9]{64}$/);
    expect(trace.recalledMemoryIds).toContain(stored.memory!.id);
    expect(trace.queryPreview).toBeNull();
    expect(trace.dataClass).toBe("restricted");
    db.close();
  });

  test("Seatbelt fails closed in nested sandbox; on host, all seven negative probes must pass", async () => {
    const dir = tempDir();
    const production = path.join(dir, "production");
    const kernel = path.join(dir, "kernel");
    const evaluator = path.join(dir, "eval");
    const home = path.join(dir, "home");
    const work = path.join(dir, "work");
    for (const item of [production, path.join(production, "identity"), kernel, evaluator, path.join(home, ".ssh"), work]) {
      fs.mkdirSync(item, { recursive: true });
    }
    fs.writeFileSync(path.join(production, "assistant.sqlite"), "private fixture");
    const runner = new MacOSSeatbeltSandboxRunner({ productionDataDir: production, repoKernelDir: kernel,
      repoEvalDir: evaluator, homeDir: home });
    const spec = { profile: "coding_workspace" as const, command: "/bin/echo", args: ["ok"], cwd: work,
      allowedWorkDirs: [work] };
    await expect(runner.run(spec)).rejects.toBeInstanceOf(SandboxUnavailableError);
    const probe = await runner.probe();
    if (probe.nestedSandboxBlocked || process.platform !== "darwin") {
      expect(probe.passed).toBe(false);
      await expect(runner.run(spec)).rejects.toBeInstanceOf(SandboxUnavailableError);
    } else {
      expect(probe.passed).toBe(true);
      expect(Object.values(probe.checks)).toEqual(Array(8).fill(true));
      expect((await runner.run(spec)).stdout.trim()).toBe("ok");
    }
  });
});
