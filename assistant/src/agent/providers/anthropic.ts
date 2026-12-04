import type { ModelProvider, ModelProviderRequest, ModelStreamChunk, ModelToolCall, ModelUsage } from "../../types.ts";
import { parseSseStream } from "./openai.ts";

export interface AnthropicMessagesOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  pricing?: { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> } | { type: "tool_result"; tool_use_id: string; content: string };

function parsedArgs(raw: string): Record<string, unknown> {
  try { return object(JSON.parse(raw) as unknown); } catch { return {}; }
}

export class AnthropicMessagesProvider implements ModelProvider {
  public readonly name = "anthropic";
  public readonly model: string;
  public readonly isMock = false;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pricing: NonNullable<AnthropicMessagesOptions["pricing"]>;

  constructor(options: AnthropicMessagesOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pricing = options.pricing ?? { inputPerMillion: 3, cachedInputPerMillion: 0.75, outputPerMillion: 15 };
  }

  public async *stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const messages: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
    const append = (role: "user" | "assistant", block: Block) => {
      const previous = messages.at(-1);
      if (previous?.role === role) previous.content.push(block);
      else messages.push({ role, content: [block] });
    };
    if (request.items?.length) {
      for (const item of request.items) {
        if (item.type === "message") append(item.role, { type: "text", text: item.content });
        else if (item.type === "function_call") append("assistant", {
          type: "tool_use", id: item.callId, name: item.name, input: parsedArgs(item.argumentsJson),
        });
        else append("user", { type: "tool_result", tool_use_id: item.callId, content: item.output });
      }
    } else for (const message of request.messages) append(message.role, { type: "text", text: message.content });
    const payload: Record<string, unknown> = {
      model: this.model, system: request.instructions, messages,
      max_tokens: request.maxOutputTokens, stream: true,
    };
    if (request.tools?.length) payload.tools = request.tools.map((tool) => ({
      name: tool.name, description: tool.description, input_schema: tool.parameters,
    }));
    const response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST", headers: { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: request.signal,
    });
    if (!response.ok) throw new Error(`Anthropic Messages HTTP ${response.status}.`);
    if (!response.body) throw new Error("Anthropic Messages returned an empty stream.");

    const toolBlocks = new Map<number, ModelToolCall>();
    const initialToolInput = new Map<number, string>();
    const calls: ModelToolCall[] = [];
    let text = "";
    let responseId: string | undefined;
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let sawMessageStop = false;
    for await (const frame of parseSseStream(response.body, request.signal)) {
      const event = object(JSON.parse(frame.data) as unknown);
      const kind = typeof event.type === "string" ? event.type : frame.event;
      if (kind === "error") throw new Error(`Anthropic Messages stream error: ${String(object(event.error).message ?? "unknown")}`);
      if (kind === "message_start") {
        const message = object(event.message);
        if (typeof message.id === "string") responseId = message.id;
        const usage = object(message.usage);
        cachedTokens = Number(usage.cache_read_input_tokens ?? 0);
        inputTokens = Number(usage.input_tokens ?? 0) + cachedTokens + Number(usage.cache_creation_input_tokens ?? 0);
        outputTokens = Number(usage.output_tokens ?? 0);
      } else if (kind === "content_block_start") {
        const block = object(event.content_block);
        const index = Number(event.index);
        if (block.type === "tool_use" && Number.isInteger(index)) {
          toolBlocks.set(index, { callId: String(block.id ?? ""), name: String(block.name ?? ""), argumentsJson: "" });
          initialToolInput.set(index, JSON.stringify(object(block.input)));
        }
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          text += block.text;
          yield { type: "delta", text: block.text };
        }
      } else if (kind === "content_block_delta") {
        const delta = object(event.delta);
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          text += delta.text;
          yield { type: "delta", text: delta.text };
        } else if (delta.type === "input_json_delta") {
          const call = toolBlocks.get(Number(event.index));
          if (call && typeof delta.partial_json === "string") call.argumentsJson += delta.partial_json;
        }
      } else if (kind === "content_block_stop") {
        const call = toolBlocks.get(Number(event.index));
        if (call) {
          call.argumentsJson ||= initialToolInput.get(Number(event.index)) ?? "{}";
          calls.push(call);
          yield { type: "tool_call", call };
          toolBlocks.delete(Number(event.index));
          initialToolInput.delete(Number(event.index));
        }
      } else if (kind === "message_delta") {
        const usage = object(event.usage);
        if (usage.output_tokens !== undefined) outputTokens = Number(usage.output_tokens);
      } else if (kind === "message_stop") {
        sawMessageStop = true;
      }
    }
    if (request.signal?.aborted) throw new DOMException("Stream aborted", "AbortError");
    if (!sawMessageStop) throw new Error("Anthropic stream ended prematurely before message_stop.");
    const usage: ModelUsage = {
      inputTokens, cachedTokens, outputTokens,
      estimatedCostUsd: Number((((inputTokens - cachedTokens) * this.pricing.inputPerMillion +
        cachedTokens * this.pricing.cachedInputPerMillion + outputTokens * this.pricing.outputPerMillion) / 1_000_000).toFixed(6)),
    };
    yield { type: "completed", text, toolCalls: calls.length ? calls : undefined, usage, responseId };
  }
}
