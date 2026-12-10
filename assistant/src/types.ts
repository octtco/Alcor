export const DEFAULT_BOT_ID = "primary";

export interface BotRecord {
  id: string;
  name: string;
  bio: string;
  colorKey: string;
  status: "active" | "archived";
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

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
export type TelemetryTaskKind =
  | "main_chat"
  | "side_chat"
  | "work_session"
  | "work_fast_path"
  | "moment_wake"
  | "web_distill"
  | "eval_lab"
  | "routine"
  | "other";
export type ChannelDataScope = "full_trust" | "work_only" | "public_only";
export type BudgetPool = "foreground" | "background_research";
export type TurnOutcomeSignal = "normal" | "retried" | "aborted" | "user_corrected" | "tool_failed" | "error";
export type WakeKind = "event_driven" | "free_wake" | "proactive_check" | "consolidation" | "research_cycle";
export type WakeDecision = "silent" | "note_recorded" | "style_updated" | "soul_proposed" | "moment_posted" | "chat_outreach" | "lab_started" | "skipped_paused" | "skipped_quiet_hours" | "skipped_backoff" | "skipped_budget" | "skipped_cap";
export type MemorySubject = "user" | "agent";

export interface IdentityRevisionRecord {
  id: string;
  botId: string;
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

export type SpaceSandboxMode = "isolated_copy" | "direct_write" | "read_only";
export type WorkerHarnessMode = "balanced_sandbox" | "pure_freehand" | "legacy_tools";
export type SandboxBackendKind = "seatbelt" | "container";

export interface SandboxDeliveryRecord {
  id: string;
  spaceId: string;
  sessionId: string | null;
  sandboxDir: string;
  targetRepoPath: string;
  strategy: "git_worktree" | "directory_copy";
  baseRef: string | null;
  summary: string;
  diffText: string;
  changedFiles: string[];
  status: "pending" | "applied" | "discarded" | "failed";
  approvalId: string | null;
  appliedBackupPath: string | null;
  errorText: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SpaceRecord {
  id: string;
  botId: string;
  title: string;
  subtitle: string;
  icon: string;
  status: "active" | "dormant" | "paused" | "archived" | "completed";
  owner: "user" | "agent";
  accessMode: "read_write" | "read_only";
  sandboxMode: SpaceSandboxMode;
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

export interface FastPathRuleRecord {
  id: string;
  name: string;
  source: string;
  threadPattern: string;
  matchRegex: string | null;
  action: "drop_noise" | "route_worker" | "route_space";
  targetWorkSessionId: string | null;
  targetSpaceId: string | null;
  cooldownSeconds: number;
  cooldownMode?: "thread" | "content";
  enabled: boolean;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadSubscriptionRecord {
  id: string;
  source: string;
  threadKey: string;
  workSessionId: string;
  spaceId: string | null;
  title: string;
  status: "active" | "paused" | "closed";
  eventCount: number;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TriggerEventRecord {
  id: string;
  source: string;
  threadKey: string;
  dedupeKey: string | null;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  route: "filtered_noise" | "fast_path_worker" | "slow_path_router" | "deduped";
  matchedRuleId: string | null;
  subscriptionId: string | null;
  targetWorkSessionId: string | null;
  wakeEventId: string | null;
  reason: string;
  createdAt: string;
}

export interface FastPathStats {
  totalEvents: number;
  filteredNoise: number;
  fastPathWorker: number;
  slowPathRouter: number;
  enabledRules: number;
  activeSubscriptions: number;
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
  botId: string;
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
  botId: string;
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
  toolClearCutoffMessageId?: string | null;
  lastModelCallAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedToolTraceEntry {
  callId: string;
  toolName: string;
  argsPreview: string;
  argumentsJson?: string;
  status: string;
  outputPreview?: string;
  errorText?: string;
  approvalId?: string;
  dataClass?: StoredDataClass;
  vendorExtra?: Record<string, unknown>;
  admission?: "parallel" | "exclusive";
}

export interface MessageRecord {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  dataClass: StoredDataClass;
  metadata: Record<string, unknown> & {
    inlineApprovals?: ApprovalRequestRecord[];
    toolTrace?: PersistedToolTraceEntry[];
    images?: MessageImageAttachment[];
    reasoningSummary?: string;
    steered?: boolean;
    factCard?: StructuredFactCard;
  };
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

export type SupportedImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export type ReasoningEffort = "off" | "low" | "medium" | "high";

export interface MessageImageAttachment {
  workspacePath: string;
  basename: string;
  mimeType: SupportedImageMime;
  sizeBytes: number;
}

export interface WireImagePart {
  mimeType: SupportedImageMime;
  dataBase64: string;
  basename?: string;
}

export interface ModelInputMessage {
  role: "user" | "assistant";
  content: string;
  dataClass: DataClass;
  images?: WireImagePart[];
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
  properties?: ToolJsonSchema["properties"];
  required?: ToolJsonSchema["required"];
  additionalProperties?: boolean;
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
  vendorExtra?: Record<string, unknown>;
  // Turn-local vendor state needed to send the matching tool result.
  providerContext?: {
    openAIReasoning?: Record<string, unknown>[];
    anthropicThinking?: Array<{ type: "thinking"; thinking: string; signature: string } |
      { type: "redacted_thinking"; data: string }>;
    deepseekReasoning?: string;
  };
}

export interface ModelToolOutput {
  callId: string;
  output: string;
}

export type ModelConversationItem =
  | ({ type: "message" } & ModelInputMessage)
  | ({ type: "function_call"; dataClass: DataClass } & ModelToolCall)
  | { type: "function_call_output"; callId: string; output: string; dataClass: DataClass };

export interface ModelUsage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface ModelStreamRequest {
  sessionId: string;
  parallelToolCalls?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningSummary?: boolean;
  omitReasoningParameters?: boolean;
  messageId?: string;
  roleSlot?: ModelRoleSlot;
  pool?: BudgetPool;
  taskKind?: TelemetryTaskKind;
  traceId?: string;
  stepIndex?: number;
  identityHashes?: Record<string, string>;
  recalledMemoryIds?: string[];
  contextDataClasses?: DataClass[];
  queryPreview?: string;
  instructions: string;
  messages: ModelInputMessage[];
  items?: ModelConversationItem[];
  currentTurnItemStart?: number;
  tools?: ToolDescriptor[];
  maxOutputTokens: number;
  allowRestrictedModelEgress?: boolean;
  estimatedReserveUsd?: number;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
}

export type ModelStreamChunk =
  | { type: "delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call"; call: ModelToolCall }
  | { type: "completed"; text: string; toolCalls?: ModelToolCall[]; usage: ModelUsage; responseId?: string };

export interface ModelProviderRequest {
  sessionId?: string;
  promptCacheKey?: string;
  parallelToolCalls?: boolean;
  currentTurnItemStart?: number;
  reasoningEffort?: ReasoningEffort;
  reasoningSummary?: boolean;
  omitReasoningParameters?: boolean;
  onRetry?: () => void;
  instructions: string;
  messages: Array<Omit<ModelInputMessage, "dataClass">>;
  items?: Array<
    | ({ type: "message" } & Omit<ModelInputMessage, "dataClass">)
    | ({ type: "function_call" } & ModelToolCall)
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

export interface ActiveLiveToolState {
  callId: string;
  toolName: string;
  summary: string;
  status: string;
  detail?: string;
  approval?: ApprovalRequestRecord;
}

export interface ActiveTurnSnapshot {
  messageId: string;
  tools: ActiveLiveToolState[];
  reasoningSummary: string;
  pendingSteerCount: number;
}

export type RuntimeEvent =
  | { type: "message.reasoning_delta"; sessionId: string; messageId: string; delta: string }
  | { type: "turn.steered"; sessionId: string; message: MessageRecord }
  | { type: "turn.steer_applied"; sessionId: string; messageId: string; steerMessageIds: string[] }
  | { type: "tool.started"; sessionId: string; messageId: string; callId: string; toolName: string; summary: string }
  | { type: "tool.completed"; sessionId: string; messageId: string; callId: string; toolName: string; status: string; detail?: string; approval?: ApprovalRequestRecord }
  | { type: "fastpath.routed"; event: TriggerEventRecord }
  | { type: "bot.updated"; bot: BotRecord }
  | { type: "identity.updated"; botId?: string; docKey: IdentityRevisionRecord["docKey"]; revision: IdentityRevisionRecord }
  | { type: "space.updated"; space: SpaceRecord }
  | { type: "side_chat.updated"; sideChat: SideChatRecord }
  | { type: "moment.updated"; moment: MomentRecord }
  | { type: "wake.completed"; botId?: string; trace: WakeTraceRecord }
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
      botId?: string;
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
