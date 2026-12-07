import type { DataClass, EgressTarget, ModelRoleSlot, StoredDataClass } from "../types.ts";

export function toStoredDataClass(dc: DataClass): StoredDataClass {
  return dc === "secret" ? "restricted" : dc;
}

export interface EgressDecision {
  allowed: boolean;
  effectiveDataClass: DataClass;
  target: EgressTarget;
  reason?: string;
}

export interface EgressCheckOptions {
  allowRestrictedModelEgress?: boolean;
  allowPersonalExternalSearch?: boolean;
  allowPersonalTelegram?: boolean;
}

const DATA_CLASS_RANK: Record<DataClass, number> = {
  public: 0,
  personal: 1,
  restricted: 2,
  secret: 3,
};

/**
 * Computes the highest (most restrictive) data class across all sources entering a context.
 * Implements Freeze Note #4: derived contexts always inherit the highest sensitivity of their inputs.
 */
export function resolveEffectiveDataClass(classes: readonly DataClass[]): DataClass {
  let highest: DataClass = "public";
  for (const dc of classes) {
    if (DATA_CLASS_RANK[dc] > DATA_CLASS_RANK[highest]) {
      highest = dc;
    }
  }
  return highest;
}

export function evaluateCrossProviderEgress(params: {
  dataClass: DataClass;
  slot: ModelRoleSlot;
  companionVendor: string;
  targetVendor: string;
  allowCrossProviderRestricted?: boolean;
}): boolean {
  return params.dataClass !== "restricted" || params.slot === "companion" ||
    params.companionVendor === params.targetVendor || params.allowCrossProviderRestricted === true;
}

/**
 * Pure Data Egress Policy Matrix (v5.4 Section 9.3):
 * - `secret`: allowed ONLY locally via controlled broker; NEVER allowed to external models, search/MCP, or Telegram.
 * - `restricted`: allowed locally; denied to external models unless explicit per-request authorization is set;
 *   ALWAYS denied by default to search/MCP and Telegram.
 * - `personal`: allowed locally and to authorized primary model; search/MCP & Telegram require explicit channel policy.
 * - `public`: allowed everywhere.
 */
export function evaluateEgressPolicy(
  classes: readonly DataClass[],
  target: EgressTarget,
  options: EgressCheckOptions = {}
): EgressDecision {
  const effectiveDataClass = resolveEffectiveDataClass(classes);

  if (target === "local") {
    return { allowed: true, effectiveDataClass, target };
  }

  if (effectiveDataClass === "secret") {
    return {
      allowed: false,
      effectiveDataClass,
      target,
      reason: `Blocked egress of 'secret' data to external target '${target}'. Secrets must stay inside Credential Broker.`,
    };
  }

  if (effectiveDataClass === "restricted") {
    if (target === "openai_model" && options.allowRestrictedModelEgress === true) {
      return { allowed: true, effectiveDataClass, target };
    }
    return {
      allowed: false,
      effectiveDataClass,
      target,
      reason:
        target === "openai_model"
          ? "Blocked egress of 'restricted' data to model without explicit authorization."
          : `Blocked egress of 'restricted' data to '${target}' by default privacy boundary.`,
    };
  }

  if (effectiveDataClass === "personal") {
    if (target === "openai_model") {
      return { allowed: true, effectiveDataClass, target };
    }
    if (target === "search_mcp" && options.allowPersonalExternalSearch !== true) {
      return {
        allowed: false,
        effectiveDataClass,
        target,
        reason: "Blocked egress of 'personal' data to external search/MCP without explicit authorization.",
      };
    }
    if (target === "telegram" && options.allowPersonalTelegram === false) {
      return {
        allowed: false,
        effectiveDataClass,
        target,
        reason: "Blocked egress of 'personal' data to Telegram by channel policy.",
      };
    }
  }

  return { allowed: true, effectiveDataClass, target };
}

/**
 * Lightweight defensive heuristic to catch accidental inline API keys/private keys
 * before sending payloads to external targets (defense-in-depth; never a substitute for source tagging).
 */
const INLINE_SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

export function detectInlineSecretPattern(texts: readonly string[]): boolean {
  for (const text of texts) {
    for (const pattern of INLINE_SECRET_PATTERNS) {
      if (pattern.test(text)) {
        return true;
      }
    }
  }
  return false;
}
