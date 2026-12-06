import type { KernelDatabase } from "../kernel/db.ts";
import type { WorkerHarnessMode } from "../types.ts";
import { validateKnowledgeDirs } from "./tools/knowledge_tools.ts";

export type AutonomyPreset = "guarded" | "balanced" | "research";
export interface AutonomySettings {
  preset: AutonomyPreset;
  autoApproveCoreIdentity: boolean;
  autoTrialCodeEvolution: boolean;
  warmCachePiggybackEnabled: boolean;
  proactiveOutreachEnabled: boolean;
  piggybackDebounceSeconds: number;
  quietDayWakeHours: number;
  workerHarnessMode: WorkerHarnessMode;
  sandboxMeterEnabled: boolean;
  companionToolSlimming: boolean;
  liveWorkMapEnabled: boolean;
  readOnlyKnowledgeDirs: string[];
  allowReadBoundSpaces: boolean;
}
const harnessDefaults = { workerHarnessMode: "balanced_sandbox", sandboxMeterEnabled: true,
  companionToolSlimming: true, liveWorkMapEnabled: true } as const;
const knowledgeDefaults = { allowReadBoundSpaces: true };
const defaults: Record<AutonomyPreset, Omit<AutonomySettings, "readOnlyKnowledgeDirs" | "allowReadBoundSpaces">> = {
  guarded: { ...harnessDefaults, preset: "guarded", autoApproveCoreIdentity: false, autoTrialCodeEvolution: false,
    warmCachePiggybackEnabled: false, proactiveOutreachEnabled: false, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
  balanced: { ...harnessDefaults, preset: "balanced", autoApproveCoreIdentity: false, autoTrialCodeEvolution: false,
    warmCachePiggybackEnabled: true, proactiveOutreachEnabled: false, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
  research: { ...harnessDefaults, preset: "research", autoApproveCoreIdentity: true, autoTrialCodeEvolution: true,
    warmCachePiggybackEnabled: true, proactiveOutreachEnabled: true, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
};
export class AutonomyManager {
  constructor(private readonly db: KernelDatabase) {
    if (!db.getState("autonomy_v021")) {
      db.setState("autonomy_v021", JSON.stringify({ ...defaults.research, ...knowledgeDefaults, readOnlyKnowledgeDirs: [] }));
      db.setState("proactive_outreach_enabled", "true");
    }
  }
  getSettings(): AutonomySettings {
    const saved = this.db.getState("autonomy_v021");
    return { ...defaults.research, ...knowledgeDefaults, readOnlyKnowledgeDirs: [], ...(saved ? JSON.parse(saved) as Partial<AutonomySettings> : {}) };
  }
  updateSettings(patch: Partial<AutonomySettings>): AutonomySettings {
    if (patch.preset !== undefined && !Object.hasOwn(defaults, patch.preset)) throw new Error("Invalid autonomy preset.");
    const current = this.getSettings();
    const next = { ...current, ...(patch.preset ? defaults[patch.preset] : {}), ...patch };
    for (const key of ["autoApproveCoreIdentity", "autoTrialCodeEvolution", "warmCachePiggybackEnabled", "proactiveOutreachEnabled",
      "sandboxMeterEnabled", "companionToolSlimming", "liveWorkMapEnabled", "allowReadBoundSpaces"] as const)
      if (typeof next[key] !== "boolean") throw new Error(`Invalid autonomy switch: ${key}`);
    if (!["balanced_sandbox", "pure_freehand", "legacy_tools"].includes(next.workerHarnessMode))
      throw new Error("Invalid worker harness mode.");
    if (!Number.isInteger(next.piggybackDebounceSeconds) || next.piggybackDebounceSeconds < 1 || next.piggybackDebounceSeconds > 300 ||
      !Number.isFinite(next.quietDayWakeHours) || next.quietDayWakeHours < 1 || next.quietDayWakeHours > 168)
      throw new Error("Invalid autonomy timing.");
    if (Object.hasOwn(patch, "readOnlyKnowledgeDirs"))
      next.readOnlyKnowledgeDirs = validateKnowledgeDirs(next.readOnlyKnowledgeDirs, { productionDataDir: this.db.dataDir });
    this.db.setState("autonomy_v021", JSON.stringify(next));
    this.db.setState("proactive_outreach_enabled", String(next.proactiveOutreachEnabled));
    this.db.appendAuditEvent({ eventType: "settings.autonomy_updated", actor: "user", payload: { settings: next } });
    return next;
  }
}
