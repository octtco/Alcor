import type { KernelDatabase } from "../kernel/db.ts";
import type { EvolutionLedgerRecord } from "../types.ts";

type LedgerInput = Partial<Omit<EvolutionLedgerRecord, "createdAt">> & Pick<EvolutionLedgerRecord, "kind" | "decision">;
export function recordEvolution(db: KernelDatabase, input: LedgerInput): EvolutionLedgerRecord {
  const id = input.id ?? `exp_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.raw.query(`INSERT INTO evolution_ledger (id, group_id, kind, target_module, hypothesis,
    competing_causes_json, trigger_evidence_ids_json, baseline_hash, candidate_patch_hash, candidate_patch_path,
    model_fingerprint_json, dataset_version, unit_summary_json, replay_summary_json, live_eval_summary_json,
    complexity_delta_json, verdict, decision, approval_id, cooldown_until, notes, created_at, resolved_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.groupId ?? null, input.kind,
    input.targetModule ?? null, input.hypothesis ?? null, JSON.stringify(input.competingCauses ?? []),
    JSON.stringify(input.triggerEvidenceIds ?? []), input.baselineHash ?? null, input.candidatePatchHash ?? null,
    input.candidatePatchPath ?? null, JSON.stringify(input.modelFingerprint ?? {}), input.datasetVersion ?? null,
    JSON.stringify(input.unitSummary ?? {}), JSON.stringify(input.replaySummary ?? {}), JSON.stringify(input.liveEvalSummary ?? {}),
    JSON.stringify(input.complexityDelta ?? {}), input.verdict ?? null, input.decision,
    input.approvalId ?? null, input.cooldownUntil ?? null, input.notes ?? null, now, input.resolvedAt ?? null);
  return getEvolution(db, id)!;
}
export function getEvolution(db: KernelDatabase, id: string): EvolutionLedgerRecord | null {
  const row = db.raw.query<Record<string, unknown>, [string]>("SELECT * FROM evolution_ledger WHERE id = ?").get(id);
  if (!row) return null;
  const json = (key: string) => JSON.parse(String(row[key]));
  return { id: String(row.id), groupId: row.group_id as string | null, kind: row.kind as EvolutionLedgerRecord["kind"],
    targetModule: row.target_module as string | null, hypothesis: row.hypothesis as string | null,
    competingCauses: json("competing_causes_json"), triggerEvidenceIds: json("trigger_evidence_ids_json"),
    baselineHash: row.baseline_hash as string | null, candidatePatchHash: row.candidate_patch_hash as string | null,
    candidatePatchPath: row.candidate_patch_path as string | null, modelFingerprint: json("model_fingerprint_json"),
    datasetVersion: row.dataset_version as string | null, unitSummary: json("unit_summary_json"),
    replaySummary: json("replay_summary_json"), liveEvalSummary: json("live_eval_summary_json"),
    complexityDelta: json("complexity_delta_json"), verdict: row.verdict as EvolutionLedgerRecord["verdict"],
    decision: row.decision as EvolutionLedgerRecord["decision"], approvalId: row.approval_id as string | null,
    cooldownUntil: row.cooldown_until as string | null, notes: row.notes as string | null,
    createdAt: String(row.created_at), resolvedAt: row.resolved_at as string | null };
}
export function listEvolution(db: KernelDatabase, limit = 50): EvolutionLedgerRecord[] {
  return db.raw.query<{ id: string }, [number]>("SELECT id FROM evolution_ledger ORDER BY created_at DESC LIMIT ?")
    .all(Math.min(200, Math.max(1, limit))).map((row) => getEvolution(db, row.id)!);
}
export function updateEvolution(db: KernelDatabase, id: string, fields: Partial<Pick<EvolutionLedgerRecord,
  "unitSummary" | "replaySummary" | "liveEvalSummary" | "complexityDelta" | "verdict" | "decision" | "approvalId" | "cooldownUntil" | "notes">>): EvolutionLedgerRecord {
  const mapping: Record<string, string> = { unitSummary: "unit_summary_json", replaySummary: "replay_summary_json",
    liveEvalSummary: "live_eval_summary_json", complexityDelta: "complexity_delta_json", verdict: "verdict",
    decision: "decision", approvalId: "approval_id", cooldownUntil: "cooldown_until", notes: "notes" };
  const entries = Object.entries(fields);
  if (entries.length) {
    const bindings: Array<string | null> = entries.map(([key, value]) =>
      key.endsWith("Summary") || key === "complexityDelta" ? JSON.stringify(value) : (value as string | null)
    );
    db.raw.query(`UPDATE evolution_ledger SET ${entries.map(([key]) => `${mapping[key]} = ?`).join(", ")} WHERE id = ?`)
      .run(...bindings, id);
  }
  return getEvolution(db, id)!;
}
