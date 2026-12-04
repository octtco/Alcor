import type {
  BudgetPool, BudgetSummary, ChannelDataScope, DataClass, ModelInputMessage, ModelProvider, ModelRoleSlot,
  ModelStreamChunk, ModelStreamRequest, ModelUsage, StoredDataClass, TurnOutcomeSignal,
} from "../types.ts";
import { BudgetExceededError, BudgetLedger } from "./budget.ts";
import type { KernelDatabase } from "./db.ts";
import { detectInlineSecretPattern, evaluateCrossProviderEgress, evaluateEgressPolicy, resolveEffectiveDataClass } from "./egress.ts";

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
}

export interface KernelGatewayOptions {
  db: KernelDatabase;
  budget: BudgetLedger;
  provider: ModelProvider;
  maxOutputTokensCap: number;
  defaultReserveUsd?: number;
}

function toStoredDataClass(dc: DataClass): StoredDataClass {
  return dc === "secret" ? "restricted" : dc;
}

/** Keep only the latest task request; never forward unrelated conversation history across vendors. */
export function minimizeWorkerContext(messages: readonly ModelInputMessage[]): ModelInputMessage[] {
  const users = messages.filter((message) => message.role === "user");
  return users.slice(-1).map((message) => ({ ...message }));
}

/** All model calls pass through this controlled egress, budget, and provenance boundary. */
export class KernelGateway {
  private readonly slots = new Map<ModelRoleSlot, SlotConfig>();
  private readonly slotScopes = new Map<ModelRoleSlot, ChannelDataScope>();
  private readonly lockedProviders = new Map<string, SlotConfig>();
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
    if (config) this.slots.set(slot, config);
    else this.slots.delete(slot);
  }

  public setSlotScope(slot: ModelRoleSlot, scope: ChannelDataScope): void {
    this.slotScopes.set(slot, scope);
    const config = this.slots.get(slot);
    if (config) this.slots.set(slot, { ...config, channelDataScope: scope });
  }

  public getSlotInfo(slot: ModelRoleSlot): { name: string; model: string; isMock: boolean; inherited: boolean;
    allowCrossProviderRestricted: boolean; channelDataScope: ChannelDataScope } {
    const configured = this.slots.get(slot);
    const selected = configured ?? this.slots.get("companion")!;
    return {
      name: selected.provider.name, model: selected.provider.model, isMock: selected.provider.isMock,
      inherited: !configured, allowCrossProviderRestricted: selected.allowCrossProviderRestricted === true,
      channelDataScope: this.getChannelDataScope(slot),
    };
  }

  public getChannelDataScope(slot: ModelRoleSlot): ChannelDataScope {
    return this.slots.get(slot)?.channelDataScope ?? this.slotScopes.get(slot) ??
      (slot === "companion" ? "full_trust" : slot === "worker" ? "work_only" : "public_only");
  }

  public setProvider(provider: ModelProvider): void {
    this.setSlotConfig("companion", { provider, channelDataScope: this.getChannelDataScope("companion") });
  }

  public pinWorkerSession(sessionId: string): { name: string; model: string } {
    const selected = this.slots.get("worker") ?? this.slots.get("companion")!;
    this.options.db.lockSessionModel(sessionId, "worker", selected.provider.name, selected.provider.model);
    this.lockedProviders.set(sessionId, selected);
    return { name: selected.provider.name, model: selected.provider.model };
  }

  public getProviderInfo(): { name: string; model: string; isMock: boolean } {
    const { name, model, isMock } = this.getSlotInfo("companion");
    return { name, model, isMock };
  }

  public getBudgetSummary(): BudgetSummary {
    return this.options.budget.getSummary();
  }

  public async *streamModel(request: ModelStreamRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    const startedAt = performance.now();
    const slot = request.roleSlot ?? "companion";
    const sessionAtStart = this.options.db.getSession(request.sessionId);
    const configured = this.slots.get(slot) ?? this.slots.get("companion")!;
    const selected = sessionAtStart?.lockedProvider
      ? this.lockedProviders.get(sessionAtStart.id) ?? configured : configured;
    const lockedMismatch = Boolean(sessionAtStart?.lockedProvider &&
      (selected.provider.name !== sessionAtStart.lockedProvider || selected.provider.model !== sessionAtStart.lockedModel));
    const provider = selected.provider;
    const scope = this.getChannelDataScope(slot);
    const scopedMessages = scope === "public_only" ? request.messages.filter((m) => m.dataClass === "public")
      : scope === "work_only" ? minimizeWorkerContext(request.messages) : request.messages;
    const scopedItems = scope === "public_only" ? request.items?.filter((item) => item.dataClass === "public")
      : scope === "work_only" ? request.items?.slice(request.items.findLastIndex((item) => item.type === "message" && item.role === "user"))
      : request.items;
    const inputClasses: DataClass[] = [
      ...scopedMessages.map((message) => message.dataClass),
      ...(scopedItems ?? []).map((item) => item.dataClass),
      ...(request.contextDataClasses ?? []),
    ];
    const texts = [request.instructions, ...scopedMessages.map((message) => message.content),
      ...(scopedItems ?? []).map((item) => item.type === "message" ? item.content
        : item.type === "function_call" ? item.argumentsJson : item.output)];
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
      this.options.db.appendAuditEvent({
        eventType: "gateway.model_started", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
        payload: { reservationId, provider: provider.name, model: provider.model, isMock: provider.isMock,
          messageCount: scopedMessages.length, maxOutputTokens, reserveUsd, roleSlot: slot, pool },
      });

      const messages = crossProvider && slot !== "companion" ? minimizeWorkerContext(scopedMessages) : scopedMessages;
      const lastUserItem = scopedItems?.findLastIndex((item) => item.type === "message" && item.role === "user") ?? -1;
      const selectedItems = crossProvider && slot !== "companion"
        ? lastUserItem >= 0 ? scopedItems?.slice(lastUserItem) : undefined
        : scopedItems;
      const items = selectedItems?.map((item) => {
        if (item.type === "message") return { type: "message" as const, role: item.role, content: item.content };
        if (item.type === "function_call") return { type: "function_call" as const,
          callId: item.callId, name: item.name, argumentsJson: item.argumentsJson };
        return { type: "function_call_output" as const, callId: item.callId, output: item.output };
      });
      for await (const chunk of provider.stream({
        instructions: request.instructions, messages: messages.map((message) => ({ role: message.role, content: message.content })),
        items, tools: request.tools, maxOutputTokens, signal: request.signal,
      })) {
        if (chunk.type === "delta") partialChars += chunk.text.length;
        if (chunk.type === "completed") {
          usage = chunk.usage;
          responseId = chunk.responseId;
          this.options.budget.settle(reservationId, usage);
          completed = true;
          this.options.db.appendAuditEvent({
            eventType: "gateway.model_completed", sessionId: request.sessionId, actor: "kernel", dataClass: storedClass,
            payload: { reservationId, provider: provider.name, model: provider.model, responseId: responseId ?? null, usage },
          });
        }
        yield chunk;
      }
    } catch (err) {
      outcome = request.signal?.aborted || (err instanceof Error && err.name === "AbortError") ? "aborted" : "error";
      this.options.db.appendAuditEvent({
        eventType: outcome === "aborted" ? "gateway.model_aborted" : "gateway.model_error",
        sessionId: request.sessionId, actor: "kernel", dataClass: "public",
        payload: { reservationId, provider: provider.name, model: provider.model, partialChars,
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
      this.options.db.insertTurnTrace({
        sessionId: this.options.db.getSession(request.sessionId) ? request.sessionId : null,
        messageId: request.messageId ?? null, roleSlot: slot, provider: provider.name, model: provider.model,
        identityHashes: request.identityHashes ?? {}, recalledMemoryIds: request.recalledMemoryIds ?? [],
        queryPreview: preview, dataClass: storedClass, inputTokens: usage.inputTokens,
        cachedTokens: usage.cachedTokens, outputTokens: usage.outputTokens, costUsd: usage.estimatedCostUsd,
        latencyMs: Math.max(0, Math.round(performance.now() - startedAt)), outcomeSignal: outcome,
        metadata: { pool, crossProvider, reservationId, responseId: responseId ?? null },
      });
    }
  }
}
