import type { ModelProvider, ModelProviderRequest, ModelStreamChunk, ModelToolCall, ModelUsage, SupportedImageMime } from "../../types.ts";
import { createToolCallIdMap, parseToolArguments } from "../conversation_items.ts";
import { parseSseStream } from "./openai.ts";

import {
  providerStreamError, readProviderHttpError, retryOptions, StreamInterruptedError, streamWithRetry, type ProviderRetryOptions,
} from "./http_retry.ts";

export interface AnthropicMessagesOptions extends ProviderRetryOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  pricing?: { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const EPHEMERAL = { type: "ephemeral" } as const;
type ThinkingBlock = NonNullable<NonNullable<ModelToolCall["providerContext"]>["anthropicThinking"]>[number];

type Block = (
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: SupportedImageMime; data: string } }
  | ThinkingBlock
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string }
) & { cache_control?: typeof EPHEMERAL };

function sendable(block: Block): boolean {
  if (block.type === "text") return block.text.length > 0;
  if (block.type === "thinking") return Boolean(block.signature);
  return true;
}

export class AnthropicMessagesProvider implements ModelProvider {
  public readonly name = "anthropic";
  public readonly model: string;
  public readonly isMock = false;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pricing: NonNullable<AnthropicMessagesOptions["pricing"]>;

  constructor(private readonly options: AnthropicMessagesOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pricing = options.pricing ?? { inputPerMillion: 3, cachedInputPerMillion: 0.75, outputPerMillion: 15 };
  }

  public stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    return streamWithRetry(() => this.streamAttempt(request), retryOptions(this.options, request));
  }

  private async *streamAttempt(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const messages: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
    const callId = createToolCallIdMap();
    const append = (role: "user" | "assistant", block: Block) => {
      if (!sendable(block)) return;
      const previous = messages.at(-1);
      if (previous?.role === role) previous.content.push(block);
      else messages.push({ role, content: [block] });
    };
    const appendMessage = ({ role, content, images }: ModelProviderRequest["messages"][number]) => {
      append(role, { type: "text", text: content });
      for (const { mimeType, dataBase64 } of images ?? []) {
        append(role, { type: "image", source: { type: "base64", media_type: mimeType, data: dataBase64 } });
      }
    };
    if (request.items?.length) {
      for (const item of request.items) {
        if (item.type === "message") appendMessage(item);
        else if (item.type === "function_call") {
          if (request.reasoningEffort !== "off" && !request.omitReasoningParameters) {
            for (const block of item.providerContext?.anthropicThinking ?? []) append("assistant", block);
          }
          append("assistant", {
            type: "tool_use", id: callId(item.callId), name: item.name, input: parseToolArguments(item.argumentsJson) ?? {},
          });
        }
        else append("user", { type: "tool_result", tool_use_id: callId(item.callId), content: item.output });
      }
    } else for (const message of request.messages) appendMessage(message);
    const cacheableBlocks = messages.flatMap((message) => message.content)
      .filter((block) => block.type !== "thinking" && block.type !== "redacted_thinking");
    for (const block of cacheableBlocks.slice(-2)) block.cache_control = EPHEMERAL;
    const payload: Record<string, unknown> = {
      model: this.model, messages, max_tokens: request.maxOutputTokens, stream: true,
    };
    const effort = request.reasoningEffort;
    if (effort && !request.omitReasoningParameters) {
      const fixedBudget = /^claude-(?:3|opus-4-[015]|sonnet-4-[05]|haiku-4-5)/i.test(this.model);
      if (effort === "off") {
        if (!fixedBudget) payload.thinking = { type: "disabled" };
      } else if (fixedBudget) {
        const budget = { low: 2048, medium: 6144, high: 12288 }[effort];
        payload.max_tokens = Math.max(request.maxOutputTokens, budget + 1024);
        payload.thinking = { type: "enabled", budget_tokens: budget };
      } else {
        payload.thinking = { type: "adaptive", ...(request.reasoningSummary !== false ? { display: "summarized" } : {}) };
        payload.output_config = { effort };
      }
    }
    if (request.instructions) payload.system = [{ type: "text", text: request.instructions, cache_control: EPHEMERAL }];
    const tools = request.tools;
    if (tools?.length) {
      payload.tools = tools.map((tool, index) => ({
        name: tool.name, description: tool.description, input_schema: tool.parameters,
        ...(index === tools.length - 1 ? { cache_control: EPHEMERAL } : {}),
      }));
      if (request.parallelToolCalls === false) payload.tool_choice = { type: "auto", disable_parallel_tool_use: true };
    }
    const response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST", headers: { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: request.signal,
    });
    if (!response.ok) throw await readProviderHttpError(this.name, response);
    if (!response.body) throw new StreamInterruptedError("Anthropic Messages returned an empty stream.");

    const toolBlocks = new Map<number, ModelToolCall>();
    const initialToolInput = new Map<number, string>();
    const thinkingBlocks = new Map<number, ThinkingBlock>();
    const pendingThinking: ThinkingBlock[] = [];
    const calls: ModelToolCall[] = [];
    let text = "";
    let responseId: string | undefined;
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let sawMessageStop = false;
    for await (const frame of parseSseStream(response.body, request.signal, this.options.streamIdleTimeoutMs)) {
      let event: Record<string, unknown>;
      try {
        event = object(JSON.parse(frame.data) as unknown);
      } catch {
        continue;
      }
      const kind = typeof event.type === "string" ? event.type : frame.event;
      if (kind === "error") throw providerStreamError(this.name, event.error);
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
        if (block.type === "thinking" && Number.isInteger(index)) {
          thinkingBlocks.set(index, { type: "thinking", thinking: String(block.thinking ?? ""), signature: "" });
        } else if (block.type === "redacted_thinking" && typeof block.data === "string" && Number.isInteger(index)) {
          thinkingBlocks.set(index, { type: "redacted_thinking", data: block.data });
        }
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
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          const block = thinkingBlocks.get(Number(event.index));
          if (block?.type === "thinking") block.thinking += delta.thinking;
          if (request.reasoningSummary !== false) yield { type: "reasoning_delta", text: delta.thinking };
        } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
          const block = thinkingBlocks.get(Number(event.index));
          if (block?.type === "thinking") block.signature = delta.signature;
        } else if (delta.type === "input_json_delta") {
          const call = toolBlocks.get(Number(event.index));
          if (call && typeof delta.partial_json === "string") call.argumentsJson += delta.partial_json;
        }
      } else if (kind === "content_block_stop") {
        const index = Number(event.index);
        const thinking = thinkingBlocks.get(index);
        if (thinking) {
          if (sendable(thinking)) pendingThinking.push(thinking);
          thinkingBlocks.delete(index);
        }
        const call = toolBlocks.get(index);
        if (call) {
          call.argumentsJson ||= initialToolInput.get(index) ?? "{}";
          if (pendingThinking.length) call.providerContext = { anthropicThinking: pendingThinking.splice(0) };
          calls.push(call);
          yield { type: "tool_call", call };
          toolBlocks.delete(index);
          initialToolInput.delete(index);
        }
      } else if (kind === "message_delta") {
        const usage = object(event.usage);
        if (usage.output_tokens !== undefined) outputTokens = Number(usage.output_tokens);
      } else if (kind === "message_stop") {
        sawMessageStop = true;
        break;
      }
    }
    if (request.signal?.aborted) throw new DOMException("Stream aborted", "AbortError");
    if (!sawMessageStop) throw new StreamInterruptedError("Anthropic stream ended prematurely before message_stop.");
    const usage: ModelUsage = {
      inputTokens, cachedTokens, outputTokens,
      estimatedCostUsd: Number((((inputTokens - cachedTokens) * this.pricing.inputPerMillion +
        cachedTokens * this.pricing.cachedInputPerMillion + outputTokens * this.pricing.outputPerMillion) / 1_000_000).toFixed(6)),
    };
    yield { type: "completed", text, toolCalls: calls.length ? calls : undefined, usage, responseId };
  }
}
