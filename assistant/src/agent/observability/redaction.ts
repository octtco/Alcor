/**
 * Trace redaction & strict header allowlisting (Spec V1.1 §3.3 / §4.2).
 * Zero-leak guarantee: API keys, Bearer tokens, Bark device keys, private keys,
 * cookies, and live dynamic secrets NEVER persist into trace.sqlite, blobs, or exports.
 */

export const REDACTION_VERSION = 1;

export const WHITELISTED_PROVIDER_HEADERS = new Set([
  "x-request-id",
  "request-id",
  "anthropic-request-id",
  "retry-after",
  "openai-processing-ms",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
]);

const SENSITIVE_KEY_PATTERN = /(?:^|[_-])(api[-_]?key|authorization|bearer|token|secret|password|passwd|private[-_]?key|device[-_]?key|cookie|set[-_]?cookie|x[-_]?api[-_]?key|client[-_]?secret|access[-_]?key|refresh[-_]?token)(?:$|[_-])/i;

const SECRET_STRING_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  // PEM private key blocks
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replacement: "[REDACTED:PRIVATE_KEY]" },
  // Authorization Bearer / Basic values
  { re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: "$1 [REDACTED:TOKEN]" },
  // OpenAI / Anthropic / OpenRouter / DeepSeek / Relay sk- style keys
  { re: /\bsk-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g, replacement: "[REDACTED:API_KEY]" },
  // Google API keys
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "[REDACTED:API_KEY]" },
  // GitHub tokens
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED:GH_TOKEN]" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: "[REDACTED:GH_TOKEN]" },
  // AWS access key IDs
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[REDACTED:AWS_KEY]" },
  // Slack tokens
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED:SLACK_TOKEN]" },
  // Bark push URLs: https://api.day.app/<deviceKey>/...
  { re: /(https?:\/\/[^/\s"']*day\.app\/)([A-Za-z0-9_-]{8,})(\/|\?|$)/gi, replacement: "$1[REDACTED:BARK_KEY]$3" },
  // Explicit key=value or "key":"value" secret patterns inside serialized payloads / error bodies
  { re: /(["']?(?:api[-_]?key|x-api-key|authorization|bearer|device[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password)["']?\s*[:=]\s*["']?)([^"'\s,&;}\]]{6,})(["']?)/gi, replacement: "$1[REDACTED:SECRET]$3" },
  // URL query string secrets (?key=..., &token=..., &device_key=...)
  { re: /([?&](?:api_key|apikey|key|token|access_token|device_key|secret|password)=)([^&\s"']+)/gi, replacement: "$1[REDACTED:SECRET]" },
];

export interface RedactResult<T> {
  value: T;
  replacedCount: number;
}

export function extractWhitelistedHeaders(
  headers?: Headers | Record<string, string | undefined> | null,
  extraSecrets?: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const recordHeader = (rawKey: string, rawVal: string | undefined | null) => {
    const k = rawKey.trim().toLowerCase();
    if (!WHITELISTED_PROVIDER_HEADERS.has(k) || !rawVal) return;
    const clean = redactSecretString(rawVal.trim().slice(0, 200), extraSecrets).value;
    if (clean) out[k] = clean;
  };
  if (typeof (headers as Headers).forEach === "function") {
    (headers as Headers).forEach((v, k) => recordHeader(k, v));
  } else {
    for (const [k, v] of Object.entries(headers)) recordHeader(k, v);
  }
  return out;
}

export function extractProviderRequestId(headers?: Headers | Record<string, string | undefined> | null): string | null {
  if (!headers) return null;
  const wl = extractWhitelistedHeaders(headers);
  return wl["x-request-id"] ?? wl["request-id"] ?? wl["anthropic-request-id"] ?? null;
}

export function redactSecretString(input: string, extraSecrets?: readonly string[]): RedactResult<string> {
  if (!input) return { value: "", replacedCount: 0 };
  let out = input;
  let replacedCount = 0;

  if (extraSecrets?.length) {
    for (const rawSecret of extraSecrets) {
      const secret = rawSecret.trim();
      if (secret.length < 6) continue;
      if (out.includes(secret)) {
        const parts = out.split(secret);
        replacedCount += parts.length - 1;
        out = parts.join("[REDACTED:LIVE_SECRET]");
      }
    }
  }

  for (const { re, replacement } of SECRET_STRING_PATTERNS) {
    re.lastIndex = 0;
    const before = out;
    out = out.replace(re, (...args) => {
      replacedCount += 1;
      // Preserve capture groups when replacement uses $1/$2/$3
      return replacement
        .replace(/\$1/g, String(args[1] ?? ""))
        .replace(/\$2/g, String(args[2] ?? ""))
        .replace(/\$3/g, String(args[3] ?? ""));
    });
    if (out === before) continue;
  }

  return { value: out, replacedCount };
}

export function redactUnknown(
  input: unknown,
  options: { extraSecrets?: readonly string[]; maxDepth?: number; maxStringChars?: number } = {},
): RedactResult<unknown> {
  const maxDepth = options.maxDepth ?? 8;
  const maxStringChars = options.maxStringChars ?? 16_384;
  let replacedCount = 0;

  const walk = (val: unknown, depth: number, keyHint?: string): unknown => {
    if (val === null || val === undefined) return val;
    if (keyHint && SENSITIVE_KEY_PATTERN.test(keyHint)) {
      if (typeof val === "string" && val.length > 0) {
        replacedCount += 1;
        return "[REDACTED:KEY]";
      }
      if (typeof val === "object") {
        replacedCount += 1;
        return "[REDACTED:OBJECT]";
      }
    }
    if (typeof val === "string") {
      const clipped = val.length > maxStringChars ? `${val.slice(0, maxStringChars)}…[truncated:${val.length}]` : val;
      const r = redactSecretString(clipped, options.extraSecrets);
      replacedCount += r.replacedCount;
      return r.value;
    }
    if (typeof val === "number" || typeof val === "boolean") return val;
    if (depth >= maxDepth) return "[TRUNCATED:DEPTH]";
    if (Array.isArray(val)) {
      return val.slice(0, 200).map((item) => walk(item, depth + 1));
    }
    if (typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        out[k] = walk(v, depth + 1, k);
      }
      return out;
    }
    return String(val);
  };

  return { value: walk(input, 0), replacedCount };
}
