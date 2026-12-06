import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentTurnToolOutputs } from "../src/agent/conversation_items.ts";
import { loadConfig } from "../src/config.ts";
import { bootstrapAssistant, type BootstrappedAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest, ModelStreamChunk } from "../src/types.ts";

class MultiStepTelemetryProvider implements ModelProvider {
  readonly name = "mock-telemetry";
  readonly model = "mock-tel-v1";
  readonly isMock = true;

  async *stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const hasToolOutput = currentTurnToolOutputs(request.items).length > 0;
    const latestUser = request.messages.at(-1)?.content ?? "";
    if (!hasToolOutput && latestUser.includes("查记忆")) {
      yield {
        type: "completed",
        text: "",
        toolCalls: [{ callId: "call_mem_1", name: "memory_search", argumentsJson: JSON.stringify({ query: "京都" }) }],
        usage: { inputTokens: 420, cachedTokens: 210, outputTokens: 28, estimatedCostUsd: 0.0012 },
      };
      return;
    }
    yield { type: "delta", text: "好的，" };
    yield { type: "delta", text: "已核查完成。" };
    yield {
      type: "completed",
      text: "好的，已核查完成。",
      usage: { inputTokens: 680, cachedTokens: 400, outputTokens: 42, estimatedCostUsd: 0.0018 },
    };
  }
}

describe("Telemetry & Execution Observability (per-task tokens, ordered spans, UI clicks)", () => {
  const dirs: string[] = [];
  let app: BootstrappedAssistant | null = null;

  afterEach(() => {
    app?.shutdown();
    app = null;
    for (const d of dirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function boot() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-tel-test-"));
    dirs.push(dataDir);
    const config = { ...loadConfig([], { ASSISTANT_DATA_DIR: dataDir }), port: 0, providerMode: "mock" as const };
    app = bootstrapAssistant(config, {
      provider: new MultiStepTelemetryProvider(),
      disableBackgroundTimers: true,
    });
    return app;
  }

  test("records ordered execution waterfall (context -> model -> tool -> model -> turn) and splits tokens by taskKind", async () => {
    const instance = boot();
    const mainSession = instance.db.getOrCreatePrimaryBotSession();

    // 1. Main chat turn triggering memory_search tool (2 model steps + 1 tool call)
    const mainRes = await instance.runtime.sendMessage({
      sessionId: mainSession.id,
      content: "帮我查记忆里关于京都的住宿偏好",
    }).completion;
    expect(mainRes.assistantMessage.status).toBe("committed");
    expect(typeof mainRes.assistantMessage.metadata.traceId).toBe("string");
    expect(mainRes.assistantMessage.metadata.taskKind).toBe("main_chat");

    // 2. Side chat turn (separate taskKind = side_chat)
    const side = instance.sideChats.createSideChat({ parentSessionId: mainSession.id, topic: "京都手冲咖啡" });
    await instance.runtime.sendMessage({
      sessionId: side.sessionId,
      content: "推荐两家早开门的手冲店",
    }).completion;

    // 3. Verify ordered execution spans via REST API
    const tracesRes = await fetch(`${instance.server.url}/api/telemetry/traces?limit=10`);
    expect(tracesRes.status).toBe(200);
    const tracesBody = (await tracesRes.json()) as {
      traces: Array<{
        traceId: string;
        taskKind: string;
        totalInputTokens: number;
        totalCachedTokens: number;
        totalOutputTokens: number;
        spans: Array<{ seq: number; spanKind: string; name: string; ttftMs: number | null }>;
      }>;
    };
    const mainTrace = tracesBody.traces.find((t) => t.taskKind === "main_chat");
    expect(mainTrace).toBeDefined();
    expect(mainTrace!.totalInputTokens).toBe(420 + 680);
    expect(mainTrace!.totalCachedTokens).toBe(210 + 400);
    expect(mainTrace!.totalOutputTokens).toBe(28 + 42);

    // Exact execution order: seq 1 context_assemble -> seq 2 model_call -> seq 3 tool_call -> seq 4 model_call -> seq 5 turn
    expect(mainTrace!.spans.map((s) => s.spanKind)).toEqual([
      "context_assemble",
      "model_call",
      "tool_call",
      "model_call",
      "turn",
    ]);
    expect(mainTrace!.spans.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(mainTrace!.spans[2]!.name).toBe("tool.memory_search");
    expect(mainTrace!.spans[3]!.ttftMs).not.toBeNull();

    const sideTrace = tracesBody.traces.find((t) => t.taskKind === "side_chat");
    expect(sideTrace).toBeDefined();
    expect(sideTrace!.totalInputTokens).toBe(680);

    // 4. Ingest client UI button clicks & verify secret scrubbing + summary aggregation
    const ingestRes = await fetch(`${instance.server.url}/api/telemetry/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            eventName: "trace_card.dot_click",
            category: "ui_click",
            surface: "dialogue",
            target: "dot_step_1",
            platform: "macos",
            traceId: mainTrace!.traceId,
            properties: { dotIndex: 1, totalSteps: 3, apiKey: "sk-proj-SHOULD-DROP", note: "sk-1234567890abcdefghij1234567890" },
          },
          {
            eventName: "approval.layer_toggle",
            category: "ui_click",
            surface: "dialogue",
            target: "diff_tab",
            platform: "ios",
            properties: { layer: "diff" },
          },
          {
            eventName: "side_chat.distill_submit",
            category: "funnel",
            surface: "side_chat",
            target: "distill_confirm",
            platform: "macos",
            properties: { toMemory: true },
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(202);
    const ingestBody = (await ingestRes.json()) as { accepted: number };
    expect(ingestBody.accepted).toBe(3);

    // Check secret scrubbing on stored events
    const evRes = await fetch(`${instance.server.url}/api/telemetry/events?limit=10`);
    const evBody = (await evRes.json()) as { events: Array<{ eventName: string; properties: Record<string, unknown> }> };
    const dotEvent = evBody.events.find((e) => e.eventName === "trace_card.dot_click");
    expect(dotEvent).toBeDefined();
    expect(dotEvent!.properties.apiKey).toBeUndefined();
    expect(dotEvent!.properties.note).toBe("[REDACTED_SECRET]");

    // Check summary endpoint aggregates per-task tokens, tool stats, clicks, and upgrade signals
    const sumRes = await fetch(`${instance.server.url}/api/telemetry/summary?hours=24`);
    expect(sumRes.status).toBe(200);
    const { summary } = (await sumRes.json()) as {
      summary: {
        totals: { traces: number; modelCalls: number; toolCalls: number; uiEvents: number; totalTokens: number };
        byTaskKind: Array<{ taskKind: string; totalTokens: number }>;
        byTool: Array<{ toolName: string; calls: number }>;
        upgradeSignals: { traceDotClickCount: number; approvalDiffInspectCount: number; sideChatDistillCount: number };
      };
    };
    expect(summary.totals.traces).toBe(2);
    expect(summary.totals.modelCalls).toBe(3);
    expect(summary.totals.toolCalls).toBe(1);
    expect(summary.totals.uiEvents).toBe(3);
    expect(summary.byTaskKind.map((x) => x.taskKind).sort()).toEqual(["main_chat", "side_chat"]);
    expect(summary.byTool[0]?.toolName).toBe("memory_search");
    expect(summary.upgradeSignals.traceDotClickCount).toBe(1);
    expect(summary.upgradeSignals.approvalDiffInspectCount).toBe(1);
    expect(summary.upgradeSignals.sideChatDistillCount).toBe(1);

    // Check NDJSON export
    const exportRes = await fetch(`${instance.server.url}/api/telemetry/export?kind=all`);
    expect(exportRes.status).toBe(200);
    const exportText = await exportRes.text();
    const parsedLines = exportText.trim().split("\n").map((line) => JSON.parse(line));
    expect(parsedLines.length).toBeGreaterThanOrEqual(9);
  });
});
