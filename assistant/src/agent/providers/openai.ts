import type { ModelProvider, ModelStreamChunk, ModelToolCall, ModelUsage, ToolDescriptor } from "../../types.ts";

export interface OpenAIResponsesOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

interface PricingRate {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
}

const MODEL_PRICING: Record<string, PricingRate> = {
  "gpt-4.1": { inputPerMillion: 2.0, cachedInputPerMillion: 0.5, outputPerMillion: 8.0 },
  "gpt-4.1-mini": { inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.6 },
  "gpt-4.1-nano": { inputPerMillion: 0.1, cachedInputPerMillion: 0.025, outputPerMillion: 0.4 },
  "gpt-5": { inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10.0 },
  "gpt-5-mini": { inputPerMillion: 0.25, cachedInputPerMillion: 0.025, outputPerMillion: 2.0 },
};

const FALLBACK_PRICING: PricingRate = {
  inputPerMillion: 3.0,
  cachedInputPerMillion: 0.75,
  outputPerMillion: 12.0,
};

export function estimateOpenAICostUsd(
  model: string,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number
): number {
  const rate = MODEL_PRICING[model] ?? FALLBACK_PRICING;
  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  const cost =
    (uncachedInput / 1_000_000) * rate.inputPerMillion +
    (cachedTokens / 1_000_000) * rate.cachedInputPerMillion +
    (outputTokens / 1_000_000) * rate.outputPerMillion;
  return Number(cost.toFixed(6));
}

/**
 * Pure SSE frame parser for OpenAI Responses API streaming responses.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<{ event: string; data: string }, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        throw new DOMException("Stream aborted", "AbortError");
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        if (!frame.trim()) continue;
        let eventName = "message";
        const dataLines: string[] = [];

        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }

        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join("\n") };
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * OpenAI Responses API adapter:
 * - Client-owned state (`store: false`, `parallel_tool_calls: false`).
 * - Real SSE streaming with AbortSignal support.
 * - Never logs API key.
 */
export class OpenAIResponsesProvider implements ModelProvider {
  public readonly name = "openai";
  public readonly model: string;
  public readonly isMock = false;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAIResponsesOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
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
    const inputItems =
      request.items && request.items.length > 0
        ? request.items.map((item) => {
            if (item.type === "message") {
              return { role: item.role, content: item.content };
            }
            if (item.type === "function_call") {
              return {
                type: "function_call",
                call_id: item.callId,
                name: item.name,
                arguments: item.argumentsJson,
              };
            }
            return {
              type: "function_call_output",
              call_id: item.callId,
              output: item.output,
            };
          })
        : request.messages.map((m) => ({
            role: m.role,
            content: m.content,
          }));

    const payload: Record<string, unknown> = {
      model: this.model,
      instructions: request.instructions,
      input: inputItems,
      max_output_tokens: request.maxOutputTokens,
      store: false,
      parallel_tool_calls: false,
      stream: true,
    };

    if (request.tools && request.tools.length > 0) {
      payload.tools = request.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: false,
      }));
    }

    const response = await this.fetchImpl(`${this.baseUrl}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(`OpenAI Responses API HTTP ${response.status}: ${errBody.slice(0, 300)}`);
    }

    if (!response.body) {
      throw new Error("OpenAI Responses API returned empty response body.");
    }

    let fullText = "";
    let responseId: string | undefined;
    const toolCallsByItemId = new Map<string, ModelToolCall>();
    const finalizedToolCalls: ModelToolCall[] = [];
    let usage: ModelUsage = {
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };

    for await (const frame of parseSseStream(response.body, request.signal)) {
      if (frame.data === "[DONE]") break;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(frame.data) as Record<string, unknown>;
      } catch {
        continue;
      }

      const eventType = typeof parsed.type === "string" ? parsed.type : frame.event;

      if (eventType === "response.output_text.delta" && typeof parsed.delta === "string") {
        fullText += parsed.delta;
        yield { type: "delta", text: parsed.delta };
      } else if (eventType === "response.output_item.added") {
        const item = parsed.item as Record<string, unknown> | undefined;
        if (item?.type === "function_call" && typeof item.id === "string") {
          toolCallsByItemId.set(item.id, {
            callId: typeof item.call_id === "string" ? item.call_id : item.id,
            name: typeof item.name === "string" ? item.name : "",
            argumentsJson: typeof item.arguments === "string" ? item.arguments : "",
          });
        }
      } else if (eventType === "response.function_call_arguments.delta") {
        const itemId = typeof parsed.item_id === "string" ? parsed.item_id : "";
        const target = toolCallsByItemId.get(itemId);
        if (target && typeof parsed.delta === "string") {
          target.argumentsJson += parsed.delta;
        }
      } else if (eventType === "response.function_call_arguments.done") {
        const itemId = typeof parsed.item_id === "string" ? parsed.item_id : "";
        const target = toolCallsByItemId.get(itemId);
        if (target) {
          if (typeof parsed.arguments === "string") {
            target.argumentsJson = parsed.arguments;
          }
          finalizedToolCalls.push(target);
          yield { type: "tool_call", call: target };
        }
      } else if (eventType === "response.completed") {
        const resp = parsed.response as Record<string, unknown> | undefined;
        if (resp && typeof resp.id === "string") {
          responseId = resp.id;
        }
        // Fallback extract function_call items if server only emitted them in completed payload
        if (finalizedToolCalls.length === 0 && Array.isArray(resp?.output)) {
          for (const outItem of resp.output as Array<Record<string, unknown>>) {
            if (outItem.type === "function_call" && typeof outItem.name === "string") {
              const tc: ModelToolCall = {
                callId: typeof outItem.call_id === "string" ? outItem.call_id : `call_${crypto.randomUUID().slice(0, 8)}`,
                name: outItem.name,
                argumentsJson: typeof outItem.arguments === "string" ? outItem.arguments : "{}",
              };
              finalizedToolCalls.push(tc);
              yield { type: "tool_call", call: tc };
            }
          }
        }
        const rawUsage = resp?.usage as Record<string, unknown> | undefined;
        if (rawUsage) {
          const inputTokens = Number(rawUsage.input_tokens ?? 0);
          const outputTokens = Number(rawUsage.output_tokens ?? 0);
          const details = rawUsage.input_tokens_details as Record<string, unknown> | undefined;
          const cachedTokens = Number(details?.cached_tokens ?? 0);
          usage = {
            inputTokens,
            cachedTokens,
            outputTokens,
            estimatedCostUsd: estimateOpenAICostUsd(this.model, inputTokens, cachedTokens, outputTokens),
          };
        }
      } else if (eventType === "response.failed" || eventType === "error") {
        const errObj = (parsed.error ?? (parsed.response as Record<string, unknown> | undefined)?.error) as
          | Record<string, unknown>
          | undefined;
        const message = typeof errObj?.message === "string" ? errObj.message : "Unknown OpenAI stream error";
        throw new Error(`OpenAI Responses API error: ${message}`);
      }
    }

    yield {
      type: "completed",
      text: fullText,
      toolCalls: finalizedToolCalls.length > 0 ? finalizedToolCalls : undefined,
      usage,
      responseId,
    };
  }
}
