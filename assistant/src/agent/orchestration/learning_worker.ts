import type { KernelDatabase } from "../../kernel/db.ts";
import type { KernelGateway } from "../../kernel/gateway.ts";
import type {
  CognitiveEvidenceEntry, CognitiveScope, CognitiveVisibility, LearningOutboxRecord, ModelRoleSlot,
} from "../../types.ts";
import type { CognitiveIndex } from "../cognition/cognitive_index.ts";
import type { FeedbackLedger } from "../cognition/feedback_ledger.ts";
import { extractNaturalLearningClues } from "../cognition/learning_extractor.ts";
import { normalizeScope, normalizeVisibility } from "../cognition/markdown_vault.ts";

export interface LearningSweepReport {
  processed: number;
  completed: number;
  failed: number;
  skippedRevoked: number;
  skippedDisabled: number;
  skippedModelUnavailable: number;
  skippedVisibilityDisjoint: number;
}

export interface PinnedModelCheck {
  (provider: string, model: string, slot: ModelRoleSlot): boolean;
}

/**
 * Computes intersection of multiple visibilities (V1.3 §7.2):
 * - Disjoint visibilities (e.g. project:webox vs project:mori, or side_chat:A vs side_chat:B) return null (NEVER merge!).
 * - Narrower visibility wins when nested (side_chat inside global -> side_chat; project inside global -> project).
 */
export function intersectVisibilities(list: readonly CognitiveVisibility[]): CognitiveVisibility | null {
  if (!list.length) return { kind: "global" };
  let acc = normalizeVisibility(list[0]);
  for (const raw of list.slice(1)) {
    const next = normalizeVisibility(raw);
    if (acc.kind === "global") { acc = next; continue; }
    if (next.kind === "global") continue;
    if (acc.kind === next.kind) {
      if (acc.id !== next.id) return null;
      continue;
    }
    // side_chat & project: only intersect inside that specific side_chat (never promote side_chat out to project!)
    if (acc.kind === "side_chat") continue;
    if (next.kind === "side_chat") { acc = next; continue; }
  }
  return acc;
}

/**
 * L3 Asynchronous Learning Outbox Consumer (V1.3 §7.2).
 * Enforces:
 * - Per-event independent retry/backoff/lease (R09: event 10 failing never blocks event 11!)
 * - Pinned model enforcement (V03: never silently switch provider if pinned model is unavailable!)
 * - Four-gate pre-commit verification: source exists, version current (C04), not revoked (A10), visibility intersection (V02)
 * - Auto-learning kill switch (R12)
 * - Web untrusted material never writes user_explicit rules (B05)
 * - Tool exit code 0 != user acceptance (B02)
 */
export class LearningWorker {
  private readonly customHandlers = new Map<string, (event: LearningOutboxRecord) => Promise<void> | void>();

  constructor(
    private readonly db: KernelDatabase,
    private readonly cognitiveIndex: CognitiveIndex,
    private readonly feedbackLedger: FeedbackLedger,
    private readonly gateway?: KernelGateway,
    private readonly checkPinnedModel?: PinnedModelCheck,
  ) {}

  public isAutoLearningEnabled(): boolean {
    return this.db.getState("auto_learning_enabled") !== "false";
  }

  public setAutoLearningEnabled(enabled: boolean): void {
    this.db.setState("auto_learning_enabled", enabled ? "true" : "false");
    this.db.appendAuditEvent({ eventType: "learning.toggle_updated", actor: "user", dataClass: "public", payload: { enabled } });
  }

  /** Allows tests or extensions to register deterministic per-event handlers (e.g. R09 fault injection). */
  public registerEventHandler(eventType: string, handler: (event: LearningOutboxRecord) => Promise<void> | void): void {
    this.customHandlers.set(eventType, handler);
  }

  private isModelAvailable(event: LearningOutboxRecord): boolean {
    if (!event.pinnedProvider || !event.pinnedModel) return true;
    const slot: ModelRoleSlot = event.pinnedSlot ?? "companion";
    if (this.checkPinnedModel) return this.checkPinnedModel(event.pinnedProvider, event.pinnedModel, slot);
    if (!this.gateway) return true;
    const info = this.gateway.getSlotInfo(slot);
    return info.name === event.pinnedProvider && info.model === event.pinnedModel;
  }

  private validateFourGates(event: LearningOutboxRecord): { ok: true; visibility: CognitiveVisibility } | { ok: false; reason: "revoked" | "stale_source" | "disjoint_visibility"; detail: string } {
    // Gate 1: Not revoked in external revocations.jsonl (A10 / R09)
    const revoked = this.cognitiveIndex.vault.isRevoked({ sourceRefs: event.sourceRefs, matchItemDerivedSources: true });
    if (revoked) {
      return { ok: false, reason: "revoked", detail: `Source revoked (${revoked.itemId}).` };
    }

    // Gate 2: Source messages still exist and are not superseded/restricted (V05 / A10)
    for (const ref of event.sourceRefs) {
      if (ref.startsWith("message:")) {
        const msgId = ref.slice("message:".length);
        const msg = this.db.getMessage(msgId);
        if (!msg || msg.metadata.superseded === true || msg.dataClass === "restricted") {
          return { ok: false, reason: "stale_source", detail: `Message source ${msgId} missing, superseded, or restricted.` };
        }
      }
    }

    // Gate 3: Task revision still current (C04: never learn from superseded stale revision!)
    if (event.taskId && event.taskRevision != null) {
      const task = this.db.getSession(event.taskId);
      if (task && (task.taskRevision ?? 1) > event.taskRevision) {
        return { ok: false, reason: "stale_source", detail: `Task revision ${event.taskRevision} superseded by ${task.taskRevision}.` };
      }
    }

    // Gate 4: Visibility intersection across all declared source visibilities (V02)
    const payloadVisList = Array.isArray(event.payload.sourceVisibilities)
      ? (event.payload.sourceVisibilities as CognitiveVisibility[])
      : [event.visibility];
    const intersected = intersectVisibilities([event.visibility, ...payloadVisList]);
    if (!intersected) {
      return { ok: false, reason: "disjoint_visibility", detail: "Source visibilities have empty intersection; refusing to merge." };
    }
    return { ok: true, visibility: intersected };
  }

  public async processDueEvents(options: { limit?: number; now?: Date; maxRetries?: number } = {}): Promise<LearningSweepReport> {
    const report: LearningSweepReport = {
      processed: 0, completed: 0, failed: 0, skippedRevoked: 0,
      skippedDisabled: 0, skippedModelUnavailable: 0, skippedVisibilityDisjoint: 0,
    };
    if (!this.isAutoLearningEnabled()) {
      report.skippedDisabled = this.db.listLearningOutbox("pending", options.limit ?? 20).length;
      return report;
    }

    const nowDate = options.now ?? new Date();
    const maxRetries = options.maxRetries ?? 5;
    const due = this.db.leaseDueLearningEvents(options.limit ?? 20, 60_000, nowDate);

    for (const event of due) {
      report.processed += 1;
      try {
        // Check four pre-commit gates BEFORE doing any model or vault work
        const gate = this.validateFourGates(event);
        if (!gate.ok) {
          this.db.updateLearningEvent(event.eventId, { status: "completed", lastError: `Skipped (${gate.reason}): ${gate.detail}` });
          if (gate.reason === "revoked") report.skippedRevoked += 1;
          else if (gate.reason === "disjoint_visibility") report.skippedVisibilityDisjoint += 1;
          continue;
        }

        // V03: If event requires model distillation, NEVER silently switch to another provider!
        const requiresModel = event.payload.requiresModel === true;
        if (requiresModel && !this.isModelAvailable(event)) {
          this.db.updateLearningEvent(event.eventId, {
            status: "skipped_model_unavailable",
            lastError: `Pinned model ${event.pinnedProvider}/${event.pinnedModel} unavailable; retained local record without silent provider switch.`,
          });
          this.db.appendAuditEvent({
            eventType: "learning.skipped_model_unavailable", sessionId: event.sessionId, actor: "system", dataClass: "public",
            payload: { eventId: event.eventId, pinnedProvider: event.pinnedProvider, pinnedModel: event.pinnedModel, pinnedSlot: event.pinnedSlot },
          });
          report.skippedModelUnavailable += 1;
          continue;
        }

        // Custom handler hook if registered
        const custom = this.customHandlers.get(event.eventType);
        if (custom) {
          await custom(event);
          this.db.updateLearningEvent(event.eventId, { status: "completed", lastError: null });
          report.completed += 1;
          continue;
        }

        // Built-in deterministic event processors
        await this.handleBuiltinEvent(event, gate.visibility);
        this.db.updateLearningEvent(event.eventId, { status: "completed", lastError: null });
        report.completed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const nextRetry = event.retryCount + 1;
        const backoffMs = Math.min(300_000, 1_000 * (2 ** Math.min(nextRetry, 8)));
        const nextRunAt = new Date(nowDate.getTime() + backoffMs).toISOString();
        this.db.updateLearningEvent(event.eventId, {
          status: nextRetry >= maxRetries ? "dead_letter" : "failed",
          retryCount: nextRetry,
          nextRunAt,
          leaseUntil: null,
          lastError: msg.slice(0, 500),
        });
        this.db.appendAuditEvent({
          eventType: "learning.event_failed", sessionId: event.sessionId, actor: "system", dataClass: "public",
          payload: { eventId: event.eventId, eventType: event.eventType, retryCount: nextRetry, error: msg.slice(0, 240) },
        });
        report.failed += 1;
      }
    }

    return report;
  }

  private async handleBuiltinEvent(event: LearningOutboxRecord, visibility: CognitiveVisibility): Promise<void> {
    const p = event.payload;
    // B05: Web/untrusted content can ONLY be stored as external_untrusted reference candidate — ZERO user_explicit rule writes!
    const origin = (p.origin === "web" || p.origin === "tool" || p.origin === "system" ? p.origin : "user") as CognitiveEvidenceEntry["origin"];

    if (event.eventType === "entity_transition") {
      if (origin === "web") return; // Never let untrusted webpage rewrite personal entity state!
      const res = this.cognitiveIndex.transitionEntityStateAndSync({
        entityKey: String(p.entityKey ?? ""),
        slug: String(p.slug ?? "entity"),
        title: String(p.title ?? "实体"),
        scope: normalizeScope((p.scope as CognitiveScope | undefined) ?? {}),
        visibility,
        nextStatus: String(p.nextStatus ?? "known"),
        nextCurrentSummary: String(p.nextCurrentSummary ?? ""),
        historyNoteForPrevious: typeof p.historyNoteForPrevious === "string" ? p.historyNoteForPrevious : undefined,
        occurredAt: typeof p.occurredAt === "string" ? p.occurredAt : event.createdAt,
        sourceRef: event.sourceRefs[0] ?? `event:${event.eventId}`,
        idempotencyKey: event.idempotencyKey,
        category: (p.category as "entities" | "preferences" | "decisions" | "general" | undefined) ?? "entities",
      });
      if (!res.ok) throw new Error(res.reason);
      return;
    }

    if (event.eventType === "preference_candidate" || event.eventType === "web_research_note") {
      const body = String(p.body ?? "").trim();
      if (!body) return;
      const evidence: CognitiveEvidenceEntry = {
        sourceRef: event.sourceRefs[0] ?? `event:${event.eventId}`,
        taskId: event.taskId ?? (typeof p.taskId === "string" ? p.taskId : undefined),
        occurredAt: typeof p.occurredAt === "string" ? p.occurredAt : event.createdAt,
        origin,
        role: p.role === "counterexample" ? "counterexample" : "support",
      };
      const res = this.cognitiveIndex.upsertCandidateAndSync({
        scope: normalizeScope((p.scope as CognitiveScope | undefined) ?? {}),
        visibility,
        authority: origin === "web" ? "external_untrusted" : "inferred",
        title: typeof p.title === "string" ? p.title : undefined,
        body,
        evidence,
        idempotencyKey: event.idempotencyKey,
      });
      if (!res.ok) throw new Error(res.reason);
      return;
    }

    if (event.eventType === "tool_outcome_digest") {
      // B02: Tool exit code 0 with user silence records toolSucceeded=true, userFeedback='unknown' — NEVER promotes to skill!
      const taskId = event.taskId ?? event.sessionId;
      this.feedbackLedger.appendArtifactFeedback({
        taskId,
        taskRevision: event.taskRevision ?? 1,
        artifactId: typeof p.artifactId === "string" ? p.artifactId : `tool_run_${event.eventId}`,
        artifactVersion: typeof p.artifactVersion === "number" ? p.artifactVersion : 1,
        userFeedback: "unknown",
        feedbackNote: `tool_succeeded=${String(Boolean(p.toolSucceeded))}; user_acceptance=unknown`,
      });
      return;
    }

    if (event.eventType === "turn_learning_extract") {
      if (origin === "web") return;
      const msgId = typeof p.userMessageId === "string" ? p.userMessageId : "";
      const userText = typeof p.userText === "string" ? p.userText : (msgId ? this.db.getMessage(msgId)?.content ?? "" : "");
      const sourceRef = msgId ? `message:${msgId}` : (event.sourceRefs[0] ?? `event:${event.eventId}`);
      this.persistExtractedClues({
        text: userText,
        sourceRef,
        idempotencyBase: event.idempotencyKey,
        visibility,
        projectId: typeof p.projectId === "string" ? p.projectId : null,
        taskKind: typeof p.taskKind === "string" ? p.taskKind : null,
        occurredAt: event.createdAt,
        origin,
      });
      return;
    }

    if (event.eventType === "pre_compaction_flush") {
      // Extract any un-extracted user messages before they leave the active hysteresis window (3A -> 1C)
      let extractedCount = 0;
      const session = this.db.getSession(event.sessionId);
      for (const ref of event.sourceRefs) {
        if (!ref.startsWith("message:")) continue;
        const msgId = ref.slice("message:".length);
        const msg = this.db.getMessage(msgId);
        if (!msg || msg.role !== "user" || msg.dataClass === "restricted" || msg.metadata.superseded === true) continue;
        if (this.cognitiveIndex.vault.isRevoked({ sourceRefs: [ref] })) continue;
        extractedCount += this.persistExtractedClues({
          text: msg.content,
          sourceRef: ref,
          idempotencyBase: `turn_learn:${msg.id}`,
          visibility,
          projectId: session?.projectId ?? null,
          taskKind: session?.taskKind ?? null,
          occurredAt: msg.createdAt,
          origin: "user",
        });
      }
      this.db.appendAuditEvent({
        eventType: "learning.pre_compaction_flushed", sessionId: event.sessionId, actor: "system", dataClass: "public",
        payload: { eventId: event.eventId, compactedCount: p.compactedCount ?? 0, sourceRefCount: event.sourceRefs.length, extractedCount },
      });
    }
  }

  private persistExtractedClues(params: {
    text: string;
    sourceRef: string;
    idempotencyBase: string;
    visibility: CognitiveVisibility;
    projectId: string | null;
    taskKind: string | null;
    occurredAt: string;
    origin: CognitiveEvidenceEntry["origin"];
  }): number {
    const extracted = extractNaturalLearningClues(params.text, { projectId: params.projectId, taskKind: params.taskKind });
    let written = 0;
    for (const ent of extracted.entityTransitions) {
      const res = this.cognitiveIndex.transitionEntityStateAndSync({
        entityKey: ent.entityKey,
        slug: ent.slug,
        title: ent.title,
        scope: normalizeScope({ domain: ent.domain, ...(params.projectId ? { projectId: params.projectId } : {}) }),
        visibility: params.visibility,
        nextStatus: ent.nextStatus,
        nextCurrentSummary: ent.nextCurrentSummary,
        historyNoteForPrevious: ent.historyNoteForPrevious,
        occurredAt: params.occurredAt,
        sourceRef: params.sourceRef,
        idempotencyKey: `${params.idempotencyBase}:entity:${ent.slug}`,
        category: ent.category,
      });
      if (res.ok && !res.unchanged) written += 1;
    }
    for (let i = 0; i < extracted.preferenceCandidates.length; i += 1) {
      const cand = extracted.preferenceCandidates[i]!;
      const res = this.cognitiveIndex.upsertCandidateAndSync({
        scope: normalizeScope(cand.scope),
        visibility: params.visibility,
        authority: "inferred",
        title: cand.title,
        body: cand.body,
        evidence: {
          sourceRef: params.sourceRef,
          occurredAt: params.occurredAt,
          origin: params.origin,
          role: "support",
        },
        idempotencyKey: `${params.idempotencyBase}:cand:${i}`,
      });
      if (res.ok && !res.unchanged) written += 1;
    }
    return written;
  }
}
