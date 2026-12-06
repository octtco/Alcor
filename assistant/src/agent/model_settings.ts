import type { KernelDatabase } from "../kernel/db.ts";
import type { KernelGateway, SlotConfig } from "../kernel/gateway.ts";
import type { BudgetLedger } from "../kernel/budget.ts";
import { CredentialBroker, type ManagedSecretName, type ProviderSecretName } from "../kernel/cred_broker.ts";
import { AnthropicMessagesProvider } from "./providers/anthropic.ts";
import { OpenAIChatCompletionsProvider } from "./providers/chat_completions.ts";
import { OpenAIResponsesProvider } from "./providers/openai.ts";
import { MockModelProvider } from "./providers/mock.ts";
import type { ChannelDataScope, ModelRoleSlot, ModelProvider, ReasoningEffort } from "../types.ts";

export interface ModelSlotSetting { protocol: "mock" | "openai_responses" | "chat_completions" | "anthropic";
  model: string; baseUrl?: string; secretName?: ProviderSecretName;
  vendor?: "openai" | "gemini" | "deepseek" | "openrouter" | "custom_relay";
  allowCrossProviderRestricted?: boolean; channelDataScope?: ChannelDataScope;
  reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean }
export interface ModelSettings { companion?: ModelSlotSetting | null; worker?: ModelSlotSetting | null;
  utility?: ModelSlotSetting | null; researchDailyBudgetUsd?: number; proactiveOutreachEnabled?: boolean;
  proactiveDailyCap?: number; webUtilityDistillationEnabled?: boolean;
  slotScopes?: Partial<Record<ModelRoleSlot, ChannelDataScope>>;
  slotReasoning?: Partial<Record<ModelRoleSlot, { reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean }>> }
const slots: ModelRoleSlot[] = ["companion", "worker", "utility"];
export const defaultChannelScope = (slot: ModelRoleSlot): ChannelDataScope =>
  slot === "companion" ? "full_trust" : slot === "worker" ? "work_only" : "public_only";
const secrets: ProviderSecretName[] = ["OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "CUSTOM_RELAY_API_KEY"];
export class ModelSettingsManager {
  constructor(private readonly db: KernelDatabase, private readonly gateway: KernelGateway,
    private readonly broker: CredentialBroker, private readonly budget: BudgetLedger) {}
  private createProvider(setting: ModelSlotSetting): ModelProvider {
    if (setting.protocol === "mock") return new MockModelProvider();
    if (!setting.model?.trim() || setting.model.length > 120) throw new Error("Model name required.");
    if (setting.vendor && !["openai", "gemini", "deepseek", "openrouter", "custom_relay"].includes(setting.vendor))
      throw new Error("Unknown model vendor.");
    const secret = setting.secretName ?? (setting.protocol === "anthropic" ? "ANTHROPIC_API_KEY" :
      setting.vendor === "gemini" ? "GEMINI_API_KEY" :
        ["deepseek", "openrouter", "custom_relay"].includes(setting.vendor ?? "") ? "CUSTOM_RELAY_API_KEY" : "OPENAI_API_KEY");
    if (!secrets.includes(secret)) throw new Error("Unknown secret name.");
    const apiKey = this.broker.getProviderApiKey(secret);
    if (!apiKey) throw new Error(`Missing credential: ${secret}`);
    if (setting.baseUrl) {
      const parsed = new URL(setting.baseUrl);
      if (!(["https:", "http:"].includes(parsed.protocol)) || (parsed.protocol === "http:" &&
        !["localhost", "127.0.0.1"].includes(parsed.hostname))) throw new Error("Unsafe model base URL.");
    }
    if (setting.protocol === "anthropic") return new AnthropicMessagesProvider({ apiKey, model: setting.model, baseUrl: setting.baseUrl });
    if (setting.protocol === "openai_responses") return new OpenAIResponsesProvider({ apiKey, model: setting.model, baseUrl: setting.baseUrl });
    if (setting.protocol === "chat_completions") return new OpenAIChatCompletionsProvider({ apiKey, model: setting.model,
      baseUrl: setting.baseUrl, vendor: setting.vendor });
    throw new Error("Unknown model protocol.");
  }
  getSettings() {
    const raw = this.db.getState("model_slots_v02");
    const saved = raw ? JSON.parse(raw) as ModelSettings : {};
    return { slots: Object.fromEntries(slots.map((slot) => [slot, { ...saved[slot], ...this.gateway.getSlotInfo(slot),
      channelDataScope: this.gateway.getChannelDataScope(slot),
      secretPresent: saved[slot]?.secretName ? this.broker.getProviderSecretStatus(saved[slot]!.secretName!).present : undefined }])),
      researchDailyBudgetUsd: saved.researchDailyBudgetUsd ?? this.budget.getSummary().researchPool.dailyLimitUsd,
      proactiveOutreachEnabled: this.db.getState("proactive_outreach_enabled") === "true",
      webUtilityDistillationEnabled: this.db.getState("web_utility_distillation") === "true",
      proactiveDailyCap: Number(this.db.getState("proactive_daily_cap") ?? "2") };
  }
  updateSettings(patch: ModelSettings) {
    if (patch.companion === null) throw new Error("Companion slot cannot be removed.");
    const saved = JSON.parse(this.db.getState("model_slots_v02") || "{}") as ModelSettings;
    const next: ModelSettings = { ...saved };
    const providers = new Map<ModelRoleSlot, SlotConfig | null>();
    const scopes = { ...saved.slotScopes, ...patch.slotScopes };
    for (const scope of Object.values(scopes))
      if (scope && !["full_trust", "work_only", "public_only"].includes(scope)) throw new Error("Invalid channel data scope.");
    const reasoningMap = { ...saved.slotReasoning, ...patch.slotReasoning };
    for (const entry of Object.values(reasoningMap)) {
      if (entry?.reasoningEffort !== undefined && !["off", "low", "medium", "high"].includes(entry.reasoningEffort))
        throw new Error("Invalid reasoning effort.");
      if (entry?.reasoningSummary !== undefined && typeof entry.reasoningSummary !== "boolean")
        throw new Error("Invalid reasoning summary flag.");
    }
    for (const slot of slots) if (patch[slot] !== undefined) {
      const setting = patch[slot];
      if (setting?.channelDataScope && !["full_trust", "work_only", "public_only"].includes(setting.channelDataScope))
        throw new Error("Invalid channel data scope.");
      if (setting?.channelDataScope) scopes[slot] = setting.channelDataScope;
      if (setting?.reasoningEffort !== undefined && !["off", "low", "medium", "high"].includes(setting.reasoningEffort))
        throw new Error("Invalid reasoning effort.");
      if (setting?.reasoningSummary !== undefined && typeof setting.reasoningSummary !== "boolean")
        throw new Error("Invalid reasoning summary flag.");
      if (setting && (setting.reasoningEffort !== undefined || setting.reasoningSummary !== undefined)) {
        reasoningMap[slot] = { reasoningEffort: setting.reasoningEffort, reasoningSummary: setting.reasoningSummary };
      }
      next[slot] = setting ? { protocol: setting.protocol, model: setting.model, baseUrl: setting.baseUrl,
        vendor: setting.vendor, secretName: setting.secretName,
        reasoningEffort: setting.reasoningEffort ?? reasoningMap[slot]?.reasoningEffort,
        reasoningSummary: setting.reasoningSummary ?? reasoningMap[slot]?.reasoningSummary,
        allowCrossProviderRestricted: setting.allowCrossProviderRestricted === true,
        channelDataScope: scopes[slot] ?? defaultChannelScope(slot) } : null;
      providers.set(slot, setting ? { provider: this.createProvider(setting),
        reasoningEffort: setting.reasoningEffort ?? reasoningMap[slot]?.reasoningEffort,
        reasoningSummary: setting.reasoningSummary ?? reasoningMap[slot]?.reasoningSummary,
        allowCrossProviderRestricted: setting.allowCrossProviderRestricted === true,
        channelDataScope: scopes[slot] ?? defaultChannelScope(slot) } : null);
    }
    for (const slot of slots) {
      if (patch.slotReasoning?.[slot] && next[slot]) {
        next[slot] = { ...next[slot]!, ...patch.slotReasoning[slot] };
      }
    }
    next.slotScopes = scopes;
    next.slotReasoning = reasoningMap;
    if (patch.proactiveDailyCap !== undefined && (!Number.isInteger(patch.proactiveDailyCap) || patch.proactiveDailyCap < 0 || patch.proactiveDailyCap > 20))
      throw new Error("Invalid outreach daily cap.");
    if (patch.researchDailyBudgetUsd !== undefined) this.budget.setResearchDailyLimit(patch.researchDailyBudgetUsd);
    if (patch.researchDailyBudgetUsd !== undefined) next.researchDailyBudgetUsd = patch.researchDailyBudgetUsd;
    if (patch.proactiveOutreachEnabled !== undefined) next.proactiveOutreachEnabled = patch.proactiveOutreachEnabled;
    if (patch.webUtilityDistillationEnabled !== undefined) next.webUtilityDistillationEnabled = patch.webUtilityDistillationEnabled;
    if (patch.proactiveDailyCap !== undefined) next.proactiveDailyCap = patch.proactiveDailyCap;
    this.db.raw.transaction(() => {
      this.db.setState("model_slots_v02", JSON.stringify(next));
      if (patch.proactiveOutreachEnabled !== undefined) this.db.setState("proactive_outreach_enabled", String(patch.proactiveOutreachEnabled));
      if (patch.proactiveOutreachEnabled !== undefined) {
        const autonomy = this.db.getState("autonomy_v021");
        if (autonomy) this.db.setState("autonomy_v021", JSON.stringify({ ...JSON.parse(autonomy),
          proactiveOutreachEnabled: patch.proactiveOutreachEnabled }));
      }
      if (patch.webUtilityDistillationEnabled !== undefined) this.db.setState("web_utility_distillation", String(patch.webUtilityDistillationEnabled));
      if (patch.proactiveDailyCap !== undefined) this.db.setState("proactive_daily_cap", String(patch.proactiveDailyCap));
      this.db.appendAuditEvent({ eventType: "settings.models_updated", actor: "user", dataClass: "public",
        payload: { slots: [...providers.keys()], researchBudgetChanged: patch.researchDailyBudgetUsd !== undefined } });
    })();
    for (const [slot, provider] of providers) this.gateway.setSlotConfig(slot, provider);
    for (const slot of slots) if (scopes[slot]) this.gateway.setSlotScope(slot, scopes[slot]);
    for (const slot of slots) if (reasoningMap[slot])
      this.gateway.setSlotReasoning(slot, reasoningMap[slot]!.reasoningEffort, reasoningMap[slot]!.reasoningSummary);
    return this.getSettings();
  }
  reload(): void {
    const saved = JSON.parse(this.db.getState("model_slots_v02") || "{}") as ModelSettings;
    if (saved.researchDailyBudgetUsd !== undefined) this.budget.setResearchDailyLimit(saved.researchDailyBudgetUsd);
    for (const slot of slots) if (saved.slotScopes?.[slot] || saved[slot]?.channelDataScope)
      this.gateway.setSlotScope(slot, saved.slotScopes?.[slot] ?? saved[slot]!.channelDataScope!);
    for (const slot of slots) if (saved.slotReasoning?.[slot])
      this.gateway.setSlotReasoning(slot, saved.slotReasoning[slot]!.reasoningEffort, saved.slotReasoning[slot]!.reasoningSummary);
    for (const slot of slots) if (saved[slot] !== undefined) {
      try { const setting = saved[slot]; this.gateway.setSlotConfig(slot, setting ? {
        provider: this.createProvider(setting), allowCrossProviderRestricted: setting.allowCrossProviderRestricted === true,
        reasoningEffort: setting.reasoningEffort ?? saved.slotReasoning?.[slot]?.reasoningEffort,
        reasoningSummary: setting.reasoningSummary ?? saved.slotReasoning?.[slot]?.reasoningSummary,
        channelDataScope: saved.slotScopes?.[slot] ?? setting.channelDataScope ?? defaultChannelScope(slot) } : null);
      } catch (err) {
        if (slot === "companion") this.gateway.setSlotConfig(slot, { provider: new MockModelProvider(),
          reasoningEffort: saved.slotReasoning?.companion?.reasoningEffort,
          reasoningSummary: saved.slotReasoning?.companion?.reasoningSummary,
          channelDataScope: this.gateway.getChannelDataScope(slot) });
        else this.gateway.setSlotConfig(slot, null);
        this.db.appendAuditEvent({ eventType: "settings.slot_unavailable", actor: "kernel",
        payload: { slot, error: err instanceof Error ? err.message : String(err) } }); }
    }
  }
  setSecret(name: ManagedSecretName, value: string) {
    this.broker.setManagedSecret(name, value); this.reload();
    return { name, ...this.broker.getSecretStatus(name) };
  }
  deleteSecret(name: ManagedSecretName) {
    this.broker.deleteManagedSecret(name); this.reload();
    return { name, present: false };
  }
}
