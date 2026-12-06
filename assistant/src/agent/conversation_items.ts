import type { ModelProviderRequest } from "../types.ts";

export function reserveToolCallId(rawId: string, used: Set<string>): string {
  const base = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "call";
  let id = base;
  for (let n = 1; used.has(id); n += 1) {
    const suffix = `_${n}`;
    id = base.slice(0, 64 - suffix.length) + suffix;
  }
  used.add(id);
  return id;
}

export function createToolCallIdMap(): (rawId: string) => string {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  return (rawId) => {
    const existing = ids.get(rawId);
    if (existing !== undefined) return existing;
    const normalized = reserveToolCallId(rawId, used);
    ids.set(rawId, normalized);
    return normalized;
  };
}

export function parseToolArguments(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Invalid arguments have no object representation. */ }
}

export function currentTurnToolOutputs(items: ModelProviderRequest["items"], currentTurnItemStart?: number) {
  if (!items) return [];
  const lastUser = currentTurnItemStart ?? items.findLastIndex((item) => item.type === "message" && item.role === "user");
  return lastUser < 0 ? [] : items.slice(lastUser + 1).filter((item) => item.type === "function_call_output");
}

const TURN_CONTEXT_START = "[TURN CONTEXT — dynamic per-turn recall, not system policy]";
const TURN_CONTEXT_END = "[/TURN CONTEXT]";

export function withTurnContext(content: string, context: string): string {
  if (!context) return content;
  const escapedContext = context.replaceAll(TURN_CONTEXT_END, "[/TURN CONTEXT ESCAPED]");
  return [TURN_CONTEXT_START, escapedContext, TURN_CONTEXT_END, "", content].join("\n");
}

export function stripTurnContext(content: string): string {
  if (!content.startsWith(TURN_CONTEXT_START + "\n")) return content;
  const end = "\n" + TURN_CONTEXT_END + "\n\n";
  const index = content.indexOf(end, TURN_CONTEXT_START.length);
  return index < 0 ? content : content.slice(index + end.length);
}
