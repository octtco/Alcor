import { createHash } from "node:crypto";
import type {
  BudgetPool, BudgetSummary, ChannelDataScope, DataClass, ModelInputMessage, ModelProvider, ModelRoleSlot,
  ModelStreamChunk, ModelStreamRequest, ModelUsage, ReasoningEffort, StoredDataClass, TurnOutcomeSignal,
} from "../types.ts";
import { BudgetExceededError, BudgetLedger } from "./budget.ts";
import type { KernelDatabase } from "./db.ts";
import { detectInlineSecretPattern, evaluateCrossProviderEgress, evaluateEgressPolicy, resolveEffectiveDataClass } from "./egress.ts";
import type { TelemetryStore } from "./telemetry.ts";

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
  telemetry?: TelemetryStore;
}

function toStoredDataClass(dc: DataClass): StoredDataClass {
  return dc === "secret" ? "restricted" : dc;
}

/** Keep only the latest task request; never forward unrelated conversation history across vendors. */
export function minimizeWorkerContext(messages: readonly ModelInputMessage[]): ModelInputMessage[] {
  const users = messages.filter((message) => message.role === "user");
  return users.slice(-1).map((message) => ({ ...message }));
}

interface PrefixFingerprint {
  provider: string;
  model: string;
  instructionsHash: string;
  toolsHash: string;
  parallelToolCalls: boolean;
  reasoningEffort?: ReasoningEffort;
  promptCacheKey: string;
}

type CachePrefixDrift = "provider_changed" | "model_changed" | "instructions_changed" |
  "tools_changed" | "parallel_tool_calls_changed" | "reasoning_changed";

function prefixDrift(previous: PrefixFingerprint | undefined, current: PrefixFingerprint): CachePrefixDrift | null {
  if (!previous) return null;
  if (previous.provider !== current.provider) return "provider_changed";
  if (previous.model !== current.model) return "model_changed";
  if (previous.instructionsHash !== current.instructionsHash) return "instructions_changed";
  if (previous.toolsHash !== current.toolsHash) return "tools_changed";
  if (previous.parallelToolCalls !== current.parallelToolCalls) return "parallel_tool_calls_changed";
  if (previous.reasoningEffort !== current.reasoningEffort) return "reasoning_changed";
  return null;
}

function hashPrefix(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** All model calls pass through this controlled egress, budget, and provenance boundary. */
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
    const previous = this.slots.get(slot);
    if (previous && previous.provider !== config?.provider)
      for (const [sessionId, locked] of this.lockedProviders)
        if (locked.provider === previous.provider) this.lockedProviders.delete(sessionId);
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
    const configured = this.slots.get(slot);
    const override = this.slotReasoning.get(slot);
    const fallback = this.slots.get("companion");
    const fallbackOverride = this.slotReasoning.get("companion");
    return {
      reasoningEffort: configured?.reasoningEffort ?? override?.reasoningEffort ?? fallback?.reasoningEffort ?? fallbackOverride?.reasoningEffort,
      reasoningSummary: configured?.reasoningSummary ?? override?.reasoningSummary ?? fallback?.reasoningSummary ?? fallbackOverride?.reasoningSummary,
    };
  }

  public getSlotInfo(slot: ModelRoleSlot): { name: string; model: string; isMock: boolean; inherited: boolean;
    allowCrossProviderRestricted: boolean; channelDataScope: ChannelDataScope;
    reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean } {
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

  public getChannelDataScope(slot: ModelRoleSlot): ChannelDataScope {
    return this.slots.get(slot)?.channelDataScope ?? this.slotScopes.get(slot) ??
      (slot === "companion" ? "full_trust" : slot === "worker" ? "work_only" : "public_only");
  }

  public setProvider(provider: ModelProvider): void {
    const reasoning = this.slotReasoning.get("companion");
    this.setSlotConfig("companion", {
      provider,
      channelDataScope: this.getChannelDataScope("companion"),
      reasoningEffort: reasoning?.reasoningEffort,
      reasoningSummary: reasoning?.reasoningSummary,
    });
  }

  public pinWorkerSession(sessionId: string): { name: string; model: string } {
    const selected = this.slots.get("worker") ?? this.slots.get("companion")!;
    this.options.db.lockSessionModel(sessionId, "worker", selected.provider.name, selected.provider.model);
    this.lockedProviders.set(sessionId, selected);
    return { name: selected.provider.name, model: selected.provider.model };
  }

  /**
   * Rebinds a paused/completed/restarted Worker session cleanly when the active Worker slot
   * changed between passes, logging an audit record instead of permanently bricking the session.
   */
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
      eventType: "worker.locked_provider_rebound",
      sessionId,
      actor: "kernel",
      dataClass: "public",
      payload: {
        previousProvider: session.lockedProvider,
        previousModel: session.lockedModel,
        provider: selected.provider.name,
        model: selected.provider.model,
      },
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
    return this.getChannelDataScope(slot) !== "work_only" &&
      (slot === "companion" || this.selectProvider(sessionId, slot).provider.name === this.slots.get("companion")!.provider.name);
  }

  private selectProvider(sessionId: string, slot: ModelRoleSlot,
    locked = Boolean(this.options.db.getSession(sessionId)?.lockedProvider)): SlotConfig {
    return (locked ? this.lockedProviders.get(sessionId) : undefined) ?? this.slots.get(slot) ?? this.slots.get("companion")!;
  }

  private resolveCacheKey(request: ModelStreamRequest): { lane: string; cacheKey: string } {
    const lane = request.metadata?.contextCompaction === true
      ? "compaction"
      : typeof request.metadata?.cacheLane === "string" && request.metadata.cacheLane.trim()
        ? request.metadata.cacheLane.trim()
        : request.taskKind === "moment_wake"
          ? "wake"
          : "turn";
    const cacheKey = lane === "turn" ? request.sessionId : `${request.sessionId}:${lane}`;
    return { lane, cacheKey };
  }

  private recordPrefix(request: ModelStreamRequest, provider: ModelProvider, reasoningEffort?: ReasoningEffort): CachePrefixDrift | null {
    const { lane, cacheKey } = this.resolveCacheKey(request);
    const fingerprint: PrefixFingerprint = {
      provider: provider.name, model: provider.model, instructionsHash: hashPrefix(request.instructions),
      toolsHash: hashPrefix(JSON.stringify(request.tools?.map(({ name, description, parameters }) =>
        ({ name, description, parameters })) ?? [])),
      parallelToolCalls: request.parallelToolCalls ?? true, promptCacheKey: cacheKey, reasoningEffort,
    };
    const key = `${request.sessionId}:${lane}`;
    const drift = prefixDrift(this.prefixes.get(key), fingerprint);
    this.prefixes.delete(key);
    this.prefixes.set(key, fingerprint);
    if (this.prefixes.size > 1024) this.prefixes.delete(this.prefixes.keys().next().value!);
    return drift;
  }

  public getBudgetSummary(): BudgetSummary {
    return this.options.budget.getSummary();
  }

  public async *streamModel(request: ModelStreamRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const startedAt = performance.now();
    const startedIso = new Date().toISOString();
    const slot = request.roleSlot ?? "companion";
    const taskKind = request.taskKind ?? (slot === "worker" ? "work_session" : slot === "utility" ? "web_distill" : "main_chat");
    const traceId = request.traceId ?? this.options.telemetry?.newTraceId("gw") ?? null;
    let ttftMs: number | null = null;
    const sessionAtStart = this.options.db.getSession(request.sessionId);
    const selected = this.selectProvider(request.sessionId, slot, Boolean(sessionAtStart?.lockedProvider));
    const provider = selected.provider;
    const lockedMismatch = Boolean(sessionAtStart?.lockedProvider &&
      (selected.provider.name !== sessionAtStart.lockedProvider || selected.provider.model !== sessionAtStart.lockedModel));
    const slotReasoning = this.getSlotReasoning(slot);
    const reasoningEffort = request.reasoningEffort ?? selected.reasoningEffort ?? slotReasoning.reasoningEffort;
    const reasoningSummary = request.reasoningSummary ?? selected.reasoningSummary ?? slotReasoning.reasoningSummary ?? (reasoningEffort !== "off");
    const scope = this.getChannelDataScope(slot);
    const scopedMessages = scope === "public_only" ? request.messages.filter((m) => m.dataClass === "public")
      : scope === "work_only" ? minimizeWorkerContext(request.messages) : request.messages;
    const currentTurnStart = request.currentTurnItemStart === undefined ? undefined : request.items?.[request.currentTurnItemStart];
    const lastScopedUser = currentTurnStart?.type === "message" && currentTurnStart.role === "user"
      ? request.currentTurnItemStart!
      : request.items?.findLastIndex((item) => item.type === "message" && item.role === "user") ?? -1;
    const scopedItems = scope === "public_only" ? request.items?.filter((item) => item.dataClass === "public")
      : scope === "work_only" ? lastScopedUser >= 0 ? request.items?.slice(lastScopedUser) : undefined
      : request.items;
    const inputClasses: DataClass[] = [
      ...scopedMessages.map((message) => message.dataClass),
      ...(scopedItems ?? []).map((item) => item.dataClass),
      ...(request.contextDataClasses ?? []),
    ];
    const texts = [request.instructions, ...scopedMessages.map((message) => message.content),
      ...(scopedItems ?? []).flatMap((item) => item.type === "message" ? [item.content]
        : item.type === "function_call"
          ? [item.argumentsJson, JSON.stringify(item.vendorExtra ?? {}), JSON.stringify(item.providerContext ?? {})]
          : [item.output])];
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
    let responseId: string | undefined;
    let cachePrefixDrift: CachePrefixDrift | null = null;
    let retryCount = 0;
    const compaction = request.metadata?.compaction;

    try {
      if (lockedMismatch) throw new Error("Worker model snapshot locked but unavailable; refusing silent provider switch.");
      if (scope === "public_only" && (request.contextDataClasses ?? []).some((c) => c !== "public"))
        throw new EgressBlockedError("Public-only slot cannot receive private context.", dataClass);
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
      const locked = session.kind === "work" || session.channel.startsWith("eval");
      if (locked) this.options.db.lockSessionModel(session.id, slot, provider.name, provider.model);

      const maxOutputTokens = Math.min(Math.max(16, request.maxOutputTokens), this.maxOutputTokensCap);
      const reserveUsd = request.estimatedReserveUsd ?? (provider.isMock ? 0 : this.defaultReserveUsd);
      try {
        const reservation = this.options.budget.reserve({
          sessionId: request.sessionId, provider: provider.name, model: provider.model,
          reserveUsd, pool, roleSlot: slot,
        });
        reservationId = reservation.id;
      } catch (err) {
        if (err instanceof BudgetExceededError) this.options.db.appendAuditEvent({
          eventType: "gateway.budget_blocked", sessionId: request.sessionId, actor: "kernel", dataClass: "public",
          payload: { provider: provider.name, model: provider.model, reserveUsd, reason: err.message },
        });
        throw err;
      }
      cachePrefixDrift = this.recordPrefix(request, provider, reasoningEffort);
      this.options.db.appendAuditEvent({
        eventType: "gateway.model_started", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
        payload: { reservationId, provider: provider.name, model: provider.model, isMock: provider.isMock,
          messageCount: scopedMessages.length, maxOutputTokens, reserveUsd, roleSlot: slot, pool, cachePrefixDrift, compaction },
      });

      const messages = crossProvider && slot !== "companion" ? minimizeWorkerContext(scopedMessages) : scopedMessages;
      const currentTurnIndex = currentTurnStart && scopedItems ? scopedItems.indexOf(currentTurnStart) : -1;
      const lastUserItem = currentTurnIndex >= 0 ? currentTurnIndex
        : scopedItems?.findLastIndex((item) => item.type === "message" && item.role === "user") ?? -1;
      const selectedItems = crossProvider && slot !== "companion"
        ? lastUserItem >= 0 ? scopedItems?.slice(lastUserItem) : undefined
        : scopedItems;
      const selectedTurnIndex = currentTurnStart && selectedItems ? selectedItems.indexOf(currentTurnStart) : -1;
      const items = selectedItems?.map((item) => {
        if (item.type === "message") return { type: "message" as const, role: item.role, content: item.content,
          ...(item.images?.length ? { images: item.images } : {}) };
        if (item.type === "function_call") return { type: "function_call" as const,
          callId: item.callId, name: item.name, argumentsJson: item.argumentsJson,
          ...(item.vendorExtra ? { vendorExtra: item.vendorExtra } : {}),
          ...(item.providerContext ? { providerContext: item.providerContext } : {}) };
        return { type: "function_call_output" as const, callId: item.callId, output: item.output };
      });
      const { cacheKey } = this.resolveCacheKey(request);
      for await (const chunk of provider.stream({
        instructions: request.instructions, messages: messages.map(({ role, content, images }) =>
          ({ role, content, ...(images?.length ? { images } : {}) })),
        items, tools: request.tools, maxOutputTokens, signal: request.signal,
        currentTurnItemStart: selectedTurnIndex >= 0 ? selectedTurnIndex : undefined,
        reasoningEffort, reasoningSummary, omitReasoningParameters: request.omitReasoningParameters,
        sessionId: request.sessionId, promptCacheKey: cacheKey, parallelToolCalls: request.parallelToolCalls,
        onRetry: () => { retryCount += 1; },
      })) {
        if (chunk.type === "reasoning_delta" && !reasoningSummary) continue;
        if (chunk.type === "delta") {
          if (ttftMs === null && chunk.text.length > 0) {
            ttftMs = Math.max(0, Math.round(performance.now() - startedAt));
          }
          partialChars += chunk.text.length;
        }
        if (chunk.type === "completed") {
          if (ttftMs === null) {
            ttftMs = Math.max(0, Math.round(performance.now() - startedAt));
          }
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
          usage = { inputTokens: 0, cachedTokens: 0, outputTokens,
            estimatedCostUsd: Number(((outputTokens / 1_000_000) * 8).toFixed(6)) };
          this.options.budget.settle(reservationId, usage);
        } else this.options.budget.release(reservationId);
        if (outcome === "normal") outcome = "aborted";
      }
      const previewText = (request.queryPreview ?? request.messages.at(-1)?.content ?? "").slice(0, 160);
      const preview = dataClass === "restricted" || dataClass === "secret" || detectInlineSecretPattern([previewText])
        ? null : previewText;
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      const validSessionId = this.options.db.getSession(request.sessionId) ? request.sessionId : null;
      this.options.db.insertTurnTrace({
        sessionId: validSessionId,
        messageId: request.messageId ?? null, roleSlot: slot, provider: provider.name, model: provider.model,
        identityHashes: request.identityHashes ?? {}, recalledMemoryIds: request.recalledMemoryIds ?? [],
        queryPreview: preview, dataClass: storedClass, inputTokens: usage.inputTokens,
        cachedTokens: usage.cachedTokens, outputTokens: usage.outputTokens, costUsd: usage.estimatedCostUsd,
        latencyMs: durationMs, outcomeSignal: outcome,
        metadata: {
          pool, crossProvider, reservationId, responseId: responseId ?? null,
          taskKind, traceId, stepIndex: request.stepIndex ?? null, ttftMs, cachePrefixDrift, retryCount,
          compaction,
        },
      });
      if (this.options.telemetry && traceId) {
        try {
          const spanStatus = outcome === "aborted" ? "aborted" : outcome === "error" ? "failed" : "completed";
          this.options.telemetry.recordSpan({
            traceId,
            taskKind,
            spanKind: "model_call",
            name: request.stepIndex ? `model.step_${request.stepIndex}` : `model.${slot}`,
            sessionId: validSessionId,
            messageId: request.messageId ?? null,
            roleSlot: slot,
            provider: provider.name,
            model: provider.model,
            status: spanStatus,
            inputTokens: usage.inputTokens,
            cachedTokens: usage.cachedTokens,
            outputTokens: usage.outputTokens,
            costUsd: usage.estimatedCostUsd,
            ttftMs,
            durationMs,
            startedAt: startedIso,
            endedAt: new Date().toISOString(),
            attributes: {
              pool,
              crossProvider,
              stepIndex: request.stepIndex ?? 1,
              toolCount: request.tools?.length ?? 0,
              cachePrefixDrift, retryCount,
              contextCompaction: request.metadata?.contextCompaction === true,
              cacheHitPct: usage.inputTokens > 0 ? Math.round((usage.cachedTokens / usage.inputTokens) * 100) : 0,
            },
          });
        } catch {
          // Telemetry must never break model completion
        }
      }
    }
  }
}
