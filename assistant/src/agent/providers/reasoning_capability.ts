import type { ReasoningCapability, ReasoningEffort } from "../../types.ts";

export const ALL_REASONING_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const EFFORT_SET = new Set<string>(ALL_REASONING_EFFORTS);

export interface ReasoningCapabilityInput {
  protocol?: string;
  vendor?: string;
  model?: string;
  isMock?: boolean;
}

export interface ReasoningCapabilitySettingInput extends ReasoningCapabilityInput {
  reasoningSupportedEfforts?: readonly ReasoningEffort[] | null;
}

export function isValidReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && EFFORT_SET.has(value);
}

/** Deduplicates and sorts supported efforts into canonical `ALL_REASONING_EFFORTS` order. */
export function normalizeSupportedEfforts(efforts: readonly unknown[]): ReasoningEffort[] {
  const seen = new Set<ReasoningEffort>();
  for (const item of efforts) {
    if (isValidReasoningEffort(item)) seen.add(item);
  }
  return ALL_REASONING_EFFORTS.filter((effort) => seen.has(effort));
}

function deriveMode(supported: readonly ReasoningEffort[]): ReasoningCapability["mode"] {
  if (supported.length === 0) return "none";
  if (supported.length === 2 && supported[0] === "off") return "toggle";
  return "levels";
}

function stripProviderPrefix(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/**
 * Infers dynamic reasoning capability (`mode`, `supported`, `defaultEffort`) from
 * `(protocol, vendor, model)`. Unknown / custom relay models fall back conservatively
 * to 4-level `["off", "low", "medium", "high"]` and remain overridable via custom config.
 */
export function inferReasoningCapability(input: ReasoningCapabilityInput): ReasoningCapability {
  const protocol = (input.protocol ?? "").trim().toLowerCase();
  const vendor = (input.vendor ?? "").trim().toLowerCase();
  const rawModel = (input.model ?? "").trim();
  const model = stripProviderPrefix(rawModel);

  if (protocol === "mock" || input.isMock === true) {
    return { mode: "none", supported: [], source: "inferred" };
  }

  // Non-reasoning classics (explicitly exclude claude-3-7 / claude-3.7)
  if (
    /^gpt-4o/i.test(model)
    || /^gpt-4\.1/i.test(model)
    || /^gpt-4(?:-|$)/i.test(model)
    || /^gpt-3\.5/i.test(model)
    || /^claude-3(?:[-.]5(?:[-.]|$)|[-.](?:haiku|opus|sonnet))/i.test(model)
  ) {
    return { mode: "none", supported: [], source: "inferred" };
  }

  // OpenAI o1 / o3 / o4 (always-on reasoning, NO `off`)
  if (/^o[134](?:[._-]|$)/i.test(model)) {
    return {
      mode: "levels",
      supported: ["low", "medium", "high"],
      defaultEffort: "medium",
      source: "inferred",
    };
  }

  // OpenAI gpt-5 / gpt-6 / codex
  if (/^gpt-[56](?:[._-]|$)/i.test(model) || /codex/i.test(model)) {
    if (/(?:^|[-_.])pro(?:$|[-_.])/i.test(model)) {
      return {
        mode: "levels",
        supported: ["low", "medium", "high", "xhigh"],
        defaultEffort: "medium",
        source: "inferred",
      };
    }
    if (/^gpt-6(?:[._-]|$)/i.test(model)) {
      return {
        mode: "levels",
        supported: ["off", "low", "medium", "high", "xhigh", "max"],
        defaultEffort: "medium",
        source: "inferred",
      };
    }
    return {
      mode: "levels",
      supported: ["off", "minimal", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
      source: "inferred",
    };
  }

  // Anthropic Claude models
  if (protocol === "anthropic" || /^claude-/i.test(model)) {
    if (/^claude-(?:3[-.]7|opus-4[-.][015]|sonnet-4[-.][05]|haiku-4[-.]5)/i.test(model)) {
      return {
        mode: "levels",
        supported: ["off", "low", "medium", "high"],
        defaultEffort: "off",
        source: "inferred",
      };
    }
    return {
      mode: "levels",
      supported: ["off", "low", "medium", "high", "xhigh", "max"],
      defaultEffort: "medium",
      source: "inferred",
    };
  }

  // Google Gemini models
  if (vendor === "gemini" || /^gemini-/i.test(model)) {
    if (/^gemini-2\.5-flash/i.test(model)) {
      return {
        mode: "levels",
        supported: ["off", "low", "medium", "high"],
        defaultEffort: "low",
        source: "inferred",
      };
    }
    if (/^gemini-2\.5-pro/i.test(model)) {
      return {
        mode: "levels",
        supported: ["low", "medium", "high"],
        defaultEffort: "medium",
        source: "inferred",
      };
    }
    if (/^gemini-4(?:[._-]|$)/i.test(model)) {
      return {
        mode: "levels",
        supported: ["minimal", "low", "medium", "high", "xhigh"],
        defaultEffort: "medium",
        source: "inferred",
      };
    }
    if (/^gemini-3(?:[._-]|$)/i.test(model)) {
      return {
        mode: "levels",
        supported: ["minimal", "low", "medium", "high"],
        defaultEffort: "medium",
        source: "inferred",
      };
    }
    return {
      mode: "levels",
      supported: ["off", "low", "medium", "high"],
      defaultEffort: "off",
      source: "inferred",
    };
  }

  // DeepSeek models
  if (vendor === "deepseek" || /deepseek/i.test(model)) {
    if (/deepseek-(?:v4|flash)/i.test(model)) {
      return {
        mode: "levels",
        supported: ["off", "low", "medium", "high"],
        defaultEffort: "off",
        source: "inferred",
      };
    }
    if (/deepseek-(?:r1|reasoner)/i.test(model)) {
      return { mode: "none", supported: [], source: "inferred" };
    }
    return {
      mode: "toggle",
      supported: ["off", "medium"],
      defaultEffort: "off",
      source: "inferred",
    };
  }

  // Unknown / custom relay conservative fallback
  return {
    mode: "levels",
    supported: ["off", "low", "medium", "high"],
    defaultEffort: "off",
    source: "inferred",
  };
}

/** Resolves effective capability: uses explicit custom `reasoningSupportedEfforts` when provided, else infers. */
export function resolveReasoningCapability(setting?: ReasoningCapabilitySettingInput | null): ReasoningCapability {
  if (setting && setting.reasoningSupportedEfforts !== undefined && setting.reasoningSupportedEfforts !== null) {
    const supported = normalizeSupportedEfforts(setting.reasoningSupportedEfforts);
    const mode = deriveMode(supported);
    const defaultEffort = supported.length === 0
      ? undefined
      : (supported.includes("medium") ? "medium" : supported.includes("off") ? "off" : supported[0]);
    return {
      mode,
      supported,
      ...(defaultEffort ? { defaultEffort } : {}),
      source: "custom",
    };
  }
  return inferReasoningCapability(setting ?? {});
}

/**
 * Clamps an effort into `capability.supported` by nearest canonical index distance (tie-break lower).
 * Returns `effort` unchanged when `capability.supported` is empty.
 */
export function clampReasoningEffort(effort: ReasoningEffort, capability: ReasoningCapability): ReasoningEffort {
  const supported = capability.supported;
  if (supported.length === 0) return effort;
  if (supported.includes(effort)) return effort;

  const canonical = normalizeSupportedEfforts(supported);
  if (canonical.length === 0) return effort;

  const targetIdx = ALL_REASONING_EFFORTS.indexOf(effort);
  let best = canonical[0]!;
  let bestDist = Math.abs(ALL_REASONING_EFFORTS.indexOf(best) - targetIdx);

  for (let i = 1; i < canonical.length; i += 1) {
    const candidate = canonical[i]!;
    const dist = Math.abs(ALL_REASONING_EFFORTS.indexOf(candidate) - targetIdx);
    // Strict `<` breaks ties in favor of the lower canonical effort.
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

/** Progressive fallback step-down on HTTP 400 reasoning rejection. */
export function stepDownReasoningEffort(current: ReasoningEffort): ReasoningEffort | "omit" {
  switch (current) {
    case "max":
      return "xhigh";
    case "xhigh":
      return "high";
    case "minimal":
      return "low";
    case "off":
    case "low":
    case "medium":
    case "high":
    default:
      return "omit";
  }
}
