import type { ModelProviderRequest, ModelStreamChunk } from "../../types.ts";

export interface ProviderRetryOptions {
  maxRetries?: number;
  retryBaseDelayMs?: number;
  streamIdleTimeoutMs?: number;
}

export class ProviderHttpError extends Error {
  constructor(
    public readonly provider: string,
    public readonly status: number,
    public readonly code: string | null,
    public readonly body: string,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(provider + " HTTP " + status + (code && /^[a-z0-9_]{1,80}$/i.test(code) ? " (" + code + ")" : ""));
    this.name = "ProviderHttpError";
  }
}

export class StreamInterruptedError extends Error {
  constructor(message = "Provider stream ended prematurely before completion.", options?: ErrorOptions) {
    super(message, options);
    this.name = "StreamInterruptedError";
  }
}

export class StreamIdleTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super("Provider stream idle timeout after " + timeoutMs + "ms.");
    this.name = "StreamIdleTimeoutError";
  }
}

export const NON_RETRYABLE_CODES = new Set([
  "invalid_api_key", "authentication_error", "permission_error", "permission_denied",
  "insufficient_quota", "quota_exceeded", "usage_limit_reached", "billing_hard_limit_reached",
  "invalid_request_error", "context_length_exceeded", "model_not_found", "content_policy_violation",
  "subscription_sharing_usage_limit_exceeded", "billing_not_active", "invalid_prompt",
]);

export function parseProviderErrorCode(body: string): string | null {
  try {
    const parsed = JSON.parse(body);
    const code = [parsed?.error?.code, parsed?.code, parsed?.error?.type, parsed?.type]
      .find((value) => typeof value === "string" && value && value !== "error");
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

export function parseRetryAfterMs(headers: Headers): number | null {
  const value = headers.get("Retry-After")?.trim();
  if (!value) return null;
  const ms = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.min(60_000, Math.max(0, ms)) : null;
}

export async function readProviderHttpError(provider: string, response: Response): Promise<ProviderHttpError> {
  const body = await response.text().catch(() => "");
  return new ProviderHttpError(provider, response.status, parseProviderErrorCode(body), body.slice(0, 4096),
    parseRetryAfterMs(response.headers));
}

export function providerStreamError(provider: string, error: unknown): Error {
  const body = JSON.stringify({ error });
  const code = parseProviderErrorCode(body);
  const status = code === "overloaded_error" || code === "server_error" || code === "api_error" ? 503
    : code === "rate_limit_error" || code === "rate_limit_exceeded" ? 429 : 400;
  return new ProviderHttpError(provider, status, code, body.slice(0, 4096));
}

export function isContextOverflowError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { status, code, body, message } = err as { status?: number; code?: string; body?: string; message?: string };
  const detail = [body, message].filter((value) => typeof value === "string").join("\n");
  if (status === 429 || /rate[_ -]?limit|too many requests|\b(?:HTTP|status)\s*[:=]?\s*429\b|^429\b/i.test(detail)) return false;
  return status === 413 || code === "context_length_exceeded" ||
    /context[_ -]length[_ -]exceeded|maximum context length|context window.{0,40}(?:exceed|limit|too (?:long|large))|(?:input|prompt|request(?: entity)?|context).{0,35}too (?:long|large)|too many (?:input )?tokens|(?:exceed(?:ed|s)?|over).{0,45}(?:context (?:limit|window)|token limit)/i.test(detail);
}

export function isRetryableProviderError(err: unknown): boolean {
  if (!err || typeof err !== "object" || isContextOverflowError(err)) return false;
  const { name, code, status, message, cause } = err as {
    name?: string; code?: string; status?: number; message?: string; cause?: { code?: string };
  };
  if (name === "AbortError" || (code && NON_RETRYABLE_CODES.has(code.toLowerCase()))) return false;
  if (err instanceof StreamInterruptedError || err instanceof StreamIdleTimeoutError) return true;
  if (typeof status === "number") return [408, 409, 429].includes(status) || (status >= 500 && status <= 599);
  return err instanceof TypeError ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|socket (?:was )?closed/i.test([code, cause?.code, message].join(" "));
}

export function computeRetryDelayMs(attempt: number, retryAfterMs: number | null | undefined,
  baseDelayMs = 300, maxDelayMs = 15_000): number {
  if (retryAfterMs != null) return Math.min(60_000, Math.max(0, retryAfterMs));
  return Math.min(maxDelayMs, Math.max(0, baseDelayMs * 2 ** Math.max(0, attempt)));
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function* streamWithRetry<T>(
  runAttempt: (attempt: number) => AsyncIterable<T>,
  options: { maxRetries?: number; baseDelayMs?: number; signal?: AbortSignal;
    isOutputChunk?: (chunk: T) => boolean; onRetry?: () => void } = {},
): AsyncGenerator<T, void, unknown> {
  const { maxRetries = 3, baseDelayMs = 300, signal, isOutputChunk = () => true, onRetry } = options;
  const retryLimit = Number.isFinite(maxRetries) ? Math.max(0, Math.floor(maxRetries)) : 3;
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    let emitted = false;
    try {
      for await (const chunk of runAttempt(attempt)) {
        signal?.throwIfAborted();
        emitted ||= isOutputChunk(chunk);
        yield chunk;
      }
      return;
    } catch (error) {
      signal?.throwIfAborted();
      if (emitted || attempt >= retryLimit || !isRetryableProviderError(error)) throw error;
      const retryAfter = error instanceof ProviderHttpError ? error.retryAfterMs : null;
      await waitForRetry(computeRetryDelayMs(attempt, retryAfter, baseDelayMs), signal);
      signal?.throwIfAborted();
      onRetry?.();
    }
  }
}

export function retryOptions(options: ProviderRetryOptions, request: ModelProviderRequest) {
  return {
    maxRetries: options.maxRetries, baseDelayMs: options.retryBaseDelayMs,
    signal: request.signal, onRetry: request.onRetry,
    isOutputChunk: (chunk: ModelStreamChunk) =>
      chunk.type === "tool_call" || chunk.type === "completed" || chunk.text.length > 0,
  };
}
