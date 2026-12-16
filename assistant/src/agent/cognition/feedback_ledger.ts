import type { KernelDatabase } from "../../kernel/db.ts";
import type { DeliveryFeedbackRecord } from "../../types.ts";
import type { ConstraintResolution } from "./constraint_resolver.ts";

export interface ComplianceCheckResult {
  ruleId: string;
  followed: boolean;
}

/**
 * Minimal delivery & compliance feedback ledger (V1.3 §7.2 / B01 / B03).
 * Cleanly separates:
 * 1) rule selection & delivery (`delivered: true`, `decision: applied | suppressed | conflict | candidate`)
 * 2) verifiable compliance on a specific artifact version (`verifiedFollowed: true | false | null`)
 * 3) delayed user feedback explicitly pinned to `(artifactId, artifactVersion)` (never mis-bound to latest message!)
 */
export class FeedbackLedger {
  constructor(private readonly db: KernelDatabase) {}

  public recordResolutionDelivery(params: {
    taskId: string;
    taskRevision: number;
    attemptId?: string | null;
    resolution: ConstraintResolution;
    artifactId?: string | null;
    artifactVersion?: number | null;
  }): DeliveryFeedbackRecord[] {
    const created: DeliveryFeedbackRecord[] = [];
    for (const rule of params.resolution.applied) {
      created.push(this.db.insertDeliveryFeedback({
        taskId: params.taskId,
        taskRevision: params.taskRevision,
        attemptId: params.attemptId ?? null,
        ruleId: rule.itemId,
        ruleVersion: rule.version,
        audience: params.resolution.audience,
        decision: "applied",
        delivered: true,
        artifactId: params.artifactId ?? null,
        artifactVersion: params.artifactVersion ?? null,
        verifiedFollowed: null,
        userFeedback: "unknown",
      }));
    }
    for (const sup of params.resolution.suppressed) {
      created.push(this.db.insertDeliveryFeedback({
        taskId: params.taskId,
        taskRevision: params.taskRevision,
        attemptId: params.attemptId ?? null,
        ruleId: sup.rule.itemId,
        ruleVersion: sup.rule.version,
        audience: params.resolution.audience,
        decision: "suppressed",
        delivered: false,
        artifactId: params.artifactId ?? null,
        artifactVersion: params.artifactVersion ?? null,
        verifiedFollowed: null,
        userFeedback: "unknown",
        feedbackNote: sup.byInstruction ?? sup.reason,
      }));
    }
    for (const conflict of params.resolution.conflicts) {
      for (const rule of conflict.competingRules) {
        created.push(this.db.insertDeliveryFeedback({
          taskId: params.taskId,
          taskRevision: params.taskRevision,
          attemptId: params.attemptId ?? null,
          ruleId: rule.itemId,
          ruleVersion: rule.version,
          audience: params.resolution.audience,
          decision: "conflict",
          delivered: false,
          artifactId: params.artifactId ?? null,
          artifactVersion: params.artifactVersion ?? null,
          verifiedFollowed: null,
          userFeedback: "unknown",
          feedbackNote: conflict.clarificationHint,
        }));
      }
    }
    return created;
  }

  /** Attaches produced artifact version & deterministic compliance check results strictly to this attempt (B01 / #11). */
  public recordArtifactOutcome(params: {
    taskId: string;
    taskRevision: number;
    attemptId?: string | null;
    artifactId: string;
    artifactVersion: number;
    checks?: readonly ComplianceCheckResult[];
  }): DeliveryFeedbackRecord[] {
    const checkMap = new Map((params.checks ?? []).map((c) => [c.ruleId, c.followed]));
    const rows = this.db.listDeliveryFeedback({ taskId: params.taskId }).filter((r) => {
      if (r.taskRevision !== params.taskRevision) return false;
      if (params.attemptId && r.attemptId !== params.attemptId) return false;
      // Never overwrite a row already bound to another artifact version or already annotated with user feedback!
      if (r.artifactId && (r.artifactId !== params.artifactId || r.artifactVersion !== params.artifactVersion)) return false;
      if (r.userFeedback !== "unknown") return false;
      return true;
    });
    const updated: DeliveryFeedbackRecord[] = [];
    for (const row of rows) {
      const followed = row.ruleId && checkMap.has(row.ruleId) ? checkMap.get(row.ruleId)! : row.verifiedFollowed;
      updated.push(this.db.updateDeliveryFeedback(row.id, {
        artifactId: params.artifactId,
        artifactVersion: params.artifactVersion,
        verifiedFollowed: followed,
      }));
    }
    return updated;
  }

  /**
   * Appends delayed user feedback pinned strictly to `(artifactId, artifactVersion)` (B03).
   * Preserves original delivery `createdAt` timestamp and never mis-binds to an unrelated newer artifact v2!
   */
  public appendArtifactFeedback(params: {
    taskId: string;
    taskRevision?: number;
    artifactId: string;
    artifactVersion: number;
    userFeedback: DeliveryFeedbackRecord["userFeedback"];
    feedbackNote: string;
    feedbackAt?: string;
  }): DeliveryFeedbackRecord[] {
    const feedbackAt = params.feedbackAt ?? new Date().toISOString();
    const existing = this.db.listDeliveryFeedback({ artifactId: params.artifactId, artifactVersion: params.artifactVersion });
    if (existing.length > 0) {
      return existing.map((row) =>
        this.db.updateDeliveryFeedback(row.id, {
          userFeedback: params.userFeedback,
          feedbackNote: params.feedbackNote,
          feedbackAt,
        }),
      );
    }
    // If artifact had no rule delivery row yet (e.g. direct acceptance/correction of an artifact), record a standalone feedback row pinned to (artifactId, artifactVersion).
    return [
      this.db.insertDeliveryFeedback({
        taskId: params.taskId,
        taskRevision: params.taskRevision ?? 1,
        audience: "worker",
        decision: "applied",
        delivered: true,
        artifactId: params.artifactId,
        artifactVersion: params.artifactVersion,
        verifiedFollowed: null,
        userFeedback: params.userFeedback,
        feedbackNote: params.feedbackNote,
        feedbackAt,
      }),
    ];
  }

  public listForTask(taskId: string): DeliveryFeedbackRecord[] {
    return this.db.listDeliveryFeedback({ taskId });
  }

  public listForArtifact(artifactId: string, artifactVersion?: number): DeliveryFeedbackRecord[] {
    return this.db.listDeliveryFeedback({ artifactId, artifactVersion });
  }
}

/** Deterministic section-order compliance verifier (e.g. ["影响范围", "验证步骤"]). */
export function checkSectionOrderCompliance(artifactText: string, expectedOrder: readonly string[]): boolean {
  if (expectedOrder.length < 2) return true;
  let prevIdx = -1;
  for (const heading of expectedOrder) {
    const idx = artifactText.indexOf(heading);
    if (idx < 0 || idx <= prevIdx) return false;
    prevIdx = idx;
  }
  return true;
}
