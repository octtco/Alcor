import type { ModelProvider, ModelProviderRequest, ModelStreamChunk, ModelToolCall, ModelUsage } from "../../types.ts";
import { createToolCallIdMap, parseToolArguments } from "../conversation_items.ts";
import { parseSseStream } from "./openai.ts";

import {
  providerStreamError, readProviderHttpError, retryOptions, StreamInterruptedError, streamWithRetry, type ProviderRetryOptions,
} from "./http_retry.ts";

export interface ChatCompletionsOptions extends ProviderRetryOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  vendor?: "openai" | "gemini" | "deepseek" | "openrouter" | "custom_relay";
  fetchImpl?: typeof fetch;
  pricing?: { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const TOOL_CALL_FIELDS = new Set(["index", "id", "type", "function"]);

function mergeVendorFields(previous: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const oldValue = Object.hasOwn(merged, key) ? merged[key] : undefined;
    merged[key] = value && typeof value === "object" && !Array.isArray(value)
      ? mergeVendorFields(object(oldValue), object(value)) : value;
  }
  return merged;
}

function messageContent({ content, images }: ModelProviderRequest["messages"][number]) {
  if (!images?.length) return content;
  return [
    ...(content ? [{ type: "text", text: content }] : []),
    ...images.map(({ mimeType, dataBase64 }) => ({ type: "image_url", image_url: { url: `data:${mimeType};base64,${dataBase64}` } })),
  ];
}

export class OpenAIChatCompletionsProvider implements ModelProvider {
  public readonly name: NonNullable<ChatCompletionsOptions["vendor"]>;
  public readonly model: string;
  public readonly isMock = false;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey: string;
  private readonly pricing: NonNullable<ChatCompletionsOptions["pricing"]>;

  constructor(private readonly options: ChatCompletionsOptions) {
    this.name = options.vendor ?? "openai";
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? (this.name === "gemini"
      ? "https://generativelanguage.googleapis.com/v1beta/openai"
      : this.name === "deepseek" ? "https://api.deepseek.com"
      : this.name === "openrouter" ? "https://openrouter.ai/api/v1"
      : "https://api.openai.com/v1")).replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pricing = options.pricing ?? { inputPerMillion: 3, cachedInputPerMillion: 0.75, outputPerMillion: 12 };
  }

  public stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const compatibility = { includeUsage: true };
    return streamWithRetry(() => this.streamAttempt(request, compatibility), retryOptions(this.options, request));
  }

  private async *streamAttempt(request: ModelProviderRequest, compatibility: { includeUsage: boolean }): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const messages: Array<Record<string, unknown>> = [{ role: "system", content: request.instructions }];
    const openRouter = this.name === "openrouter" || this.baseUrl.includes("openrouter.ai");
    const deepSeek = !openRouter && (this.name === "deepseek" || /deepseek-(?:reasoner|v3\.2|v4)/i.test(this.model));
    if (request.items?.length) {
      const callId = createToolCallIdMap();
      let batch: Array<Record<string, unknown>> | undefined;
      for (const item of request.items) {
        if (item.type === "function_call") {
          if (!batch) {
            batch = [];
            const reasoning = deepSeek && request.reasoningEffort !== "off" && !request.omitReasoningParameters
              ? item.providerContext?.deepseekReasoning : undefined;
            messages.push({ role: "assistant", content: "", tool_calls: batch,
              ...(reasoning ? { reasoning_content: reasoning } : {}) });
          }
          batch.push({ ...item.vendorExtra, id: callId(item.callId), type: "function", function: {
            name: item.name, arguments: parseToolArguments(item.argumentsJson) ? item.argumentsJson : "{}",
          } });
        } else {
          if (item.type === "message" && !item.content && !item.images?.length) continue;
          batch = undefined;
          if (item.type === "message") messages.push({ role: item.role, content: messageContent(item) });
          else messages.push({ role: "tool", tool_call_id: callId(item.callId), content: item.output });
        }
      }
    } else messages.push(...request.messages.map((item) => ({ role: item.role, content: messageContent(item) })));

    const cacheKey = request.promptCacheKey ?? request.sessionId;
    const payload: Record<string, unknown> = {
      model: this.model, messages, stream: true,
      [/^(?:o[134]|gpt-[56])(?:[._-]|$)/i.test(this.model) ? "max_completion_tokens" : "max_tokens"]: request.maxOutputTokens,
      ...(this.name === "openai" && cacheKey ? { prompt_cache_key: cacheKey } : {}),
    };
    const effort = request.reasoningEffort;
    if (effort && !request.omitReasoningParameters) {
      if (openRouter) {
        payload.reasoning = { effort: effort === "off" ? "none" : effort };
      } else if (deepSeek) {
        payload.thinking = { type: effort === "off" ? "disabled" : "enabled" };
        if (effort !== "off" && /deepseek-(?:v4|flash)/i.test(this.model)) payload.reasoning_effort = effort;
      } else if (effort !== "off" || !/^o[134](?:[._-]|$)/i.test(this.model)) {
        payload.reasoning_effort = effort === "off" ? "none" : effort;
      }
    }
    if (request.tools?.length) payload.tools = request.tools.map((tool) => ({
      type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    if (request.tools?.length && request.parallelToolCalls === false) payload.parallel_tool_calls = false;
    if (compatibility.includeUsage) payload.stream_options = { include_usage: true };
    const send = () => this.fetchImpl(this.baseUrl + "/chat/completions", {
      method: "POST", headers: {
        Authorization: "Bearer " + this.apiKey, "Content-Type": "application/json",
        ...(cacheKey && (this.name === "openrouter" || this.baseUrl.includes("openrouter.ai"))
          ? { "x-session-id": cacheKey } : {}),
      },
      body: JSON.stringify(payload), signal: request.signal,
    });
    let response = await send();
    if (!response.ok) {
      const error = await readProviderHttpError(this.name, response);
      if (response.status !== 400 || !compatibility.includeUsage || !/stream_options/i.test(error.body)) throw error;
      request.signal?.throwIfAborted();
      compatibility.includeUsage = false;
      delete payload.stream_options;
      request.onRetry?.();
      response = await send();
      if (!response.ok) throw await readProviderHttpError(this.name, response);
    }
    if (!response.body) throw new StreamInterruptedError("Chat Completions returned an empty stream.");

    const calls = new Map<number, ModelToolCall>();
    let text = "";
    let toolReasoning = "";
    let responseId: string | undefined;
    let usage: ModelUsage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    let sawDone = false, sawFinishReason = false;
    for await (const frame of parseSseStream(response.body, request.signal, this.options.streamIdleTimeoutMs)) {
      if (frame.data === "[DONE]") { sawDone = true; break; }
      let event: unknown;
      try {
        event = JSON.parse(frame.data);
      } catch {
        continue;
      }
      const chunk = object(event);
      if (chunk.error) throw providerStreamError(this.name, chunk.error);
      if (typeof chunk.id === "string") responseId = chunk.id;
      const rawUsage = object(chunk.usage);
      if (chunk.usage) {
        const inputTokens = Number(rawUsage.prompt_tokens ?? 0);
        const cachedTokens = Number(object(rawUsage.prompt_tokens_details).cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? 0);
        const outputTokens = Number(rawUsage.completion_tokens ?? 0);
        usage = {
          inputTokens, cachedTokens, outputTokens,
          estimatedCostUsd: Number((((inputTokens - cachedTokens) * this.pricing.inputPerMillion +
            cachedTokens * this.pricing.cachedInputPerMillion + outputTokens * this.pricing.outputPerMillion) / 1_000_000).toFixed(6)),
        };
      }
      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      for (const choice of choices) {
        if (object(choice).finish_reason != null) sawFinishReason = true;
        const delta = object(object(choice).delta);
        const reasoning = typeof delta.reasoning_content === "string" ? delta.reasoning_content : delta.reasoning;
        if (typeof reasoning === "string") {
          if (deepSeek) toolReasoning += reasoning;
          if (request.reasoningSummary !== false) yield { type: "reasoning_delta", text: reasoning };
        }
        if (typeof delta.content === "string") {
          text += delta.content;
          yield { type: "delta", text: delta.content };
        }
        const toolDeltas = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const raw of toolDeltas) {
          const tool = object(raw);
          const index = Number(tool.index);
          if (!Number.isInteger(index) || index < 0) continue;
          const previous: ModelToolCall = calls.get(index) ?? { callId: "", name: "", argumentsJson: "" };
          const fn = object(tool.function);
          const extra = Object.fromEntries(Object.entries(tool).filter(([key]) => !TOOL_CALL_FIELDS.has(key)));
          const vendorExtra = mergeVendorFields(previous.vendorExtra ?? {}, extra);
          calls.set(index, {
            callId: typeof tool.id === "string" ? tool.id : previous.callId,
            name: previous.name + (typeof fn.name === "string" ? fn.name : ""),
            vendorExtra: Object.keys(vendorExtra).length ? vendorExtra : undefined,
            argumentsJson: previous.argumentsJson + (typeof fn.arguments === "string" ? fn.arguments : ""),
          });
        }
      }
    }
    if (request.signal?.aborted) throw new DOMException("Stream aborted", "AbortError");
    if (!sawDone && !sawFinishReason) throw new StreamInterruptedError("Chat Completions stream ended prematurely before completion.");
    const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    if (toolReasoning && toolCalls[0]) toolCalls[0].providerContext = { deepseekReasoning: toolReasoning };
    for (const call of toolCalls) yield { type: "tool_call", call };
    yield { type: "completed", text, toolCalls: toolCalls.length ? toolCalls : undefined, usage, responseId };
  }
}
