import type { ModelProvider, ModelProviderRequest, ModelStreamChunk, ModelToolCall, ModelUsage } from "../../types.ts";
import { parseSseStream } from "./openai.ts";

export interface ChatCompletionsOptions {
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

export class OpenAIChatCompletionsProvider implements ModelProvider {
  public readonly name: NonNullable<ChatCompletionsOptions["vendor"]>;
  public readonly model: string;
  public readonly isMock = false;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey: string;
  private readonly pricing: NonNullable<ChatCompletionsOptions["pricing"]>;

  constructor(options: ChatCompletionsOptions) {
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

  public async *stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const messages: Array<Record<string, unknown>> = [{ role: "system", content: request.instructions }];
    if (request.items?.length) {
      for (const item of request.items) {
        if (item.type === "message") messages.push({ role: item.role, content: item.content });
        else if (item.type === "function_call") messages.push({
          role: "assistant", content: null,
          tool_calls: [{ id: item.callId, type: "function", function: { name: item.name, arguments: item.argumentsJson } }],
        });
        else messages.push({ role: "tool", tool_call_id: item.callId, content: item.output });
      }
    } else messages.push(...request.messages.map((item) => ({ role: item.role, content: item.content })));

    const payload: Record<string, unknown> = {
      model: this.model, messages, stream: true, stream_options: { include_usage: true },
      max_tokens: request.maxOutputTokens,
    };
    if (request.tools?.length) payload.tools = request.tools.map((tool) => ({
      type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST", headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: request.signal,
    });
    if (!response.ok) throw new Error(`Chat Completions HTTP ${response.status}.`);
    if (!response.body) throw new Error("Chat Completions returned an empty stream.");

    const calls = new Map<number, ModelToolCall>();
    let text = "";
    let responseId: string | undefined;
    let usage: ModelUsage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    let sawDone = false, sawFinishReason = false;
    for await (const frame of parseSseStream(response.body, request.signal)) {
      if (frame.data === "[DONE]") { sawDone = true; break; }
      const event: unknown = JSON.parse(frame.data);
      const chunk = object(event);
      if (object(chunk.error).message) throw new Error(`Chat Completions stream error: ${String(object(chunk.error).message)}`);
      if (typeof chunk.id === "string") responseId = chunk.id;
      const rawUsage = object(chunk.usage);
      if (chunk.usage) {
        const inputTokens = Number(rawUsage.prompt_tokens ?? 0);
        const cachedTokens = Number(object(rawUsage.prompt_tokens_details).cached_tokens ?? 0);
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
        if (typeof delta.content === "string") {
          text += delta.content;
          yield { type: "delta", text: delta.content };
        }
        const toolDeltas = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const raw of toolDeltas) {
          const tool = object(raw);
          const index = Number(tool.index);
          if (!Number.isInteger(index) || index < 0) continue;
          const previous = calls.get(index) ?? { callId: "", name: "", argumentsJson: "" };
          const fn = object(tool.function);
          calls.set(index, {
            callId: typeof tool.id === "string" ? tool.id : previous.callId,
            name: previous.name + (typeof fn.name === "string" ? fn.name : ""),
            argumentsJson: previous.argumentsJson + (typeof fn.arguments === "string" ? fn.arguments : ""),
          });
        }
      }
    }
    if (request.signal?.aborted) throw new DOMException("Stream aborted", "AbortError");
    if (!sawDone && !sawFinishReason) throw new Error("Chat Completions stream ended prematurely before completion.");
    const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    for (const call of toolCalls) yield { type: "tool_call", call };
    yield { type: "completed", text, toolCalls: toolCalls.length ? toolCalls : undefined, usage, responseId };
  }
}
