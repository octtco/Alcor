import type { KernelDatabase } from "../kernel/db.ts";

export type AutonomyPreset = "guarded" | "balanced" | "research";
export interface AutonomySettings {
  preset: AutonomyPreset;
  autoApproveCoreIdentity: boolean;
  autoTrialCodeEvolution: boolean;
  warmCachePiggybackEnabled: boolean;
  proactiveOutreachEnabled: boolean;
  piggybackDebounceSeconds: number;
  quietDayWakeHours: number;
}
const defaults: Record<AutonomyPreset, AutonomySettings> = {
  guarded: { preset: "guarded", autoApproveCoreIdentity: false, autoTrialCodeEvolution: false,
    warmCachePiggybackEnabled: false, proactiveOutreachEnabled: false, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
  balanced: { preset: "balanced", autoApproveCoreIdentity: false, autoTrialCodeEvolution: false,
    warmCachePiggybackEnabled: true, proactiveOutreachEnabled: false, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
  research: { preset: "research", autoApproveCoreIdentity: true, autoTrialCodeEvolution: true,
    warmCachePiggybackEnabled: true, proactiveOutreachEnabled: true, piggybackDebounceSeconds: 90, quietDayWakeHours: 18 },
};
export class AutonomyManager {
  constructor(private readonly db: KernelDatabase) {
    if (!db.getState("autonomy_v021")) {
      db.setState("autonomy_v021", JSON.stringify(defaults.research));
      db.setState("proactive_outreach_enabled", "true");
    }
  }
  getSettings(): AutonomySettings {
    const saved = this.db.getState("autonomy_v021");
    return saved ? { ...defaults.research, ...JSON.parse(saved) as AutonomySettings } : { ...defaults.research };
  }
  updateSettings(patch: Partial<AutonomySettings>): AutonomySettings {
    if (patch.preset !== undefined && !Object.hasOwn(defaults, patch.preset)) throw new Error("Invalid autonomy preset.");
    const preset = patch.preset ?? this.getSettings().preset;
    const next = { ...(patch.preset ? defaults[preset] : this.getSettings()), ...patch };
    for (const key of ["autoApproveCoreIdentity", "autoTrialCodeEvolution", "warmCachePiggybackEnabled", "proactiveOutreachEnabled"] as const)
      if (typeof next[key] !== "boolean") throw new Error(`Invalid autonomy switch: ${key}`);
    if (!Number.isInteger(next.piggybackDebounceSeconds) || next.piggybackDebounceSeconds < 1 || next.piggybackDebounceSeconds > 300 ||
      !Number.isFinite(next.quietDayWakeHours) || next.quietDayWakeHours < 1 || next.quietDayWakeHours > 168)
      throw new Error("Invalid autonomy timing.");
    this.db.setState("autonomy_v021", JSON.stringify(next));
    this.db.setState("proactive_outreach_enabled", String(next.proactiveOutreachEnabled));
    this.db.appendAuditEvent({ eventType: "settings.autonomy_updated", actor: "user", payload: { settings: next } });
    return next;
  }
}
