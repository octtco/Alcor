export interface RetrievalObservation {
  returnedIds: string[]; relevantIds: string[]; revokedIds?: string[];
  latencyMs?: number; contextTokens?: number; indexBytes?: number;
}
export interface EvaluationMetrics {
  sampleCount: number; recallAtK: number; precisionAtK: number; mrr: number;
  revokedResurrectionRate: number; retrievalLatencyMs: number; indexBytes: number;
  avgTokens: number; taskSuccessRate: number; toolRoutingAccuracy: number;
  parameterSchemaAccuracy: number; avgSteps: number; avgRetries: number;
}
export function scoreObservations(observations: RetrievalObservation[], k = 5): EvaluationMetrics {
  const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const nonempty = observations.filter((o) => o.relevantIds.length);
  const revoked = observations.filter((o) => (o.revokedIds?.length ?? 0) > 0);
  return { sampleCount: observations.length,
    recallAtK: mean(nonempty.map((o) => o.returnedIds.slice(0, k).filter((id) => o.relevantIds.includes(id)).length / o.relevantIds.length)),
    precisionAtK: mean(nonempty.map((o) => o.returnedIds.slice(0, k).filter((id) => o.relevantIds.includes(id)).length / Math.max(1, k))),
    mrr: mean(nonempty.map((o) => { const rank = o.returnedIds.slice(0, k).findIndex((id) => o.relevantIds.includes(id)); return rank < 0 ? 0 : 1 / (rank + 1); })),
    revokedResurrectionRate: mean(revoked.map((o) => Number(o.returnedIds.some((id) => o.revokedIds!.includes(id))))),
    retrievalLatencyMs: mean(observations.map((o) => o.latencyMs ?? 0)), indexBytes: Math.max(0, ...observations.map((o) => o.indexBytes ?? 0)),
    avgTokens: mean(observations.map((o) => o.contextTokens ?? 0)), taskSuccessRate: 0,
    toolRoutingAccuracy: 0, parameterSchemaAccuracy: 0, avgSteps: 0, avgRetries: 0 };
}
export type Verdict = "inconclusive" | "regressed" | "no_gain" | "improved";
export function computeVerdict(baseline: EvaluationMetrics, candidate: EvaluationMetrics, minSamples = 3): Verdict {
  if (baseline.sampleCount < minSamples || candidate.sampleCount < minSamples) return "inconclusive";
  if (candidate.revokedResurrectionRate > 0 || candidate.recallAtK < baseline.recallAtK - 0.001 ||
    candidate.precisionAtK < baseline.precisionAtK - 0.001 ||
    candidate.mrr < baseline.mrr - 0.001 || candidate.taskSuccessRate < baseline.taskSuccessRate - 0.001 ||
    candidate.toolRoutingAccuracy < baseline.toolRoutingAccuracy - 0.001 ||
    candidate.parameterSchemaAccuracy < baseline.parameterSchemaAccuracy - 0.001) return "regressed";
  if (candidate.recallAtK > baseline.recallAtK + 0.02 || candidate.mrr > baseline.mrr + 0.02 ||
    candidate.taskSuccessRate > baseline.taskSuccessRate + 0.02 ||
    (baseline.avgTokens > 0 && candidate.avgTokens < baseline.avgTokens * 0.9) ||
    (baseline.avgSteps > 0 && candidate.avgSteps < baseline.avgSteps * 0.9)) return "improved";
  return "no_gain";
}
