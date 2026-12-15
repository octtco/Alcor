import { CredentialBroker, type ProviderSecretName } from "../../kernel/cred_broker.ts";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { BudgetLedger, KernelGateway, SlotConfig } from "../../kernel/gateway.ts";
import type { ChannelDataScope, ModelProvider, ModelRoleSlot, ReasoningEffort } from "../../types.ts";
import { AnthropicMessagesProvider } from "./anthropic.ts";
import { OpenAIChatCompletionsProvider } from "./chat_completions.ts";
import { MockModelProvider } from "./mock.ts";
import { OpenAIResponsesProvider } from "./openai.ts";

export interface ModelSlotSetting {
  protocol: "mock" | "openai_responses" | "chat_completions" | "anthropic";
  model: string; baseUrl?: string; secretName?: ProviderSecretName;
  vendor?: "openai" | "gemini" | "deepseek" | "openrouter" | "custom_relay";
  allowCrossProviderRestricted?: boolean; channelDataScope?: ChannelDataScope;
  reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean;
}
export interface ModelSettings {
  companion?: ModelSlotSetting | null; worker?: ModelSlotSetting | null; utility?: ModelSlotSetting | null;
  researchDailyBudgetUsd?: number; proactiveOutreachEnabled?: boolean; proactiveDailyCap?: number;
  webUtilityDistillationEnabled?: boolean;
  slotScopes?: Partial<Record<ModelRoleSlot, ChannelDataScope>>;
  slotReasoning?: Partial<Record<ModelRoleSlot, { reasoningEffort?: ReasoningEffort; reasoningSummary?: boolean }>>;
}

const SLOTS: ModelRoleSlot[] = ["companion", "worker", "utility"];
const SECRETS: ProviderSecretName[] = ["OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "CUSTOM_RELAY_API_KEY"];
const VALID_SCOPES = ["full_trust", "work_only", "public_only"];
const VALID_EFFORTS = ["off", "low", "medium", "high"];
export const defaultChannelScope = (slot: ModelRoleSlot): ChannelDataScope =>
  slot === "companion" ? "full_trust" : slot === "worker" ? "work_only" : "public_only";

export class ModelSettingsManager {
  constructor(
    private readonly db: KernelDatabase, private readonly gateway: KernelGateway,
    private readonly broker: CredentialBroker, private readonly budget: BudgetLedger
  ) {}

  private createProvider(s: ModelSlotSetting): ModelProvider {
    if (s.secretName !== undefined && !SECRETS.includes(s.secretName)) throw new Error("Unknown secret name.");
    if (s.protocol === "mock") return new MockModelProvider();
    if (!s.model?.trim() || s.model.length > 120) throw new Error("Model name required.");
    if (s.vendor && !["openai", "gemini", "deepseek", "openrouter", "custom_relay"].includes(s.vendor)) throw new Error("Unknown model vendor.");
    const secret = s.secretName ?? (s.protocol === "anthropic" ? "ANTHROPIC_API_KEY"
      : s.vendor === "gemini" ? "GEMINI_API_KEY"
      : ["deepseek", "openrouter", "custom_relay"].includes(s.vendor ?? "") ? "CUSTOM_RELAY_API_KEY" : "OPENAI_API_KEY");
    const apiKey = this.broker.getProviderApiKey(secret);
    if (!apiKey) throw new Error(`Missing credential: ${secret}`);
    if (s.baseUrl) {
      const parsed = new URL(s.baseUrl);
      if (!["https:", "http:"].includes(parsed.protocol) || (parsed.protocol === "http:" && !["localhost", "127.0.0.1"].includes(parsed.hostname))) {
        throw new Error("Unsafe model base URL.");
      }
    }
    if (s.protocol === "anthropic") return new AnthropicMessagesProvider({ apiKey, model: s.model, baseUrl: s.baseUrl });
    if (s.protocol === "openai_responses") return new OpenAIResponsesProvider({ apiKey, model: s.model, baseUrl: s.baseUrl });
    if (s.protocol === "chat_completions") return new OpenAIChatCompletionsProvider({ apiKey, model: s.model, baseUrl: s.baseUrl, vendor: s.vendor });
    throw new Error("Unknown model protocol.");
  }

  public getSettings() {
    const raw = this.db.getState("model_slots_v02");
    const saved = raw ? (JSON.parse(raw) as ModelSettings) : {};
    return {
      slots: Object.fromEntries(SLOTS.map((slot) => [slot, {
        ...saved[slot], ...this.gateway.getSlotInfo(slot), channelDataScope: this.gateway.getChannelDataScope(slot),
        secretPresent: saved[slot]?.secretName ? this.broker.getProviderSecretStatus(saved[slot]!.secretName!).present : undefined,
      }])),
      secrets: Object.fromEntries(SECRETS.map((key) => [key, this.broker.getProviderSecretStatus(key)])),
      researchDailyBudgetUsd: saved.researchDailyBudgetUsd ?? this.budget.getSummary().researchPool.dailyLimitUsd,
      proactiveOutreachEnabled: this.db.getState("proactive_outreach_enabled") === "true",
      webUtilityDistillationEnabled: this.db.getState("web_utility_distillation") === "true",
      proactiveDailyCap: Number(this.db.getState("proactive_daily_cap") ?? "2"),
    };
  }

  public updateSettings(patch: ModelSettings) {
    if (patch.companion === null) throw new Error("Companion slot cannot be removed.");
    const saved = JSON.parse(this.db.getState("model_slots_v02") || "{}") as ModelSettings;
    const next: ModelSettings = { ...saved };
    const providers = new Map<ModelRoleSlot, SlotConfig | null>();
    const scopes = { ...saved.slotScopes, ...patch.slotScopes };
    for (const sc of Object.values(scopes)) if (sc && !VALID_SCOPES.includes(sc)) throw new Error("Invalid channel data scope.");
    const reasoningMap = { ...saved.slotReasoning, ...patch.slotReasoning };
    for (const e of Object.values(reasoningMap)) {
      if (e?.reasoningEffort !== undefined && !VALID_EFFORTS.includes(e.reasoningEffort)) throw new Error("Invalid reasoning effort.");
      if (e?.reasoningSummary !== undefined && typeof e.reasoningSummary !== "boolean") throw new Error("Invalid reasoning summary flag.");
    }

    for (const slot of SLOTS) {
      if (patch[slot] === undefined) continue;
      const s = patch[slot];
      if (s?.channelDataScope && !VALID_SCOPES.includes(s.channelDataScope)) throw new Error("Invalid channel data scope.");
      if (s?.channelDataScope) scopes[slot] = s.channelDataScope;
      if (s?.reasoningEffort !== undefined && !VALID_EFFORTS.includes(s.reasoningEffort)) throw new Error("Invalid reasoning effort.");
      if (s?.reasoningSummary !== undefined && typeof s.reasoningSummary !== "boolean") throw new Error("Invalid reasoning summary flag.");
      if (s && (s.reasoningEffort !== undefined || s.reasoningSummary !== undefined)) {
        reasoningMap[slot] = { reasoningEffort: s.reasoningEffort, reasoningSummary: s.reasoningSummary };
      }
      const effort = s?.reasoningEffort ?? reasoningMap[slot]?.reasoningEffort;
      const summary = s?.reasoningSummary ?? reasoningMap[slot]?.reasoningSummary;
      const scope = scopes[slot] ?? defaultChannelScope(slot);
      next[slot] = s ? { protocol: s.protocol, model: s.model, baseUrl: s.baseUrl, vendor: s.vendor, secretName: s.secretName,
        reasoningEffort: effort, reasoningSummary: summary, allowCrossProviderRestricted: s.allowCrossProviderRestricted === true, channelDataScope: scope } : null;
      providers.set(slot, s ? { provider: this.createProvider(s), reasoningEffort: effort, reasoningSummary: summary,
        allowCrossProviderRestricted: s.allowCrossProviderRestricted === true, channelDataScope: scope } : null);
    }
    for (const slot of SLOTS) if (patch.slotReasoning?.[slot] && next[slot]) next[slot] = { ...next[slot]!, ...patch.slotReasoning[slot] };
    next.slotScopes = scopes;
    next.slotReasoning = reasoningMap;
    if (patch.proactiveDailyCap !== undefined && (!Number.isInteger(patch.proactiveDailyCap) || patch.proactiveDailyCap < 0 || patch.proactiveDailyCap > 20)) {
      throw new Error("Invalid outreach daily cap.");
    }
    if (patch.researchDailyBudgetUsd !== undefined) { this.budget.setResearchDailyLimit(patch.researchDailyBudgetUsd); next.researchDailyBudgetUsd = patch.researchDailyBudgetUsd; }
    if (patch.proactiveOutreachEnabled !== undefined) next.proactiveOutreachEnabled = patch.proactiveOutreachEnabled;
    if (patch.webUtilityDistillationEnabled !== undefined) next.webUtilityDistillationEnabled = patch.webUtilityDistillationEnabled;
    if (patch.proactiveDailyCap !== undefined) next.proactiveDailyCap = patch.proactiveDailyCap;

    this.db.setState("model_slots_v02", JSON.stringify(next));
    if (patch.proactiveOutreachEnabled !== undefined) this.db.setState("proactive_outreach_enabled", String(patch.proactiveOutreachEnabled));
    if (patch.webUtilityDistillationEnabled !== undefined) this.db.setState("web_utility_distillation", String(patch.webUtilityDistillationEnabled));
    if (patch.proactiveDailyCap !== undefined) this.db.setState("proactive_daily_cap", String(patch.proactiveDailyCap));
    this.db.appendAuditEvent({ eventType: "settings.models_updated", actor: "user", dataClass: "public", payload: { slots: [...providers.keys()], researchBudgetChanged: patch.researchDailyBudgetUsd !== undefined } });

    for (const [slot, cfg] of providers) this.gateway.setSlotConfig(slot, cfg);
    for (const slot of SLOTS) if (scopes[slot]) this.gateway.setSlotScope(slot, scopes[slot]!);
    for (const slot of SLOTS) if (reasoningMap[slot]) this.gateway.setSlotReasoning(slot, reasoningMap[slot]!.reasoningEffort, reasoningMap[slot]!.reasoningSummary);
    return this.getSettings();
  }

  public reload(): void {
    const saved = JSON.parse(this.db.getState("model_slots_v02") || "{}") as ModelSettings;
    if (saved.researchDailyBudgetUsd !== undefined) this.budget.setResearchDailyLimit(saved.researchDailyBudgetUsd);
    for (const slot of SLOTS) if (saved.slotScopes?.[slot] || saved[slot]?.channelDataScope) this.gateway.setSlotScope(slot, saved.slotScopes?.[slot] ?? saved[slot]!.channelDataScope!);
    for (const slot of SLOTS) if (saved.slotReasoning?.[slot]) this.gateway.setSlotReasoning(slot, saved.slotReasoning[slot]!.reasoningEffort, saved.slotReasoning[slot]!.reasoningSummary);
    for (const slot of SLOTS) {
      if (saved[slot] === undefined) continue;
      try {
        const s = saved[slot];
        this.gateway.setSlotConfig(slot, s ? {
          provider: this.createProvider(s), allowCrossProviderRestricted: s.allowCrossProviderRestricted === true,
          reasoningEffort: s.reasoningEffort ?? saved.slotReasoning?.[slot]?.reasoningEffort,
          reasoningSummary: s.reasoningSummary ?? saved.slotReasoning?.[slot]?.reasoningSummary,
          channelDataScope: saved.slotScopes?.[slot] ?? s.channelDataScope ?? defaultChannelScope(slot),
        } : null);
      } catch (err) {
        if (slot === "companion") {
          this.gateway.setSlotConfig(slot, { provider: new MockModelProvider(), reasoningEffort: saved.slotReasoning?.companion?.reasoningEffort,
            reasoningSummary: saved.slotReasoning?.companion?.reasoningSummary, channelDataScope: this.gateway.getChannelDataScope(slot) });
        } else this.gateway.setSlotConfig(slot, null);
        this.db.appendAuditEvent({ eventType: "settings.slot_unavailable", actor: "kernel", payload: { slot, error: err instanceof Error ? err.message : String(err) } });
      }
    }
  }

  public setSecret(name: ProviderSecretName, value: string) {
    if (!SECRETS.includes(name)) throw new Error("Unknown secret name.");
    this.broker.setManagedSecret(name, value);
    this.reload();
    return { name, ...this.broker.getSecretStatus(name) };
  }
  public deleteSecret(name: ProviderSecretName) {
    if (!SECRETS.includes(name)) throw new Error("Unknown secret name.");
    this.broker.deleteManagedSecret(name);
    this.reload();
    return { name, present: false };
  }
}
