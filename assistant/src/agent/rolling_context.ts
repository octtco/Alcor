import type { ModelConversationItem, ModelInputMessage, ModelStreamRequest, StoredDataClass } from "../types.ts";
import type { KernelDatabase, SessionCompaction } from "../kernel/db.ts";
import { detectInlineSecretPattern, resolveEffectiveDataClass } from "../kernel/egress.ts";
import type { KernelGateway } from "../kernel/gateway.ts";
import type { TelemetryStore } from "../kernel/telemetry.ts";
import {
  buildCompactionPrompt, buildDeterministicFallbackSummary, COMPACTION_PREFIX, COMPACTION_SUFFIX,
  COMPACTION_SYSTEM_PROMPT, estimateTokens, prepareSafeCompaction,
} from "./compaction.ts";

export function checkpointItem(summary: string, dataClass: StoredDataClass): ModelConversationItem {
  return { type: "message", role: "user", content: COMPACTION_PREFIX + summary + COMPACTION_SUFFIX, dataClass };
}

export interface CompactionEvent {
  trigger: "threshold" | "overflow";
  tokensBefore: number;
  tokensAfter: number;
  compactedItems: number;
  cutoffMessageId: string;
  persisted: boolean;
  source: "model" | "fallback";
}

export async function compactConversation(input: {
  db: KernelDatabase;
  gateway: KernelGateway;
  telemetry?: TelemetryStore;
  request: ModelStreamRequest;
  items: ModelConversationItem[];
  itemMessageIds: ReadonlyMap<ModelConversationItem, string>;
  currentUserId: string;
  checkpoint: SessionCompaction | null;
  keepRecentTokens: number;
  trigger: CompactionEvent["trigger"];
  canPersist: (cutoffId: string) => boolean;
}): Promise<{ checkpoint: SessionCompaction; event: CompactionEvent } | null> {
  const { request, items, checkpoint, trigger, itemMessageIds } = input;
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const history = checkpoint ? items.slice(1) : items;
  const currentUserIndex = history.findIndex((item) => itemMessageIds.get(item) === input.currentUserId);
  let plan: ReturnType<typeof prepareSafeCompaction> = null;
  let inCurrentTurnOnly = false;

  if (currentUserIndex >= 1) {
    const allowCut = (index: number) => index <= currentUserIndex &&
      itemMessageIds.get(history[index - 1]!) !== itemMessageIds.get(history[index]!);
    const atUserTurn = (index: number) => {
      const item = history[index];
      return item?.type === "message" && item.role === "user" && allowCut(index);
    };
    plan = prepareSafeCompaction(history, input.keepRecentTokens, atUserTurn, trigger === "threshold") ??
      prepareSafeCompaction(history, 0, atUserTurn) ?? prepareSafeCompaction(history, 0, allowCut);
  } else if (history.length >= 4) {
    // Long multi-step Worker (or work_only) turn: safely compact completed tool-call batches
    // inside the current turn (in-memory only, preserving the original user goal + latest tool batches).
    const allowMidTurnCut = (index: number) => {
      const item = history[index];
      const prev = history[index - 1];
      return index >= 2 && item?.type === "function_call" && prev?.type === "function_call_output";
    };
    plan = prepareSafeCompaction(history, input.keepRecentTokens, allowMidTurnCut, trigger === "threshold") ??
      prepareSafeCompaction(history, 0, allowMidTurnCut, true);
    inCurrentTurnOnly = Boolean(plan);
  }
  if (!plan) return null;

  const { historyToCompact, keptItems } = plan;
  const cutoffMessageId = inCurrentTurnOnly
    ? input.currentUserId
    : itemMessageIds.get(historyToCompact.at(-1)!);
  if (!cutoffMessageId) return null;
  const prompt = buildCompactionPrompt(historyToCompact, checkpoint?.summaryText);
  // Keep inline credentials on the original gateway path so it can block and audit them.
  const classes = [...historyToCompact.map((item) => item.dataClass), ...(checkpoint ? [checkpoint.dataClass] : [])];
  const dataClass = resolveEffectiveDataClass(classes);
  if (dataClass === "secret" || detectInlineSecretPattern([prompt, ...historyToCompact
    .filter((item) => item.type === "function_call").map((item) => JSON.stringify(item.vendorExtra ?? {}))])) return null;

  const tokensBefore = estimateTokens(items);
  const fits = (summary: string) => Boolean(summary.trim()) && !detectInlineSecretPattern([summary]) &&
    estimateTokens([checkpointItem(summary, dataClass), ...keptItems]) < tokensBefore;
  let summary = "";
  let source: CompactionEvent["source"] = "model";
  try {
    for await (const chunk of input.gateway.streamModel({
      ...request, instructions: COMPACTION_SYSTEM_PROMPT, queryPreview: "", recalledMemoryIds: [],
      messages: [{ role: "user", content: prompt, dataClass }], items: undefined, tools: undefined,
      contextDataClasses: [dataClass], maxOutputTokens: 1500, pool: "background_research",
      estimatedReserveUsd: undefined, metadata: { ...request.metadata, contextCompaction: true },
    })) {
      if (chunk.type === "tool_call" || (chunk.type === "completed" && chunk.toolCalls?.length)) {
        throw new Error("The compaction model attempted a tool call.");
      }
      if (chunk.type === "delta") summary += chunk.text;
      if (chunk.type === "completed" && !summary) summary = chunk.text;
    }
  } catch {
    request.signal?.throwIfAborted();
    summary = "";
  }
  summary = summary.trim();
  if (!fits(summary)) {
    source = "fallback";
    summary = buildDeterministicFallbackSummary(historyToCompact, checkpoint?.summaryText);
    if (!fits(summary)) summary = "Earlier conversation compacted. Continue from the retained messages.";
    if (!fits(summary)) return null;
  }

  const nextItems = [checkpointItem(summary, dataClass), ...keptItems];
  const tokensAfter = estimateTokens(nextItems);
  const persisted = !inCurrentTurnOnly && input.canPersist(cutoffMessageId);
  const nextCheckpoint = { sessionId: request.sessionId, summaryText: summary, cutoffMessageId,
    dataClass, tokensBefore, tokensAfter, updatedAt: new Date().toISOString() };
  const event: CompactionEvent = {
    trigger, tokensBefore, tokensAfter, compactedItems: historyToCompact.length,
    cutoffMessageId, persisted, source,
  };
  input.db.raw.transaction(() => {
    if (persisted) input.db.upsertSessionCompaction(nextCheckpoint);
    input.db.appendAuditEvent({ eventType: "context.compacted", actor: "agent", sessionId: request.sessionId,
      dataClass, payload: { ...event, messageId: request.messageId, stepIndex: request.stepIndex } });
  })();
  items.splice(0, items.length, ...nextItems);
  if (input.telemetry && request.traceId) {
    try {
      input.telemetry.recordSpan({ traceId: request.traceId, taskKind: request.taskKind ?? "other",
        spanKind: "compaction", name: "context.compacted", sessionId: request.sessionId,
        messageId: request.messageId, roleSlot: request.roleSlot, status: "completed",
        startedAt, endedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - started),
        attributes: { ...event, stepIndex: request.stepIndex },
      });
    } catch { /* Telemetry does not block the turn. */ }
  }
  return { checkpoint: nextCheckpoint, event };
}

export function modelMessagesFromItems(items: readonly ModelConversationItem[]): ModelInputMessage[] {
  return items.flatMap((item) => {
    if (item.type !== "message") return [];
    const { role, content, dataClass, images } = item;
    return [{ role, content, dataClass, ...(images?.length ? { images } : {}) }];
  });
}
