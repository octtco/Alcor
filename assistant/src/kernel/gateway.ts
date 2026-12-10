import { createHash } from "node:crypto";
import type {
  BudgetLedgerRecord, BudgetPool, BudgetPoolSummary, BudgetSummary, ChannelDataScope, DataClass, EgressTarget,
  ModelInputMessage, ModelProvider, ModelRoleSlot, ModelStreamChunk, ModelStreamRequest, ModelUsage,
  ReasoningEffort, StoredDataClass, TurnOutcomeSignal,
} from "../types.ts";
import type { KernelDatabase } from "./db.ts";

// --- Data Egress Policy Matrix & Inline Secret Defense ---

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

const DATA_CLASS_RANK: Record<DataClass, number> = { public: 0, personal: 1, restricted: 2, secret: 3 };
const INLINE_SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

export function toStoredDataClass(dc: DataClass): StoredDataClass {
  return dc === "secret" ? "restricted" : dc;
}

export function resolveEffectiveDataClass(classes: readonly DataClass[]): DataClass {
  let highest: DataClass = "public";
  for (const dc of classes) {
    if (DATA_CLASS_RANK[dc] > DATA_CLASS_RANK[highest]) highest = dc;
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
  return params.dataClass !== "restricted" || params.slot === "companion"
    || params.companionVendor === params.targetVendor || params.allowCrossProviderRestricted === true;
}

export function evaluateEgressPolicy(
  classes: readonly DataClass[],
  target: EgressTarget,
  options: EgressCheckOptions = {}
): EgressDecision {
  const effectiveDataClass = resolveEffectiveDataClass(classes);
  if (target === "local") return { allowed: true, effectiveDataClass, target };
  if (effectiveDataClass === "secret") {
    return {
      allowed: false, effectiveDataClass, target,
      reason: `Blocked egress of 'secret' data to external target '${target}'. Secrets must stay inside Credential Broker.`,
    };
  }
  if (effectiveDataClass === "restricted") {
    if (target === "openai_model" && options.allowRestrictedModelEgress === true) {
      return { allowed: true, effectiveDataClass, target };
    }
    return {
      allowed: false, effectiveDataClass, target,
      reason: target === "openai_model"
        ? "Blocked egress of 'restricted' data to model without explicit authorization."
        : `Blocked egress of 'restricted' data to '${target}' by default privacy boundary.`,
    };
  }
  if (effectiveDataClass === "personal") {
    if (target === "search_mcp" && options.allowPersonalExternalSearch !== true) {
      return { allowed: false, effectiveDataClass, target, reason: "Blocked egress of 'personal' data to external search/MCP without explicit authorization." };
    }
    if (target === "telegram" && options.allowPersonalTelegram === false) {
      return { allowed: false, effectiveDataClass, target, reason: "Blocked egress of 'personal' data to Telegram by channel policy." };
    }
  }
  return { allowed: true, effectiveDataClass, target };
}

export function detectInlineSecretPattern(texts: readonly string[]): boolean {
  return texts.some((text) => INLINE_SECRET_PATTERNS.some((pattern) => pattern.test(text)));
}

// --- Atomic Budget Ledger (`BEGIN IMMEDIATE`) ---

export interface BudgetLimits {
  dailyLimitUsd: number;
  turnLimitUsd: number;
  researchDailyLimitUsd?: number;
}

export class BudgetExceededError extends Error {
  public readonly code = "BUDGET_EXCEEDED";
  constructor(message: string, public readonly summary: BudgetSummary) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export class BudgetLedger {
  constructor(private readonly db: KernelDatabase, private readonly limits: BudgetLimits) {}

  public setResearchDailyLimit(limit: number): void {
    if (!Number.isFinite(limit) || limit < 0 || limit > 1000) throw new Error("Invalid research budget.");
    this.limits.researchDailyLimitUsd = limit;
  }

  public getSummary(dayUtc = new Date().toISOString().slice(0, 10)): BudgetSummary {
    const dayStart = `${dayUtc}T00:00:00.000Z`;
    const nextDayStart = new Date(Date.parse(dayStart) + 86_400_000).toISOString();
    type Row = { pool: BudgetPool; settled_usd: number | null; reserved_usd: number | null;
      input_tokens: number | null; cached_tokens: number | null; output_tokens: number | null };
    const rows = this.db.raw.query<Row, [string, string]>(
      `SELECT pool,
         COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE 0 END), 0) AS settled_usd,
         COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE 0 END), 0) AS reserved_usd,
         COALESCE(SUM(CASE WHEN status = 'settled' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN status = 'settled' THEN cached_tokens ELSE 0 END), 0) AS cached_tokens,
         COALESCE(SUM(CASE WHEN status = 'settled' THEN output_tokens ELSE 0 END), 0) AS output_tokens
       FROM budget_ledger WHERE created_at >= ? AND created_at < ? GROUP BY pool`
    ).all(dayStart, nextDayStart);

    const fg = rows.find((r) => r.pool === "foreground");
    const res = rows.find((r) => r.pool === "background_research");
    const sum = (k: Exclude<keyof Row, "pool">) => Number(fg?.[k] ?? 0) + Number(res?.[k] ?? 0);
    const usd = (v: number) => Number(v.toFixed(6));
    const rate = (cached: number, input: number) => (input > 0 ? cached / input : 0);
    const rawCap = this.db.getState("research_daily_budget_usd");
    const parsedCap = rawCap === null ? NaN : Number(rawCap);
    const researchLimit = Number.isFinite(parsedCap) && parsedCap >= 0 ? parsedCap : (this.limits.researchDailyLimitUsd ?? 0.20);

    const settledUsd = usd(sum("settled_usd"));
    const reservedUsd = usd(sum("reserved_usd"));
    const researchPool: BudgetPoolSummary = {
      dailyLimitUsd: researchLimit,
      settledUsd: usd(res?.settled_usd ?? 0),
      reservedUsd: usd(res?.reserved_usd ?? 0),
      remainingUsd: usd(Math.max(0, researchLimit - (res?.settled_usd ?? 0) - (res?.reserved_usd ?? 0))),
      totalInputTokens: res?.input_tokens ?? 0,
      totalCachedTokens: res?.cached_tokens ?? 0,
      totalOutputTokens: res?.output_tokens ?? 0,
      promptCacheHitRate: rate(res?.cached_tokens ?? 0, res?.input_tokens ?? 0),
    };
    return {
      dayUtc, dailyLimitUsd: this.limits.dailyLimitUsd, turnLimitUsd: this.limits.turnLimitUsd,
      settledUsd, reservedUsd, remainingUsd: usd(Math.max(0, this.limits.dailyLimitUsd - settledUsd - reservedUsd)),
      totalInputTokens: sum("input_tokens"), totalCachedTokens: sum("cached_tokens"), totalOutputTokens: sum("output_tokens"),
      promptCacheHitRate: rate(sum("cached_tokens"), sum("input_tokens")), researchPool,
    };
  }

  /** Serializes concurrent turn reservations at SQLite level via `BEGIN IMMEDIATE`. */
  public reserve(params: {
    sessionId: string | null; provider: string; model: string; reserveUsd: number;
    pool?: BudgetPool; roleSlot?: ModelRoleSlot;
  }): BudgetLedgerRecord {
    const reserveUsd = Number(Math.max(0, params.reserveUsd).toFixed(6));
    return this.db.raw.transaction(() => {
      const summary = this.getSummary();
      if (reserveUsd > this.limits.turnLimitUsd) {
        throw new BudgetExceededError(`Single turn reservation ($${reserveUsd.toFixed(4)}) exceeds turn limit ($${this.limits.turnLimitUsd.toFixed(4)}).`, summary);
      }
      const projected = summary.settledUsd + summary.reservedUsd + reserveUsd;
      if (projected > this.limits.dailyLimitUsd + 1e-9) {
        throw new BudgetExceededError(`Daily budget exceeded: projected $${projected.toFixed(4)} > limit $${this.limits.dailyLimitUsd.toFixed(4)}.`, summary);
      }
      const pool = params.pool ?? "foreground";
      if (pool === "background_research" &&
          summary.researchPool.settledUsd + summary.researchPool.reservedUsd + reserveUsd > summary.researchPool.dailyLimitUsd + 1e-9) {
        throw new BudgetExceededError("Background research daily budget exceeded.", summary);
      }
      const record: BudgetLedgerRecord = {
        id: `bud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sessionId: params.sessionId, provider: params.provider, model: params.model,
        status: "reserved", pool, roleSlot: params.roleSlot ?? "companion",
        reservedUsd: reserveUsd, actualUsd: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0,
        createdAt: new Date().toISOString(), settledAt: null,
      };
      this.db.raw.query(
        `INSERT INTO budget_ledger (id, session_id, provider, model, status, pool, role_slot, reserved_usd, actual_usd, input_tokens, cached_tokens, output_tokens, created_at, settled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, NULL)`
      ).run(record.id, record.sessionId, record.provider, record.model, record.status, record.pool, record.roleSlot, record.reservedUsd, record.createdAt);
      return record;
    }).immediate();
  }

  public settle(reservationId: string, usage: ModelUsage): void {
    this.db.raw.query(
      "UPDATE budget_ledger SET status = 'settled', actual_usd = ?, input_tokens = ?, cached_tokens = ?, output_tokens = ?, settled_at = ? WHERE id = ? AND status = 'reserved'"
    ).run(
      Number(Math.max(0, usage.estimatedCostUsd).toFixed(6)),
      Math.max(0, Math.floor(usage.inputTokens)),
      Math.max(0, Math.floor(usage.cachedTokens)),
      Math.max(0, Math.floor(usage.outputTokens)),
      new Date().toISOString(), reservationId,
    );
  }

  public release(reservationId: string): void {
    this.db.raw.query(
      "UPDATE budget_ledger SET status = 'released', actual_usd = 0, settled_at = ? WHERE id = ? AND status = 'reserved'"
    ).run(new Date().toISOString(), reservationId);
  }
}

// --- Multi-Protocol Model Gateway ---

export class EgressBlockedError extends Error {
  public readonly code = "EGRESS_BLOCKED";
  constructor(message: string, public readonly effectiveDataClass: DataClass) {
    super(message);
    this.name = "EgressBlockedError";
  }
}

export interface SlotConfig {
  provider: ModelProvider;
  allowCrossProviderRestricted?: boolean;
  channelDataScope?: ChannelDataScope;
  reasoningEffort?: ReasoningEffort;
  reasoningSummary?: boolean;
}

export interface KernelGatewayOptions {
  db: KernelDatabase;
  budget: BudgetLedger;
  provider: ModelProvider;
  maxOutputTokensCap: number;
  defaultReserveUsd?: number;
}

/** Keep only the latest user request; never forward unrelated chat history across vendors. */
export function minimizeWorkerContext(messages: readonly ModelInputMessage[]): ModelInputMessage[] {
  return messages.filter((m) => m.role === "user").slice(-1).map((m) => ({ ...m }));
}

interface PrefixFingerprint {
  provider: string; model: string; instructionsHash: string; toolsHash: string;
  parallelToolCalls: boolean; reasoningEffort?: ReasoningEffort; promptCacheKey: string;
}

type CachePrefixDrift = "provider_changed" | "model_changed" | "instructions_changed" |
  "tools_changed" | "parallel_tool_calls_changed" | "reasoning_changed";

function prefixDrift(prev: PrefixFingerprint | undefined, curr: PrefixFingerprint): CachePrefixDrift | null {
  if (!prev) return null;
  if (prev.provider !== curr.provider) return "provider_changed";
  if (prev.model !== curr.model) return "model_changed";
  if (prev.instructionsHash !== curr.instructionsHash) return "instructions_changed";
  if (prev.toolsHash !== curr.toolsHash) return "tools_changed";
  if (prev.parallelToolCalls !== curr.parallelToolCalls) return "parallel_tool_calls_changed";
  if (prev.reasoningEffort !== curr.reasoningEffort) return "reasoning_changed";
  return null;
}

const hashPrefix = (input: string) => createHash("sha256").update(input).digest("hex");

/** Single controlled model boundary enforcing egress policy, budget reservation, Prompt Cache lanes, and turn traces. */
export class KernelGateway {
  private readonly slots = new Map<ModelRoleSlot, SlotConfig>();
  private readonly slotScopes = new Map<ModelRoleSlot, ChannelDataScope>();
  private readonly slotReasoning = new Map<ModelRoleSlot, { reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean }>();
  private readonly lockedProviders = new Map<string, SlotConfig>();
  private readonly prefixes = new Map<string, PrefixFingerprint>();
  private readonly maxOutputTokensCap: number;
  private readonly defaultReserveUsd: number;

  constructor(private readonly options: KernelGatewayOptions) {
    this.slots.set("companion", { provider: options.provider });
    this.maxOutputTokensCap = Math.max(64, options.maxOutputTokensCap);
    this.defaultReserveUsd = options.defaultReserveUsd ?? 0.05;
  }

  public setSlotConfig(slot: ModelRoleSlot, config: SlotConfig | null): void {
    if (slot === "companion" && !config) throw new Error("Companion provider cannot be removed.");
    const prev = this.slots.get(slot);
    if (prev && prev.provider !== config?.provider) {
      for (const [sessionId, locked] of this.lockedProviders) {
        if (locked.provider === prev.provider) this.lockedProviders.delete(sessionId);
      }
    }
    if (config?.channelDataScope) this.slotScopes.set(slot, config.channelDataScope);
    if (config && (config.reasoningEffort !== undefined || config.reasoningSummary !== undefined)) {
      this.slotReasoning.set(slot, { reasoningEffort: config.reasoningEffort, reasoningSummary: config.reasoningSummary });
    }
    if (config) this.slots.set(slot, config);
    else this.slots.delete(slot);
  }

  public setSlotScope(slot: ModelRoleSlot, scope: ChannelDataScope): void {
    this.slotScopes.set(slot, scope);
    const config = this.slots.get(slot);
    if (config) this.slots.set(slot, { ...config, channelDataScope: scope });
  }

  public setSlotReasoning(slot: ModelRoleSlot, reasoningEffort?: ReasoningEffort, reasoningSummary?: boolean): void {
    this.slotReasoning.set(slot, { reasoningEffort, reasoningSummary });
    const config = this.slots.get(slot);
    if (config) this.slots.set(slot, { ...config, reasoningEffort, reasoningSummary });
  }

  public getSlotReasoning(slot: ModelRoleSlot): { reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean } {
    const cfg = this.slots.get(slot), ov = this.slotReasoning.get(slot);
    const fb = this.slots.get("companion"), fbOv = this.slotReasoning.get("companion");
    return {
      reasoningEffort: cfg?.reasoningEffort ?? ov?.reasoningEffort ?? fb?.reasoningEffort ?? fbOv?.reasoningEffort,
      reasoningSummary: cfg?.reasoningSummary ?? ov?.reasoningSummary ?? fb?.reasoningSummary ?? fbOv?.reasoningSummary,
    };
  }

  public getChannelDataScope(slot: ModelRoleSlot): ChannelDataScope {
    return this.slots.get(slot)?.channelDataScope ?? this.slotScopes.get(slot)
      ?? (slot === "companion" ? "full_trust" : slot === "worker" ? "work_only" : "public_only");
  }

  public getSlotInfo(slot: ModelRoleSlot) {
    const configured = this.slots.get(slot);
    const selected = configured ?? this.slots.get("companion")!;
    const reasoning = this.getSlotReasoning(slot);
    return {
      name: selected.provider.name, model: selected.provider.model, isMock: selected.provider.isMock,
      inherited: !configured, allowCrossProviderRestricted: selected.allowCrossProviderRestricted === true,
      channelDataScope: this.getChannelDataScope(slot),
      reasoningEffort: reasoning.reasoningEffort, reasoningSummary: reasoning.reasoningSummary,
    };
  }

  public setProvider(provider: ModelProvider): void {
    const r = this.slotReasoning.get("companion");
    this.setSlotConfig("companion", {
      provider, channelDataScope: this.getChannelDataScope("companion"),
      reasoningEffort: r?.reasoningEffort, reasoningSummary: r?.reasoningSummary,
    });
  }

  public pinWorkerSession(sessionId: string): { name: string; model: string } {
    const selected = this.slots.get("worker") ?? this.slots.get("companion")!;
    this.options.db.lockSessionModel(sessionId, "worker", selected.provider.name, selected.provider.model);
    this.lockedProviders.set(sessionId, selected);
    return { name: selected.provider.name, model: selected.provider.model };
  }

  public rebindWorkerSessionIfChanged(sessionId: string): boolean {
    const session = this.options.db.getSession(sessionId);
    if (!session || session.kind !== "work" || !session.lockedProvider) return false;
    const selected = this.slots.get("worker") ?? this.slots.get("companion")!;
    if (selected.provider.name === session.lockedProvider && selected.provider.model === session.lockedModel) {
      this.lockedProviders.set(sessionId, selected);
      return false;
    }
    this.options.db.lockSessionModel(sessionId, "worker", selected.provider.name, selected.provider.model, { forceRebind: true });
    this.lockedProviders.set(sessionId, selected);
    this.options.db.appendAuditEvent({
      eventType: "worker.locked_provider_rebound", sessionId, actor: "kernel", dataClass: "public",
      payload: { previousProvider: session.lockedProvider, previousModel: session.lockedModel, provider: selected.provider.name, model: selected.provider.model },
    });
    return true;
  }

  public getProviderInfo(): { name: string; model: string; isMock: boolean } {
    const { name, model, isMock } = this.getSlotInfo("companion");
    return { name, model, isMock };
  }

  public getSessionProviderInfo(sessionId: string, slot: ModelRoleSlot) {
    const { provider, reasoningEffort } = this.selectProvider(sessionId, slot);
    return { name: provider.name, model: provider.model, isMock: provider.isMock,
      reasoningEffort: reasoningEffort ?? this.getSlotReasoning(slot).reasoningEffort };
  }

  public retainsModelHistory(sessionId: string, slot: ModelRoleSlot): boolean {
    return this.getChannelDataScope(slot) !== "work_only"
      && (slot === "companion" || this.selectProvider(sessionId, slot).provider.name === this.slots.get("companion")!.provider.name);
  }

  public getBudgetSummary(): BudgetSummary { return this.options.budget.getSummary(); }

  private selectProvider(sessionId: string, slot: ModelRoleSlot, locked = Boolean(this.options.db.getSession(sessionId)?.lockedProvider)): SlotConfig {
    return (locked ? this.lockedProviders.get(sessionId) : undefined) ?? this.slots.get(slot) ?? this.slots.get("companion")!;
  }

  private resolveCacheKey(request: ModelStreamRequest): { lane: string; cacheKey: string } {
    const lane = request.metadata?.contextCompaction === true ? "compaction"
      : typeof request.metadata?.cacheLane === "string" && request.metadata.cacheLane.trim() ? request.metadata.cacheLane.trim()
      : "turn";
    return { lane, cacheKey: lane === "turn" ? request.sessionId : `${request.sessionId}:${lane}` };
  }

  private recordPrefix(request: ModelStreamRequest, provider: ModelProvider, reasoningEffort?: ReasoningEffort): CachePrefixDrift | null {
    const { lane, cacheKey } = this.resolveCacheKey(request);
    const fp: PrefixFingerprint = {
      provider: provider.name, model: provider.model, instructionsHash: hashPrefix(request.instructions),
      toolsHash: hashPrefix(JSON.stringify(request.tools?.map(({ name, description, parameters }) => ({ name, description, parameters })) ?? [])),
      parallelToolCalls: request.parallelToolCalls ?? true, promptCacheKey: cacheKey, reasoningEffort,
    };
    const key = `${request.sessionId}:${lane}`;
    const drift = prefixDrift(this.prefixes.get(key), fp);
    this.prefixes.delete(key);
    this.prefixes.set(key, fp);
    if (this.prefixes.size > 1024) this.prefixes.delete(this.prefixes.keys().next().value!);
    return drift;
  }

  public async *streamModel(request: ModelStreamRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const startedAt = performance.now();
    const slot = request.roleSlot ?? "companion";
    const taskKind = request.taskKind ?? (slot === "worker" ? "work_session" : slot === "utility" ? "web_distill" : "main_chat");
    const sessionAtStart = this.options.db.getSession(request.sessionId);
    const selected = this.selectProvider(request.sessionId, slot, Boolean(sessionAtStart?.lockedProvider));
    const provider = selected.provider;
    const lockedMismatch = Boolean(sessionAtStart?.lockedProvider &&
      (provider.name !== sessionAtStart.lockedProvider || provider.model !== sessionAtStart.lockedModel));
    const slotReasoning = this.getSlotReasoning(slot);
    const reasoningEffort = request.reasoningEffort ?? selected.reasoningEffort ?? slotReasoning.reasoningEffort;
    const reasoningSummary = request.reasoningSummary ?? selected.reasoningSummary ?? slotReasoning.reasoningSummary ?? (reasoningEffort !== "off");
    const scope = this.getChannelDataScope(slot);

    const scopedMessages = scope === "public_only" ? request.messages.filter((m) => m.dataClass === "public")
      : scope === "work_only" ? minimizeWorkerContext(request.messages) : request.messages;
    const turnStart = request.currentTurnItemStart === undefined ? undefined : request.items?.[request.currentTurnItemStart];
    const lastScopedUser = turnStart?.type === "message" && turnStart.role === "user"
      ? request.currentTurnItemStart! : request.items?.findLastIndex((i) => i.type === "message" && i.role === "user") ?? -1;
    const scopedItems = scope === "public_only" ? request.items?.filter((i) => i.dataClass === "public")
      : scope === "work_only" ? (lastScopedUser >= 0 ? request.items?.slice(lastScopedUser) : undefined) : request.items;

    const inputClasses: DataClass[] = [
      ...scopedMessages.map((m) => m.dataClass), ...(scopedItems ?? []).map((i) => i.dataClass), ...(request.contextDataClasses ?? []),
    ];
    const texts = [request.instructions, ...scopedMessages.map((m) => m.content),
      ...(scopedItems ?? []).flatMap((i) => i.type === "message" ? [i.content]
        : i.type === "function_call" ? [i.argumentsJson, JSON.stringify(i.vendorExtra ?? {}), JSON.stringify(i.providerContext ?? {})] : [i.output])];
    if (detectInlineSecretPattern(texts)) inputClasses.push("secret");
    const dataClass = resolveEffectiveDataClass(inputClasses);
    const storedClass = toStoredDataClass(dataClass);
    const crossProvider = provider.name !== this.slots.get("companion")!.provider.name;
    const pool: BudgetPool = request.pool ?? "foreground";

    let reservationId: string | null = null;
    let usage: ModelUsage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    let outcome: TurnOutcomeSignal = "normal";
    let completed = false;
    let partialChars = 0;
    let ttftMs: number | null = null;
    let responseId: string | undefined;
    let cachePrefixDrift: CachePrefixDrift | null = null;
    let retryCount = 0;

    try {
      if (lockedMismatch) throw new Error("Worker model snapshot locked but unavailable; refusing silent provider switch.");
      if (scope === "public_only" && (request.contextDataClasses ?? []).some((c) => c !== "public")) {
        throw new EgressBlockedError("Public-only slot cannot receive private context.", dataClass);
      }
      const egress = evaluateEgressPolicy(inputClasses, "openai_model", {
        allowRestrictedModelEgress: request.allowRestrictedModelEgress || (scope === "full_trust" && request.metadata?.trustedConversation === true),
      });
      const crossBlocked = !evaluateCrossProviderEgress({
        dataClass, slot, companionVendor: this.slots.get("companion")!.provider.name,
        targetVendor: provider.name, allowCrossProviderRestricted: selected.allowCrossProviderRestricted,
      });
      if (!egress.allowed || crossBlocked) {
        const reason = crossBlocked
          ? `Restricted data cannot leave the companion provider for ${slot} without slot authorization.`
          : egress.reason ?? "Model egress blocked by Kernel policy.";
        this.options.db.appendAuditEvent({
          eventType: "gateway.egress_blocked", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
          payload: { target: egress.target, effectiveDataClass: dataClass, detectedInlineSecret: dataClass === "secret", reason },
        });
        throw new EgressBlockedError(reason, dataClass);
      }

      const session = this.options.db.getSession(request.sessionId);
      if (!session) throw new Error(`Session not found: ${request.sessionId}`);
      if (session.kind === "work" || session.channel.startsWith("eval")) {
        this.options.db.lockSessionModel(session.id, slot, provider.name, provider.model);
      }

      const maxOutputTokens = Math.min(Math.max(16, request.maxOutputTokens), this.maxOutputTokensCap);
      const reserveUsd = request.estimatedReserveUsd ?? (provider.isMock ? 0 : this.defaultReserveUsd);
      try {
        reservationId = this.options.budget.reserve({ sessionId: request.sessionId, provider: provider.name, model: provider.model, reserveUsd, pool, roleSlot: slot }).id;
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          this.options.db.appendAuditEvent({
            eventType: "gateway.budget_blocked", sessionId: request.sessionId, actor: "kernel", dataClass: "public",
            payload: { provider: provider.name, model: provider.model, reserveUsd, reason: err.message },
          });
        }
        throw err;
      }

      cachePrefixDrift = this.recordPrefix(request, provider, reasoningEffort);
      this.options.db.appendAuditEvent({
        eventType: "gateway.model_started", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
        payload: { reservationId, provider: provider.name, model: provider.model, isMock: provider.isMock,
          messageCount: scopedMessages.length, maxOutputTokens, reserveUsd, roleSlot: slot, pool, cachePrefixDrift, compaction: request.metadata?.compaction },
      });

      const messages = crossProvider && slot !== "companion" ? minimizeWorkerContext(scopedMessages) : scopedMessages;
      const curIdx = turnStart && scopedItems ? scopedItems.indexOf(turnStart) : -1;
      const lastUser = curIdx >= 0 ? curIdx : scopedItems?.findLastIndex((i) => i.type === "message" && i.role === "user") ?? -1;
      const selectedItems = crossProvider && slot !== "companion" ? (lastUser >= 0 ? scopedItems?.slice(lastUser) : undefined) : scopedItems;
      const selectedTurnIdx = turnStart && selectedItems ? selectedItems.indexOf(turnStart) : -1;
      const items = selectedItems?.map((i) => i.type === "message"
        ? { type: "message" as const, role: i.role, content: i.content, ...(i.images?.length ? { images: i.images } : {}) }
        : i.type === "function_call"
          ? { type: "function_call" as const, callId: i.callId, name: i.name, argumentsJson: i.argumentsJson,
              ...(i.vendorExtra ? { vendorExtra: i.vendorExtra } : {}), ...(i.providerContext ? { providerContext: i.providerContext } : {}) }
          : { type: "function_call_output" as const, callId: i.callId, output: i.output });

      const { cacheKey } = this.resolveCacheKey(request);
      for await (const chunk of provider.stream({
        instructions: request.instructions,
        messages: messages.map(({ role, content, images }) => ({ role, content, ...(images?.length ? { images } : {}) })),
        items, tools: request.tools, maxOutputTokens, signal: request.signal,
        currentTurnItemStart: selectedTurnIdx >= 0 ? selectedTurnIdx : undefined,
        reasoningEffort, reasoningSummary, omitReasoningParameters: request.omitReasoningParameters,
        sessionId: request.sessionId, promptCacheKey: cacheKey, parallelToolCalls: request.parallelToolCalls,
        onRetry: () => { retryCount += 1; },
      })) {
        if (chunk.type === "reasoning_delta" && !reasoningSummary) continue;
        if (chunk.type === "delta") {
          if (ttftMs === null && chunk.text.length > 0) ttftMs = Math.max(0, Math.round(performance.now() - startedAt));
          partialChars += chunk.text.length;
        }
        if (chunk.type === "completed") {
          if (ttftMs === null) ttftMs = Math.max(0, Math.round(performance.now() - startedAt));
          usage = chunk.usage;
          responseId = chunk.responseId;
          this.options.budget.settle(reservationId, usage);
          completed = true;
          this.options.db.appendAuditEvent({
            eventType: "gateway.model_completed", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
            payload: { reservationId, provider: provider.name, model: provider.model, responseId: responseId ?? null, usage, retryCount, cachePrefixDrift },
          });
        }
        yield chunk;
      }
    } catch (err) {
      outcome = request.signal?.aborted || (err instanceof Error && err.name === "AbortError") ? "aborted" : "error";
      this.options.db.appendAuditEvent({
        eventType: outcome === "aborted" ? "gateway.model_aborted" : "gateway.model_error",
        sessionId: request.sessionId, actor: "kernel", dataClass: "public",
        payload: { reservationId, provider: provider.name, model: provider.model, partialChars, retryCount, cachePrefixDrift,
          error: err instanceof Error ? err.name : "UnknownError" },
      });
      throw err;
    } finally {
      if (!completed && reservationId) {
        if (!provider.isMock && partialChars > 0) {
          const outputTokens = Math.max(1, Math.ceil(partialChars / 3));
          usage = { inputTokens: 0, cachedTokens: 0, outputTokens, estimatedCostUsd: Number(((outputTokens / 1_000_000) * 8).toFixed(6)) };
          this.options.budget.settle(reservationId, usage);
        } else this.options.budget.release(reservationId);
        if (outcome === "normal") outcome = "aborted";
      }
      const previewText = (request.queryPreview ?? request.messages.at(-1)?.content ?? "").slice(0, 160);
      const preview = dataClass === "restricted" || dataClass === "secret" || detectInlineSecretPattern([previewText]) ? null : previewText;
      const validSessionId = this.options.db.getSession(request.sessionId) ? request.sessionId : null;
      this.options.db.insertTurnTrace({
        sessionId: validSessionId, messageId: request.messageId ?? null, roleSlot: slot, provider: provider.name, model: provider.model,
        identityHashes: request.identityHashes ?? {}, recalledMemoryIds: request.recalledMemoryIds ?? [],
        queryPreview: preview, dataClass: storedClass, inputTokens: usage.inputTokens, cachedTokens: usage.cachedTokens,
        outputTokens: usage.outputTokens, costUsd: usage.estimatedCostUsd, latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
        outcomeSignal: outcome,
        metadata: { pool, crossProvider, reservationId, responseId: responseId ?? null, taskKind, traceId: request.traceId ?? null,
          stepIndex: request.stepIndex ?? null, ttftMs, cachePrefixDrift, retryCount, compaction: request.metadata?.compaction },
      });
    }
  }
}
