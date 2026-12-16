import { createHash } from "node:crypto";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { KernelGateway } from "../../kernel/gateway.ts";
import type {
  CognitiveEvidenceEntry, CognitiveIndexRecord, CognitiveScope, CognitiveVisibility,
  LearningOutboxRecord, MessageRecord, ModelRoleSlot,
} from "../../types.ts";
import type { CognitiveIndex } from "../cognition/cognitive_index.ts";
import type { FeedbackLedger } from "../cognition/feedback_ledger.ts";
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

export interface LearningContextMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  target: boolean;
  contextOnly?: boolean;
}

export interface LearningVisibleEntitySummary {
  itemId: string;
  version: number;
  kind: "episode" | "candidate" | "note";
  entityKey: string | null;
  title: string;
  currentStatus: string | null;
  domain: string | null;
  summary: string;
}

export interface LearningContextPacket {
  sessionId: string;
  visibility: CognitiveVisibility;
  projectId: string | null;
  taskKind: string | null;
  targetMessageIds: string[];
  nearbyDialogue: LearningContextMessage[];
  visibleItems: LearningVisibleEntitySummary[];
}

export interface LearningProposalDecision {
  kind: "entity_transition" | "preference_candidate" | "counterexample";
  entityKey?: string;
  slug?: string;
  title?: string;
  category?: "entities" | "preferences" | "decisions" | "general";
  nextStatus?: string;
  summary?: string;
  domain?: string;
  sourceMessageIds: string[];
  occurredAt?: string | null;
  targetItemId?: string;
  expectedVersion?: number;
}

export interface LearningProposalOutput {
  decisions: LearningProposalDecision[];
  noOpReason?: string;
}

export type LearningProposalExtractor = (packet: LearningContextPacket) => Promise<LearningProposalOutput> | LearningProposalOutput;

const LEARNING_PROPOSAL_SYSTEM_PROMPT = [
  "You are Mori's asynchronous background cognitive learning judge.",
  "Given a JSON context packet containing `targetMessageIds`, `nearbyDialogue` (assistant turns are contextOnly=true), and `visibleItems` (existing Wiki entities / candidates visible in this scope), decide whether any durable long-term facts, entity state transitions, or domain-scoped preference observations about the USER should be proposed.",
  "",
  "STRICT RULES:",
  "1. Return ONLY valid JSON matching: {\"decisions\": [...], \"noOpReason\"?: string}. No extra prose.",
  "2. Return {\"decisions\": []} for casual chat, greetings, pure questions, hypotheticals, translations, quotes, or statements about OTHER people (e.g. \"我朋友买了 Nut75 键盘，我还没买\" MUST NOT record user ownership!).",
  "3. Resolve indirect coreferences using `nearbyDialogue` and `visibleItems` (e.g. if Nut75 keyboard is in `visibleItems` and user says \"我已经换掉那把键盘了\", emit an `entity_transition` targeting its `entityKey` with `nextStatus: \"retired\"` or `\"unknown\"` and `targetItemId` + `expectedVersion`).",
  "4. Keep distinct items/models strictly separate (e.g. \"机械键盘\" vs \"机械手表\", \"iPhone 15\" vs \"iPhone 16\" MUST have distinct `entityKey` and `title`).",
  "5. Open-ended categories are welcome (e.g. work responsibilities like \"现在公司的 iOS 端归我维护\", personal projects, gear, plans, preferences). Preferences MUST be scoped via `kind: \"preference_candidate\"` with a concise `domain` label (Chinese or English) rather than overgeneralized globally.",
  "6. EVERY decision MUST cite one or more `sourceMessageIds` strictly chosen from `targetMessageIds`. NEVER cite assistant messages or IDs outside `targetMessageIds`.",
  "7. If the user corrects a prior statement (e.g. \"上一句是我替同事写的\"), emit a corrective `entity_transition` (`nextStatus: \"not_owned\"` / `\"retracted\"`) or `counterexample` citing the correction message ID.",
].join("\n");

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

function isItemVisibleInScope(itemVis: CognitiveVisibility, targetVis: CognitiveVisibility): boolean {
  const iv = normalizeVisibility(itemVis);
  const tv = normalizeVisibility(targetVis);
  if (iv.kind === "global") return true;
  if (tv.kind === "global") return false;
  if (iv.kind === tv.kind) return (iv.id ?? "").toLowerCase() === (tv.id ?? "").toLowerCase();
  return false;
}

function buildSafeEntityKeyAndSlug(decision: LearningProposalDecision): { entityKey: string; slug: string; title: string } {
  const title = (decision.title?.trim() || decision.entityKey?.trim() || "实体").slice(0, 80);
  const rawKey = (decision.entityKey?.trim() || `entity:${title}`).toLowerCase().replace(/\s+/g, "-").slice(0, 120);
  const entityKey = rawKey.includes(":") ? rawKey : `entity:${rawKey}`;
  const rawSlugSource = (decision.slug?.trim() || entityKey.replace(/^[^:]+:/, "") || title).toLowerCase();
  const ascii = rawSlugSource.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 44);
  const hasNonAscii = /[^\x20-\x7e]/.test(rawSlugSource) || /[^\x20-\x7e]/.test(entityKey);
  const digest = createHash("sha256").update(`${entityKey}|${title}`).digest("hex").slice(0, 12);
  const slug = ascii.length >= 2 && !hasNonAscii
    ? ascii
    : ascii.length >= 2
      ? `${ascii.slice(0, 30)}-${digest.slice(0, 6)}`
      : `ent_${digest}`;
  return { entityKey, slug, title };
}

function parseLearningProposalJson(rawText: string): { ok: true; output: LearningProposalOutput } | { ok: false; reason: string } {
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, reason: "empty_response" };
  let jsonText = trimmed;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) {
    jsonText = fenced[1].trim();
  } else if (!jsonText.startsWith("{")) {
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start >= 0 && end > start) jsonText = jsonText.slice(start, end + 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "root_not_object" };
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.decisions)) {
    return { ok: false, reason: "missing_decisions_array" };
  }
  const decisions: LearningProposalDecision[] = [];
  for (const raw of obj.decisions) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, reason: "invalid_decision_entry" };
    }
    const d = raw as Record<string, unknown>;
    const kind = d.kind;
    if (kind !== "entity_transition" && kind !== "preference_candidate" && kind !== "counterexample") {
      return { ok: false, reason: `unsupported_decision_kind:${String(kind)}` };
    }
    if (!Array.isArray(d.sourceMessageIds) || d.sourceMessageIds.some((id) => typeof id !== "string" || !id.trim())) {
      return { ok: false, reason: "invalid_source_message_ids" };
    }
    const category = d.category === "entities" || d.category === "preferences" || d.category === "decisions" || d.category === "general"
      ? d.category
      : undefined;
    decisions.push({
      kind,
      entityKey: typeof d.entityKey === "string" ? d.entityKey.trim() : undefined,
      slug: typeof d.slug === "string" ? d.slug.trim() : undefined,
      title: typeof d.title === "string" ? d.title.trim() : undefined,
      category,
      nextStatus: typeof d.nextStatus === "string" ? d.nextStatus.trim() : undefined,
      summary: typeof d.summary === "string" ? d.summary.trim() : undefined,
      domain: typeof d.domain === "string" ? d.domain.trim() : undefined,
      sourceMessageIds: d.sourceMessageIds.map((id) => String(id).trim()),
      occurredAt: typeof d.occurredAt === "string" && d.occurredAt.trim() ? d.occurredAt.trim() : null,
      targetItemId: typeof d.targetItemId === "string" && d.targetItemId.trim() ? d.targetItemId.trim() : undefined,
      expectedVersion: typeof d.expectedVersion === "number" && Number.isInteger(d.expectedVersion) ? d.expectedVersion : undefined,
    });
  }
  return {
    ok: true,
    output: {
      decisions,
      noOpReason: typeof obj.noOpReason === "string" ? obj.noOpReason.trim() : undefined,
    },
  };
}

function isMessageEligibleForBatch(msg: MessageRecord): boolean {
  if (msg.role !== "user") return false;
  if (msg.dataClass === "restricted") return false;
  if (msg.metadata.superseded === true) return false;
  if (msg.metadata.learningEligible === false) return false;
  if (msg.metadata.systemContinuation === true) return false;
  if (msg.metadata.controlFastPath === true) return false;
  if (msg.metadata.untrustedToolResult === true) return false;
  const trimmed = msg.content.trim();
  if (!trimmed || trimmed.startsWith("/tool")) return false;
  if (msg.metadata.userAuthored !== true && trimmed.startsWith("[系统通知：")) return false;
  return true;
}

/**
 * L3 Asynchronous Learning Outbox Consumer (V1.3 §7.2 + LLM Proposal Architecture).
 *
 * Architectural invariant:
 * - Natural language semantic judgments (learning value, speaker ownership, coreference, entity identity,
 *   domain applicability) belong strictly to the pinned LLM with visibility-isolated dialogue context.
 * - Deterministic code enforces provenance (source membership), visibility intersection (V02),
 *   authority bounds (never user_explicit), version fences (C04), chronological ordering, revocations (A10),
 *   pinned-model isolation (V03), per-event retry/backoff (R09), and idempotency.
 */
export class LearningWorker {
  private readonly customHandlers = new Map<string, (event: LearningOutboxRecord) => Promise<void> | void>();

  constructor(
    private readonly db: KernelDatabase,
    private readonly cognitiveIndex: CognitiveIndex,
    private readonly feedbackLedger: FeedbackLedger,
    private readonly gateway?: KernelGateway,
    private readonly checkPinnedModel?: PinnedModelCheck,
    private readonly proposalExtractor?: LearningProposalExtractor,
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
    const isMultiMessageFlush = event.eventType === "pre_compaction_flush";

    if (!isMultiMessageFlush) {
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

        // Built-in event processors
        await this.handleBuiltinEvent(event, gate.visibility);
        // Guard against mid-flight forget() deleting this outbox row while the async model call was running!
        if (this.db.getLearningEvent(event.eventId)) {
          this.db.updateLearningEvent(event.eventId, { status: "completed", lastError: null });
          report.completed += 1;
        } else {
          report.skippedRevoked += 1;
        }
      } catch (err) {
        if (!this.db.getLearningEvent(event.eventId)) {
          report.skippedRevoked += 1;
          continue;
        }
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

  private buildContextPacket(
    event: LearningOutboxRecord,
    visibility: CognitiveVisibility,
    targetMessages: MessageRecord[],
    projectId: string | null,
    taskKind: string | null,
  ): LearningContextPacket {
    const targetIdSet = new Set(targetMessages.map((m) => m.id));
    const sessionMessages = this.db.listMessages(event.sessionId)
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.status === "committed" && m.dataClass !== "restricted" && m.metadata.superseded !== true);

    let firstIdx = sessionMessages.length;
    let lastIdx = -1;
    for (let i = 0; i < sessionMessages.length; i += 1) {
      if (targetIdSet.has(sessionMessages[i]!.id)) {
        if (i < firstIdx) firstIdx = i;
        if (i > lastIdx) lastIdx = i;
      }
    }
    const windowStart = Math.max(0, firstIdx === sessionMessages.length ? Math.max(0, sessionMessages.length - 8) : firstIdx - 6);
    const windowEnd = lastIdx < 0 ? sessionMessages.length : Math.min(sessionMessages.length, lastIdx + 3);
    const nearbyDialogue: LearningContextMessage[] = sessionMessages.slice(windowStart, windowEnd).map((m) => ({
      id: m.id,
      role: m.role as "user" | "assistant",
      content: m.content.slice(0, 1200),
      createdAt: m.createdAt,
      target: targetIdSet.has(m.id),
      ...(m.role === "assistant" ? { contextOnly: true } : {}),
    }));

    // Visibility-isolated existing items (V02: strictly global + current scope; NEVER cross-project or cross-side-chat!)
    const visibleItems: LearningVisibleEntitySummary[] = this.cognitiveIndex
      .listItems()
      .filter((item: CognitiveIndexRecord) =>
        (item.kind === "episode" || item.kind === "candidate" || item.kind === "note")
        && (item.state === "active" || item.state === "candidate")
        && item.classification !== "restricted"
        && !(item.kind === "note" && item.scope.domain?.startsWith("memory:"))
        && isItemVisibleInScope(item.visibility, visibility)
        && !this.cognitiveIndex.vault.isRevoked({ itemId: item.itemId, sourceRefs: item.sourceRefs, contentHash: item.contentHash }),
      )
      .slice(0, 25)
      .map((item) => ({
        itemId: item.itemId,
        version: item.version,
        kind: item.kind as "episode" | "candidate" | "note",
        entityKey: item.entityKey,
        title: item.title,
        currentStatus: item.currentStatus,
        domain: item.scope.domain ?? null,
        summary: item.body.replace(/\s+/g, " ").trim().slice(0, 240),
      }));

    return {
      sessionId: event.sessionId,
      visibility,
      projectId,
      taskKind,
      targetMessageIds: targetMessages.map((m) => m.id),
      nearbyDialogue,
      visibleItems,
    };
  }

  private async invokeProposalModel(event: LearningOutboxRecord, packet: LearningContextPacket): Promise<LearningProposalOutput> {
    if (this.proposalExtractor) {
      return await this.proposalExtractor(packet);
    }
    if (!this.gateway) {
      throw new Error("Learning model gateway is unavailable.");
    }
    const slot: ModelRoleSlot = event.pinnedSlot ?? "companion";
    const providerInfo = this.gateway.getSlotInfo(slot);
    let rawOutput = "";
    for await (const chunk of this.gateway.streamModel({
      sessionId: event.sessionId,
      roleSlot: slot,
      pool: "background_research",
      taskKind: "other",
      instructions: LEARNING_PROPOSAL_SYSTEM_PROMPT,
      messages: [{ role: "user", content: JSON.stringify(packet), dataClass: "personal" }],
      maxOutputTokens: 1200,
      reasoningEffort: "off",
      reasoningSummary: false,
      queryPreview: `learning:${event.eventType}:${packet.targetMessageIds.length}`,
      metadata: { cacheLane: "learning_extract", learningEventId: event.eventId },
    })) {
      if (chunk.type === "delta") rawOutput += chunk.text;
      if (chunk.type === "completed") rawOutput = chunk.text || rawOutput;
    }

    const parsed = parseLearningProposalJson(rawOutput);
    if (!parsed.ok) {
      // Mock providers returning plain placeholder prose (e.g. "好的") represent a no-op during unrelated unit tests;
      // real non-mock models returning malformed output MUST fail cleanly for bounded retry without writing bogus facts!
      if (providerInfo.isMock) {
        return { decisions: [], noOpReason: `mock_non_json:${parsed.reason}` };
      }
      throw new Error(`Learning model returned invalid proposal output (${parsed.reason}).`);
    }
    return parsed.output;
  }

  private async evaluateAndCommitMessages(params: {
    event: LearningOutboxRecord;
    visibility: CognitiveVisibility;
    targetMessages: MessageRecord[];
    projectId: string | null;
    taskKind: string | null;
    origin: CognitiveEvidenceEntry["origin"];
  }): Promise<number> {
    const { event, visibility, projectId, taskKind, origin } = params;
    const sortedTargets = [...params.targetMessages].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    if (sortedTargets.length === 0) return 0;

    const packet = this.buildContextPacket(event, visibility, sortedTargets, projectId, taskKind);
    const proposal = await this.invokeProposalModel(event, packet);

    const eligibleMap = new Map(sortedTargets.map((m) => [m.id, m]));
    let written = 0;

    for (let idx = 0; idx < proposal.decisions.length; idx += 1) {
      const decision = proposal.decisions[idx]!;

      // Gate A: Source membership — every cited message ID MUST belong strictly to this batch's target user messages!
      if (!decision.sourceMessageIds.length || decision.sourceMessageIds.some((id) => !eligibleMap.has(id))) {
        this.db.appendAuditEvent({
          eventType: "learning.proposal_rejected", sessionId: event.sessionId, actor: "system", dataClass: "public",
          payload: { eventId: event.eventId, reason: "source_not_in_batch", cited: decision.sourceMessageIds },
        });
        continue;
      }

      // Gate B: Fresh liveness & revocation re-check right before writing (guards against mid-flight forget/edit!)
      const liveMessages: MessageRecord[] = [];
      let staleOrRevoked = false;
      for (const id of decision.sourceMessageIds) {
        const fresh = this.db.getMessage(id);
        const ref = `message:${id}`;
        if (
          !fresh
          || !isMessageEligibleForBatch(fresh)
          || this.cognitiveIndex.vault.isRevoked({ sourceRefs: [ref], matchItemDerivedSources: true })
        ) {
          staleOrRevoked = true;
          break;
        }
        liveMessages.push(fresh);
      }
      if (staleOrRevoked || liveMessages.length === 0) {
        this.db.appendAuditEvent({
          eventType: "learning.proposal_rejected", sessionId: event.sessionId, actor: "system", dataClass: "public",
          payload: { eventId: event.eventId, reason: "source_revoked_or_superseded_midflight", cited: decision.sourceMessageIds },
        });
        continue;
      }

      // Gate C: Optimistic concurrency & visibility verification when targeting an existing item
      let existingTargetDoc = decision.targetItemId ? this.cognitiveIndex.vault.readDocumentById(decision.targetItemId) : null;
      if (decision.targetItemId && existingTargetDoc) {
        if (!isItemVisibleInScope(existingTargetDoc.visibility, visibility)) {
          this.db.appendAuditEvent({
            eventType: "learning.proposal_rejected", sessionId: event.sessionId, actor: "system", dataClass: "public",
            payload: { eventId: event.eventId, reason: "target_outside_visibility", targetItemId: decision.targetItemId },
          });
          continue;
        }
        if (decision.expectedVersion != null && existingTargetDoc.version !== decision.expectedVersion) {
          throw new Error(`Optimistic version conflict on ${decision.targetItemId}: expected v${decision.expectedVersion}, found v${existingTargetDoc.version}`);
        }
      } else {
        existingTargetDoc = null;
      }

      // Chronological anchor uses the source message's authoritative createdAt so out-of-order replays NEVER regress newer state!
      liveMessages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const latestSource = liveMessages.at(-1)!;
      const primarySourceRef = `message:${latestSource.id}`;
      const messageOccurredAt = latestSource.createdAt;
      const factNote = decision.occurredAt && decision.occurredAt !== messageOccurredAt
        ? `（提及时间：${decision.occurredAt}）`
        : "";

      if (decision.kind === "entity_transition") {
        if (origin === "web") continue;
        const summary = (decision.summary?.trim() || `${decision.title ?? "实体"}：${decision.nextStatus ?? "known"}`).slice(0, 400);
        const derived = buildSafeEntityKeyAndSlug(decision);
        const entityKey = existingTargetDoc?.entityKey ?? derived.entityKey;
        const slug = existingTargetDoc
          ? existingTargetDoc.filePath.replace(/\.md$/, "").split(/[\\/]/).pop() || derived.slug
          : derived.slug;
        const title = existingTargetDoc?.title || derived.title;
        const scope = normalizeScope({
          ...(decision.domain ? { domain: decision.domain } : {}),
          ...(projectId ? { projectId } : {}),
        });
        const res = this.cognitiveIndex.transitionEntityStateAndSync({
          entityKey,
          slug,
          title,
          scope,
          visibility,
          nextStatus: (decision.nextStatus?.trim() || "known").slice(0, 64),
          nextCurrentSummary: `${summary}${factNote}`,
          occurredAt: messageOccurredAt,
          sourceRef: primarySourceRef,
          idempotencyKey: `turn_learn:${latestSource.id}:entity:${slug}:${idx}`,
          category: decision.category ?? "entities",
        });
        if (res.ok && !res.unchanged) written += 1;
        continue;
      }

      // preference_candidate or counterexample — ALWAYS authority="inferred", strictly scoped to event visibility!
      const body = (decision.summary?.trim() || "").slice(0, 600);
      if (!body) continue;
      const evidence: CognitiveEvidenceEntry = {
        sourceRef: primarySourceRef,
        taskId: event.taskId ?? undefined,
        occurredAt: messageOccurredAt,
        origin,
        role: decision.kind === "counterexample" ? "counterexample" : "support",
      };
      const res = this.cognitiveIndex.upsertCandidateAndSync({
        scope: normalizeScope({
          ...(decision.domain ? { domain: decision.domain } : {}),
          ...(projectId ? { projectId } : {}),
          ...(taskKind ? { taskKind } : {}),
        }),
        visibility,
        authority: origin === "web" ? "external_untrusted" : "inferred",
        title: decision.title?.trim() || undefined,
        body: `${body}${factNote}`,
        evidence,
        idempotencyKey: `turn_learn:${latestSource.id}:${decision.kind}:${idx}`,
      });
      if (res.ok && !res.unchanged) written += 1;
    }

    // Durably mark every evaluated message (even no-op decisions) so pre_compaction_flush never re-evaluates it!
    const evaluatedAt = new Date().toISOString();
    for (const msg of sortedTargets) {
      const fresh = this.db.getMessage(msg.id);
      if (fresh && fresh.metadata.superseded !== true) {
        this.db.updateMessage(msg.id, { metadata: { learningEvaluatedAt: evaluatedAt } });
      }
    }

    return written;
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
      const msgId = typeof p.userMessageId === "string"
        ? p.userMessageId
        : (event.sourceRefs[0]?.startsWith("message:") ? event.sourceRefs[0].slice("message:".length) : "");
      if (!msgId) return;
      const msg = this.db.getMessage(msgId);
      if (!msg || !isMessageEligibleForBatch(msg)) return;
      if (msg.metadata.learningEvaluatedAt) return;
      await this.evaluateAndCommitMessages({
        event,
        visibility,
        targetMessages: [msg],
        projectId: typeof p.projectId === "string" ? p.projectId : null,
        taskKind: typeof p.taskKind === "string" ? p.taskKind : null,
        origin,
      });
      return;
    }

    if (event.eventType === "pre_compaction_flush") {
      // Gap-fill ONLY eligible, non-revoked, NOT-YET-EVALUATED user messages leaving the hysteresis window (#01, #06)!
      const session = this.db.getSession(event.sessionId);
      const pendingTargets: MessageRecord[] = [];
      for (const ref of event.sourceRefs) {
        if (!ref.startsWith("message:")) continue;
        const msgId = ref.slice("message:".length);
        const msg = this.db.getMessage(msgId);
        if (!msg || !isMessageEligibleForBatch(msg)) continue;
        if (msg.metadata.learningEvaluatedAt) continue;
        if (this.db.isLearningEventCompleted(`turn_learn:${msg.id}`)) continue;
        if (this.cognitiveIndex.vault.isRevoked({ sourceRefs: [ref], matchItemDerivedSources: true })) continue;
        pendingTargets.push(msg);
      }

      let extractedCount = 0;
      if (pendingTargets.length > 0) {
        extractedCount = await this.evaluateAndCommitMessages({
          event,
          visibility,
          targetMessages: pendingTargets,
          projectId: session?.projectId ?? null,
          taskKind: session?.taskKind ?? null,
          origin: "user",
        });
      }
      this.db.appendAuditEvent({
        eventType: "learning.pre_compaction_flushed", sessionId: event.sessionId, actor: "system", dataClass: "public",
        payload: {
          eventId: event.eventId,
          compactedCount: p.compactedCount ?? 0,
          sourceRefCount: event.sourceRefs.length,
          evaluatedCount: pendingTargets.length,
          extractedCount,
        },
      });
    }
  }
}
