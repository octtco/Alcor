import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { bootstrapAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest, ModelToolCall } from "../src/types.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(envExtra: Record<string, string> = {}, enableHttp = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-wave1-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests: ModelProviderRequest[] = [];
  let respond: (req: ModelProviderRequest) => { text?: string; toolCalls?: ModelToolCall[] } = () => ({ text: "ok" });
  const provider: ModelProvider = {
    name: "wave1-capture",
    model: "test-v1",
    isMock: true,
    async *stream(req) {
      requests.push(req);
      const out = respond(req);
      yield {
        type: "completed",
        text: out.text ?? "",
        toolCalls: out.toolCalls ?? [],
        usage: { inputTokens: 30, cachedTokens: 10, outputTokens: 8, estimatedCostUsd: 0 },
      };
    },
  };
  const cfg = {
    ...loadConfig([], {}),
    dataDir: path.join(root, "data", "assistant"),
    migrationsDir: path.resolve(import.meta.dir, "../migrations"),
    host: "127.0.0.1",
    port: 0,
    providerMode: "mock" as const,
  };
  const commonOverrides = {
    provider,
    disableBackgroundTimers: true,
    env: {
      ASSISTANT_PIM_BACKEND: "memory",
      ...envExtra,
    },
    secretStore: { kind: "local_file" as const, get: () => null, set: () => {}, delete: () => {} },
  };
  const app = enableHttp
    ? bootstrapAssistant(cfg, { ...commonOverrides, disableHttpServer: false })
    : bootstrapAssistant(cfg, { ...commonOverrides, disableHttpServer: true });
  cleanups.push(app.shutdown);
  const primary = app.db.getOrCreatePrimaryBotSession();
  return { app, root, primary, requests, setResponse: (fn: typeof respond) => { respond = fn; } };
}

describe("Core polish: Prompt Cache lanes, tool spill, Worker control, API token auth", () => {
  test("promptCacheKey isolates lanes & large tool outputs spill cleanly to disk", async () => {
    const { app, primary, requests, setResponse } = setup();
    const bigPayload = "LINE_DATA_".repeat(1600);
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

    expect(requests[0]!.promptCacheKey).toBe(primary.id);
    const distillGen = app.gateway.streamModel({
      sessionId: primary.id,
      taskKind: "web_distill",
      metadata: { cacheLane: "web_distill" },
      instructions: "distill",
      messages: [{ role: "user", content: "distill", dataClass: "public" }],
      maxOutputTokens: 64,
    });
    for await (const _ of distillGen) {
      // drain
    }
    expect(requests.at(-1)!.promptCacheKey).toBe(`${primary.id}:web_distill`);
  });

  test("controlWorkSession('update') dispatches once and rebinds paused Worker on model change", async () => {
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
    await new Promise((r) => setTimeout(r, 30));
    await app.runtime.waitForSessionIdle(workSession.id);
    const workerReqs = requests.slice(beforeCount).filter((r) => r.instructions.includes("[WORK SESSION MODE"));
    expect(workerReqs).toHaveLength(1);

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

  test("identity approval includes revisionId, tool_gateway persists runtime dataClass, and server enforces ASSISTANT_API_TOKEN", async () => {
    const { app, primary } = setup({ ASSISTANT_API_TOKEN: "secret-bearer-42" }, true);
    const rev = app.identity.propose("SOUL.md", "# Updated Soul\nHonest partner.", primary.id, "Test proposal");
    const approval = app.toolGateway.ledger.getApproval(rev.approvalId!);
    expect(approval?.details?.revisionId).toBe(rev.id);

    app.toolGateway.registerTool({
      descriptor: {
        name: "runtime_dc_tool",
        description: "Returns restricted dataClass at runtime",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "public",
      },
      async execute() {
        return { output: "sensitive output", dataClass: "restricted" };
      },
    });
    const out = await app.toolGateway.invoke("runtime_dc_tool", {}, {
      sessionId: primary.id,
      channel: "native",
      contextDataClasses: ["public"],
    });
    expect(out.execution.dataClass).toBe("restricted");

    const healthRes = await fetch(`${app.server!.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const unauthApi = await fetch(`${app.server!.url}/api/status`);
    expect(unauthApi.status).toBe(401);
    const authApi = await fetch(`${app.server!.url}/api/status`, {
      headers: { Authorization: "Bearer secret-bearer-42" },
    });
    expect(authApi.status).toBe(200);
  });
});
