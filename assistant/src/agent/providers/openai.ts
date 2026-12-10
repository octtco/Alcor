import type { ModelProvider, ModelProviderRequest, ModelStreamChunk, ModelToolCall, ModelUsage } from "../../types.ts";
import { createToolCallIdMap, parseToolArguments } from "../conversation_items.ts";

import {
  providerStreamError, readProviderHttpError, retryOptions, StreamIdleTimeoutError, StreamInterruptedError, streamWithRetry, type ProviderRetryOptions,
} from "./http_retry.ts";

function messageContent({ content, images }: ModelProviderRequest["messages"][number]) {
  if (!images?.length) return content;
  return [
    ...(content ? [{ type: "input_text", text: content }] : []),
    ...images.map(({ mimeType, dataBase64 }) => ({ type: "input_image", image_url: `data:${mimeType};base64,${dataBase64}` })),
  ];
}

export interface OpenAIResponsesOptions extends ProviderRetryOptions {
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

function readSseChunk(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal | undefined, idleMs: number) {
  signal?.throwIfAborted();
  return new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
    const onAbort = () => fail(signal?.reason);
    const timer = idleMs > 0 ? setTimeout(() => fail(new StreamIdleTimeoutError(idleMs)), idleMs) : undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    signal?.addEventListener("abort", onAbort, { once: true });
    reader.read().then((result) => { cleanup(); resolve(result); },
      (error) => fail(new StreamInterruptedError("Provider stream read failed.", { cause: error })));
  });
}

/**
 * Pure SSE frame parser for OpenAI Responses API streaming responses.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  idleTimeoutMs = 120_000,
): AsyncGenerator<{ event: string; data: string }, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await readSseChunk(reader, signal, idleTimeoutMs);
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
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * OpenAI Responses API adapter:
 * - Client-owned state (`store: false`).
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

  constructor(private readonly options: OpenAIResponsesOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    return streamWithRetry(() => this.streamAttempt(request), retryOptions(this.options, request));
  }

  private async *streamAttempt(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const callId = createToolCallIdMap();
    const inputItems =
      request.items && request.items.length > 0
        ? request.items.flatMap((item): Array<Record<string, unknown>> => {
            if (item.type === "message") {
              return [{ role: item.role, content: messageContent(item) }];
            }
            if (item.type === "function_call") {
              const reasoning = request.reasoningEffort === "off" || request.omitReasoningParameters
                ? [] : item.providerContext?.openAIReasoning ?? [];
              return [...reasoning, {
                type: "function_call",
                call_id: callId(item.callId),
                name: item.name,
                arguments: parseToolArguments(item.argumentsJson) ? item.argumentsJson : "{}",
              }];
            }
            return [{
              type: "function_call_output",
              call_id: callId(item.callId),
              output: item.output,
            }];
          })
        : request.messages.map((m) => ({
            role: m.role,
            content: messageContent(m),
          }));

    const cacheKey = request.promptCacheKey ?? request.sessionId;
    const payload: Record<string, unknown> = {
      model: this.model,
      instructions: request.instructions,
      input: inputItems,
      max_output_tokens: request.maxOutputTokens,
      store: false,
      parallel_tool_calls: request.parallelToolCalls ?? true,
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
      stream: true,
    };

    if (request.reasoningEffort && request.reasoningEffort !== "off" && !request.omitReasoningParameters) {
      payload.reasoning = { effort: request.reasoningEffort, ...(request.reasoningSummary !== false ? { summary: "auto" } : {}) };
      if (request.tools?.length) payload.include = ["reasoning.encrypted_content"];
    }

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
        ...(cacheKey ? { session_id: cacheKey } : {}),
      },
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    if (!response.ok) throw await readProviderHttpError(this.name, response);
    if (!response.body) throw new StreamInterruptedError("OpenAI Responses returned an empty stream.");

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

    let sawCompletion = false;
    const reasoningParts = new Map<string, boolean>();
    for await (const frame of parseSseStream(response.body, request.signal, this.options.streamIdleTimeoutMs)) {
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
      } else if (eventType === "response.reasoning_summary_text.delta" && typeof parsed.delta === "string") {
        if (request.reasoningSummary === false || !parsed.delta) continue;
        reasoningParts.set(`${parsed.item_id}:${parsed.summary_index}`, !parsed.delta.endsWith("\n"));
        yield { type: "reasoning_delta", text: parsed.delta };
      } else if (eventType === "response.reasoning_summary_part.done") {
        const part = `${parsed.item_id}:${parsed.summary_index}`;
        if (reasoningParts.get(part)) yield { type: "reasoning_delta", text: "\n" };
        reasoningParts.delete(part);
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
        sawCompletion = true;
        const resp = parsed.response as Record<string, unknown> | undefined;
        if (resp && typeof resp.id === "string") {
          responseId = resp.id;
        }
        if (Array.isArray(resp?.output)) {
          const extractCalls = finalizedToolCalls.length === 0;
          const reasoning: Record<string, unknown>[] = [];
          for (const outItem of resp.output as Array<Record<string, unknown>>) {
            if (outItem.type === "reasoning" && typeof outItem.encrypted_content === "string") reasoning.push(outItem);
            if (outItem.type !== "function_call" || typeof outItem.name !== "string") continue;
            const call: ModelToolCall | undefined = extractCalls ? {
              callId: typeof outItem.call_id === "string" ? outItem.call_id : `call_${crypto.randomUUID().slice(0, 8)}`,
              name: outItem.name,
              argumentsJson: typeof outItem.arguments === "string" ? outItem.arguments : "{}",
            } : finalizedToolCalls.find((call) => call.callId === outItem.call_id);
            if (call && reasoning.length) call.providerContext = { openAIReasoning: reasoning.splice(0) };
            if (call && extractCalls) {
              finalizedToolCalls.push(call);
              yield { type: "tool_call", call };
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
        throw providerStreamError(this.name, parsed.error ?? (parsed.response as Record<string, unknown> | undefined)?.error ?? parsed);
      }
      if (sawCompletion) break;
    }

    if (!sawCompletion) throw new StreamInterruptedError("OpenAI Responses stream ended prematurely before response.completed.");
    yield {
      type: "completed",
      text: fullText,
      toolCalls: finalizedToolCalls.length > 0 ? finalizedToolCalls : undefined,
      usage,
      responseId,
    };
  }
}
