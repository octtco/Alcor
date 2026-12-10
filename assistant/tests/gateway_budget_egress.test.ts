import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { OpenAIResponsesProvider } from "../src/agent/providers/openai.ts";
import { BudgetExceededError, BudgetLedger } from "../src/kernel/gateway.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { evaluateEgressPolicy } from "../src/kernel/gateway.ts";
import { EgressBlockedError, KernelGateway } from "../src/kernel/gateway.ts";
import type { ModelStreamChunk } from "../src/types.ts";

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

async function drain(gen: AsyncGenerator<ModelStreamChunk, void, unknown>): Promise<ModelStreamChunk[]> {
  const chunks: ModelStreamChunk[] = [];
  for await (const c of gen) {
    chunks.push(c);
  }
  return chunks;
}

describe("KernelGateway: Egress policy, atomic budget reservation & OpenAI Responses adapter", () => {
  test("Data egress matrix enforces separation across data classes and targets", () => {
    expect(evaluateEgressPolicy(["public"], "telegram").allowed).toBe(true);
    expect(evaluateEgressPolicy(["personal"], "openai_model").allowed).toBe(true);
    expect(evaluateEgressPolicy(["personal"], "search_mcp").allowed).toBe(false);
    expect(evaluateEgressPolicy(["restricted"], "openai_model").allowed).toBe(false);
    expect(
      evaluateEgressPolicy(["restricted"], "openai_model", { allowRestrictedModelEgress: true }).allowed
    ).toBe(true);
    expect(evaluateEgressPolicy(["restricted"], "telegram").allowed).toBe(false);
    expect(evaluateEgressPolicy(["secret"], "openai_model", { allowRestrictedModelEgress: true }).allowed).toBe(
      false
    );
    expect(evaluateEgressPolicy(["secret"], "local").allowed).toBe(true);
  });

  test("Gateway blocks restricted data without opt-in and blocks inline API keys as defense-in-depth", async () => {
    const dataDir = makeTempDir("pa-egress-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const session = db.createSession({ kind: "bot", title: "出站测试" });
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      maxOutputTokensCap: 512,
    });

    // Restricted blocked by default
    await expect(
      drain(
        gateway.streamModel({
          sessionId: session.id,
          instructions: "Neutral",
          messages: [{ role: "user", content: "我的私密体检报告", dataClass: "restricted" }],
          maxOutputTokens: 256,
        })
      )
    ).rejects.toBeInstanceOf(EgressBlockedError);

    // Allowed with explicit opt-in
    const okChunks = await drain(
      gateway.streamModel({
        sessionId: session.id,
        instructions: "Neutral",
        messages: [{ role: "user", content: "我的私密体检报告", dataClass: "restricted" }],
        maxOutputTokens: 256,
        allowRestrictedModelEgress: true,
      })
    );
    expect(okChunks.some((c) => c.type === "completed")).toBe(true);

    // Inline API key pattern ALWAYS blocked even if tagged `personal`
    await expect(
      drain(
        gateway.streamModel({
          sessionId: session.id,
          instructions: "Neutral",
          messages: [
            { role: "user", content: "这是我的 key sk-proj-abcdefghijklmnopqrstuvwxyz123456", dataClass: "personal" },
          ],
          maxOutputTokens: 256,
        })
      )
    ).rejects.toBeInstanceOf(EgressBlockedError);

    const blockedAudits = db.listAuditEvents(20).filter((e) => e.eventType === "gateway.egress_blocked");
    expect(blockedAudits.length).toBe(2);
    db.close();
  });

  test("Atomic concurrent budget reservation prevents overspending the daily limit", async () => {
    const dataDir = makeTempDir("pa-budget-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const s1 = db.createSession({ kind: "bot", title: "并发1" });
    const s2 = db.createSession({ kind: "work", title: "并发2" });

    // Daily limit $0.10, each request reserves $0.06 -> strictly 1 succeeds, 1 rejected
    const budget = new BudgetLedger(db, { dailyLimitUsd: 0.1, turnLimitUsd: 0.08 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 25 }),
      maxOutputTokensCap: 512,
    });

    const [r1, r2] = await Promise.allSettled([
      drain(
        gateway.streamModel({
          sessionId: s1.id,
          instructions: "Test",
          messages: [{ role: "user", content: "A", dataClass: "public" }],
          maxOutputTokens: 128,
          estimatedReserveUsd: 0.06,
        })
      ),
      drain(
        gateway.streamModel({
          sessionId: s2.id,
          instructions: "Test",
          messages: [{ role: "user", content: "B", dataClass: "public" }],
          maxOutputTokens: 128,
          estimatedReserveUsd: 0.06,
        })
      ),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BudgetExceededError);
    db.close();
  });

  test("OpenAIResponsesProvider routes the prompt cache, supports parallel tools and parses cached usage", async () => {
    const requests: Array<{ body: Record<string, unknown>; headers: Headers }> = [];

    const fakeFetch: typeof fetch = (async (_url, init) => {
      requests.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });

      const ssePayload = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "你好，" })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "世界！" })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_test_001",
            usage: {
              input_tokens: 1000,
              output_tokens: 200,
              input_tokens_details: { cached_tokens: 600 },
            },
          },
        })}\n\n`,
      ].join("");

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(ssePayload));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );
    }) as typeof fetch;

    const provider = new OpenAIResponsesProvider({
      apiKey: "test-key-not-logged",
      model: "gpt-4.1",
      fetchImpl: fakeFetch,
    });

    const request = { sessionId: "sess_cache_test", instructions: "System instructions",
      messages: [{ role: "user" as const, content: "Hi" }], maxOutputTokens: 256 };
    const chunks = await drain(provider.stream(request));
    await drain(provider.stream({ ...request, parallelToolCalls: false }));

    expect(requests[0]?.headers.get("Authorization")).toBe("Bearer test-key-not-logged");
    expect(requests[0]?.headers.get("session_id")).toBe(request.sessionId);
    expect(requests[0]?.body).toMatchObject({
      store: false, stream: true, parallel_tool_calls: true, prompt_cache_key: request.sessionId,
    });
    expect(requests[1]?.body.parallel_tool_calls).toBe(false);

    const deltas = chunks.filter((c) => c.type === "delta").map((c) => c.text).join("");
    expect(deltas).toBe("你好，世界！");

    const completed = chunks.find((c) => c.type === "completed");
    expect(completed?.type).toBe("completed");
    if (completed?.type === "completed") {
      expect(completed.responseId).toBe("resp_test_001");
      expect(completed.usage.inputTokens).toBe(1000);
      expect(completed.usage.cachedTokens).toBe(600);
      expect(completed.usage.outputTokens).toBe(200);
      expect(completed.usage.estimatedCostUsd).toBeGreaterThan(0);
    }
  });
});
