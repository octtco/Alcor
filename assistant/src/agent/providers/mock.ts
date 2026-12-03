import type { ModelProvider, ModelStreamChunk, ModelToolCall, ToolDescriptor } from "../../types.ts";

export interface MockModelOptions {
  model?: string;
  chunkDelayMs?: number;
  responseBuilder?: (input: {
    instructions: string;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
  }) => string;
}

function extractPersonaName(instructions: string): string {
  const match = /Name:\s*(.+)/i.exec(instructions);
  return match?.[1]?.trim() || "汐";
}

function parseExplicitToolCommand(
  lastUser: string,
  tools?: ToolDescriptor[]
): ModelToolCall | null {
  if (!tools || tools.length === 0) return null;
  const match = /^\/tool\s+([a-zA-Z0-9_:-]+)\s*(\{[\s\S]*\})?$/.exec(lastUser.trim());
  if (!match) return null;
  const name = match[1]!;
  if (!tools.some((t) => t.name === name)) return null;
  return {
    callId: `call_${crypto.randomUUID().slice(0, 10)}`,
    name,
    argumentsJson: match[2]?.trim() || "{}",
  };
}

function defaultMockReply(
  instructions: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  lastToolOutput?: string
): string {
  const personaName = extractPersonaName(instructions);
  if (lastToolOutput) {
    return `[${personaName} · Mock 模式] 已完成本步工具执行，真实结构化状态已展示在上方卡片中。需要继续处理什么可以随时说。`;
  }

  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content.trim() ?? "";

  if (!lastUser) {
    return `[Mock 模式 · ${personaName}] 我已就绪。当前未配置真实 OpenAI API Key，因此以本地 Mock 适配器响应。`;
  }

  return (
    `[${personaName} · Mock 模式] 收到你的消息：「${lastUser.slice(0, 120)}${lastUser.length > 120 ? "…" : ""}」。\n\n` +
    `当前运行在完整本地内核之上（支持工具权限网关、可撤销工作区、Work Session、记忆学习与定时简报），` +
    `仅语言生成由本地 MockAdapter 模拟。可用 \`/tool workspace_list {}\` 离线体验工具链路，或配置 OPENAI_API_KEY 接入真实模型。`
  );
}

function splitIntoChunks(text: string, chunkSize = 8): string[] {
  const chunks: string[] = [];
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i += chunkSize) {
    chunks.push(chars.slice(i, i + chunkSize).join(""));
  }
  return chunks.length > 0 ? chunks : [""];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Deterministic, clearly labeled local Mock provider for offline verification and tests.
 */
export class MockModelProvider implements ModelProvider {
  public readonly name = "mock";
  public readonly model: string;
  public readonly isMock = true;
  private readonly chunkDelayMs: number;
  private readonly responseBuilder?: MockModelOptions["responseBuilder"];

  constructor(options: MockModelOptions = {}) {
    this.model = options.model ?? "mock-local-v1";
    this.chunkDelayMs = options.chunkDelayMs ?? 15;
    this.responseBuilder = options.responseBuilder;
  }

  public async *stream(request: {
    instructions: string;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
    items?: Array<
      | { type: "message"; role: "user" | "assistant"; content: string }
      | { type: "function_call"; callId: string; name: string; argumentsJson: string }
      | { type: "function_call_output"; callId: string; output: string }
    >;
    tools?: ToolDescriptor[];
    maxOutputTokens: number;
    signal?: AbortSignal;
  }): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const hasToolOutputAlready = Boolean(request.items?.some((it) => it.type === "function_call_output"));
    const lastUser = [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";

    if (!hasToolOutputAlready) {
      const mockToolCall = parseExplicitToolCommand(lastUser, request.tools);
      if (mockToolCall) {
        yield { type: "tool_call", call: mockToolCall };
        yield {
          type: "completed",
          text: "",
          toolCalls: [mockToolCall],
          usage: { inputTokens: 20, cachedTokens: 0, outputTokens: 12, estimatedCostUsd: 0 },
          responseId: `mock_tc_${crypto.randomUUID().slice(0, 8)}`,
        };
        return;
      }
    }

    const lastToolOut = [...(request.items ?? [])]
      .reverse()
      .find((it) => it.type === "function_call_output")?.output;

    const fullText = this.responseBuilder
      ? this.responseBuilder({ instructions: request.instructions, messages: request.messages })
      : defaultMockReply(request.instructions, request.messages, lastToolOut);

    const chunks = splitIntoChunks(fullText, 8);
    let emitted = "";

    for (const piece of chunks) {
      if (request.signal?.aborted) {
        throw new DOMException("Mock stream aborted", "AbortError");
      }
      await sleep(this.chunkDelayMs, request.signal);
      emitted += piece;
      yield { type: "delta", text: piece };
    }

    const inputChars =
      request.instructions.length + request.messages.reduce((sum, m) => sum + m.content.length, 0);
    const inputTokens = Math.max(1, Math.ceil(inputChars / 4));
    const outputTokens = Math.max(1, Math.ceil(emitted.length / 4));

    yield {
      type: "completed",
      text: emitted,
      usage: {
        inputTokens,
        cachedTokens: 0,
        outputTokens,
        estimatedCostUsd: 0,
      },
      responseId: `mock_${crypto.randomUUID().slice(0, 12)}`,
    };
  }
}
