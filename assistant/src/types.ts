export type DataClass = "public" | "personal" | "restricted" | "secret";
export type StoredDataClass = "public" | "personal" | "restricted";
export type EgressTarget = "local" | "openai_model" | "search_mcp" | "telegram";

export type SessionKind = "bot" | "work";
export type SessionStatus = "active" | "paused" | "completed" | "cancelled";
export type MessageRole = "user" | "assistant" | "system";
export type MessageStatus = "streaming" | "committed" | "interrupted" | "error";
export type AuditActor = "kernel" | "agent" | "user" | "system";
export type BudgetStatus = "reserved" | "settled" | "released" | "stale_recovered";
export type ModelRoleSlot = "companion" | "worker" | "utility";
export type ChannelDataScope = "full_trust" | "work_only" | "public_only";
export type BudgetPool = "foreground" | "background_research";
export type TurnOutcomeSignal = "normal" | "retried" | "aborted" | "user_corrected" | "tool_failed" | "error";
export type WakeKind = "event_driven" | "free_wake" | "proactive_check" | "consolidation" | "research_cycle";
export type WakeDecision = "silent" | "note_recorded" | "style_updated" | "soul_proposed" | "moment_posted" | "chat_outreach" | "lab_started" | "skipped_paused" | "skipped_quiet_hours" | "skipped_backoff" | "skipped_budget" | "skipped_cap";
export type MemorySubject = "user" | "agent";

export interface IdentityRevisionRecord {
  id: string;
  docKey: "SOUL.md" | "STYLE.md" | "USER.md" | "AGENTS.md";
  version: number;
  snapshotFilename: string;
  contentHash: string;
  parentHash: string | null;
  diffText: string;
  actor: "system_seed" | "user_editor" | "user_ui" | "agent_auto" | "agent_proposal" | "rollback";
  rationale: string | null;
  triggerRefs: string[];
  status: "active" | "superseded" | "pending_approval" | "rejected";
  approvalId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SpaceRecord {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  status: "active" | "dormant" | "paused" | "archived" | "completed";
  owner: "user" | "agent";
  accessMode: "read_write" | "read_only";
  allowTestNetwork: boolean;
  boundRepoPath: string | null;
  briefMarkdown: string;
  checklist: unknown[];
  statusFields: Record<string, unknown>;
  revision: number;
  dataClass: StoredDataClass;
  createdAt: string;
  updatedAt: string;
}

export interface SideChatRecord {
  sessionId: string;
  parentSessionId: string;
  anchorMessageId: string | null;
  spaceId: string | null;
  topic: string;
  status: "active" | "distilled" | "archived";
  distilledSummary: string | null;
  distilledRefs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MomentRecord {
  id: string;
  category: "thought" | "whim" | "discovery" | "follow_up" | "lesson";
  title: string;
  content: string;
  originRefs: string[];
  semanticTokens: string;
  reaction: "none" | "resonated" | "indifferent";
  linkedSideChatId: string | null;
  linkedSpaceId: string | null;
  dataClass: StoredDataClass;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionLedgerRecord {
  id: string;
  groupId: string | null;
  kind: "baseline_eval" | "ablation_suite" | "targeted_experiment" | "open_discovery" | "simplification_test";
  targetModule: string | null;
  hypothesis: string | null;
  competingCauses: string[];
  triggerEvidenceIds: string[];
  baselineHash: string | null;
  candidatePatchHash: string | null;
  candidatePatchPath: string | null;
  modelFingerprint: Record<string, unknown>;
  datasetVersion: string | null;
  unitSummary: Record<string, unknown>;
  replaySummary: Record<string, unknown>;
  liveEvalSummary: Record<string, unknown>;
  complexityDelta: Record<string, unknown>;
  verdict: "improved" | "regressed" | "inconclusive" | "no_gain" | null;
  decision: "baseline_recorded" | "candidate_pending" | "live_trial" | "inconclusive_reverted" | "promoted" | "rejected" | "cooldown_tombstone" | "rolled_back";
  approvalId: string | null;
  cooldownUntil: string | null;
  notes: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SessionRecord {
  id: string;
  kind: SessionKind;
  title: string;
  status: SessionStatus;
  channel: string;
  dataClass: StoredDataClass;
  revision: number;
  taskSpecJson: string | null;
  lockedSlot: ModelRoleSlot | null;
  lockedProvider: string | null;
  lockedModel: string | null;
  spaceId: string | null;
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  dataClass: StoredDataClass;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEventRecord {
  id: number;
  eventType: string;
  sessionId: string | null;
  actor: AuditActor;
  dataClass: StoredDataClass;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface PersonaVersionRecord {
  id: number;
  version: number;
  name: string;
  tagline: string;
  stylePrompt: string;
  traits: string[];
  boundariesNote: string;
  isActive: boolean;
  createdAt: string;
}

export interface PersonaInput {
  name: string;
  tagline: string;
  stylePrompt: string;
  traits: string[];
  boundariesNote?: string;
}

export interface BudgetLedgerRecord {
  id: string;
  sessionId: string | null;
  provider: string;
  model: string;
  status: BudgetStatus;
  pool: BudgetPool;
  roleSlot: ModelRoleSlot;
  reservedUsd: number;
  actualUsd: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  createdAt: string;
  settledAt: string | null;
}

export interface BudgetPoolSummary {
  dailyLimitUsd: number;
  settledUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalOutputTokens: number;
  promptCacheHitRate: number;
}

export interface BudgetSummary {
  dayUtc: string;
  dailyLimitUsd: number;
  turnLimitUsd: number;
  settledUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalOutputTokens: number;
  promptCacheHitRate: number;
  researchPool: BudgetPoolSummary;
}

export interface TurnTraceRecord {
  id: string;
  sessionId: string | null;
  messageId: string | null;
  roleSlot: ModelRoleSlot;
  provider: string;
  model: string;
  identityHashes: Record<string, string>;
  recalledMemoryIds: string[];
  queryPreview: string | null;
  dataClass: StoredDataClass;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  outcomeSignal: TurnOutcomeSignal;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WakeTraceRecord {
  id: string;
  wakeKind: WakeKind;
  decision: WakeDecision;
  channelTopic: string | null;
  backoffLevel: number;
  seedRefs: string[];
  reason: string | null;
  outputRef: string | null;
  costUsd: number;
  createdAt: string;
}

export interface BackupInfo {
  filename: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
  reason: string;
}

export interface BackupVerificationResult {
  ok: boolean;
  integrity: string;
  tables: string[];
  error?: string;
}

export interface RecoveryReport {
  interruptedMessagesRecovered: number;
  staleBudgetReservationsRecovered: number;
  restorePaused: boolean;
  restorePausedReason: string | null;
}

export interface ModelInputMessage {
  role: "user" | "assistant";
  content: string;
  dataClass: DataClass;
}

export interface ToolSchemaProperty {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  enum?: readonly (string | number | boolean)[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: ToolSchemaProperty;
}

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, ToolSchemaProperty>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

export type PermissionMode = "auto_allow" | "scoped" | "single_approval" | "deny";
export type ToolExecutionStatus =
  | "planned"
  | "awaiting_approval"
  | "approved"
  | "pending"
  | "completed"
  | "failed"
  | "unknown"
  | "rejected";

export interface ToolDescriptor {
  name: string;
  description: string;
  parameters: ToolJsonSchema;
  defaultPermission: PermissionMode;
  sideEffect: boolean;
  egressTarget: EgressTarget;
  resultDataClass: StoredDataClass;
  untrustedOutput?: boolean;
  cognitionWrite?: boolean;
  disabledByDefault?: boolean;
  forbidAutoAllow?: boolean;
  nonSandboxWarning?: string;
}

export interface ModelToolCall {
  callId: string;
  name: string;
  argumentsJson: string;
}

export interface ModelToolOutput {
  callId: string;
  output: string;
}

export type ModelConversationItem =
  | { type: "message"; role: "user" | "assistant"; content: string; dataClass: DataClass }
  | { type: "function_call"; callId: string; name: string; argumentsJson: string; dataClass: DataClass }
  | { type: "function_call_output"; callId: string; output: string; dataClass: DataClass };

export interface ModelUsage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface ModelStreamRequest {
  sessionId: string;
  messageId?: string;
  roleSlot?: ModelRoleSlot;
  pool?: BudgetPool;
  identityHashes?: Record<string, string>;
  recalledMemoryIds?: string[];
  contextDataClasses?: DataClass[];
  queryPreview?: string;
  instructions: string;
  messages: ModelInputMessage[];
  items?: ModelConversationItem[];
  tools?: ToolDescriptor[];
  maxOutputTokens: number;
  allowRestrictedModelEgress?: boolean;
  estimatedReserveUsd?: number;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
}

export type ModelStreamChunk =
  | { type: "delta"; text: string }
  | { type: "tool_call"; call: ModelToolCall }
  | { type: "completed"; text: string; toolCalls?: ModelToolCall[]; usage: ModelUsage; responseId?: string };

export interface ModelProviderRequest {
  instructions: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  items?: Array<
    | { type: "message"; role: "user" | "assistant"; content: string }
    | { type: "function_call"; callId: string; name: string; argumentsJson: string }
    | { type: "function_call_output"; callId: string; output: string }
  >;
  tools?: ToolDescriptor[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  readonly isMock: boolean;
  stream(request: ModelProviderRequest): AsyncGenerator<ModelStreamChunk, void, unknown>;
}

export interface ToolExecutionRecord {
  id: string;
  sessionId: string;
  messageId: string | null;
  toolName: string;
  args: Record<string, unknown>;
  argsHash: string;
  idempotencyKey: string | null;
  permissionMode: PermissionMode;
  status: ToolExecutionStatus;
  sideEffect: boolean;
  dataClass: StoredDataClass;
  result: unknown;
  errorText: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRequestRecord {
  id: string;
  kind: "tool_approval" | "unknown_side_effect" | "confirmation";
  sessionId: string;
  toolExecutionId: string | null;
  title: string;
  summary: string;
  details: Record<string, unknown>;
  bindingHash: string;
  status: "pending" | "approved" | "rejected" | "resolved" | "expired";
  decisionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface StructuredFactCard {
  kind: "tool_batch" | "work_session" | "daily_brief";
  title: string;
  status: "completed" | "partial" | "failed" | "awaiting_approval" | "unknown" | "running" | "paused" | "cancelled";
  succeededCount: number;
  failedCount: number;
  pendingCount: number;
  unknownCount: number;
  items: Array<{
    label: string;
    status: string;
    detail?: string;
    sideEffect?: boolean;
  }>;
  artifacts?: Array<{ id: string; title: string; kind: string }>;
}

export type RuntimeEvent =
  | { type: "identity.updated"; docKey: IdentityRevisionRecord["docKey"]; revision: IdentityRevisionRecord }
  | { type: "space.updated"; space: SpaceRecord }
  | { type: "side_chat.updated"; sideChat: SideChatRecord }
  | { type: "moment.updated"; moment: MomentRecord }
  | { type: "wake.completed"; trace: WakeTraceRecord }
  | {
      type: "message.created";
      sessionId: string;
      message: MessageRecord;
    }
  | {
      type: "message.delta";
      sessionId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "message.completed";
      sessionId: string;
      message: MessageRecord;
      usage?: ModelUsage;
    }
  | {
      type: "message.interrupted";
      sessionId: string;
      message: MessageRecord;
      reason: string;
    }
  | {
      type: "message.error";
      sessionId: string;
      message: MessageRecord;
      error: string;
    }
  | {
      type: "persona.updated";
      persona: PersonaVersionRecord;
    }
  | {
      type: "inbox.updated";
      approvalId: string;
    }
  | {
      type: "work.updated";
      sessionId: string;
      status: SessionStatus;
      factCard?: StructuredFactCard;
    }
  | {
      type: "system.status";
      status: Record<string, unknown>;
    };
