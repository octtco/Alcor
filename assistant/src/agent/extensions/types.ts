import type { ToolHandler } from "../../kernel/tool_gateway.ts";
import type {
  ChannelDataScope,
  MessageRecord,
  SessionRecord,
  StoredDataClass,
  ToolExecutionRecord,
} from "../../types.ts";

// ---------------------------------------------------------------------------
// 1. MemoryModule — Independent, swappable cognitive memory interface
// ---------------------------------------------------------------------------

export type MemoryKind = "fact" | "preference" | "hypothesis" | "task_lesson";

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  content: string;
  scope: string | null;
  status: "active" | "corrected" | "retired";
  dataClass: StoredDataClass;
  sourceRefs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CorrectionRecord {
  id: string;
  memoryId: string | null;
  rejectedClaim: string;
  correctedTruth: string | null;
  createdAt: string;
}

export interface MemoryAddInput {
  kind: MemoryKind;
  content: string;
  scope?: string | null;
  dataClass?: StoredDataClass;
  sourceRefs?: string[];
}

export interface MemoryAddResult {
  memory: MemoryRecord | null;
  blockedReason?: string;
}

export interface MemoryRecallResult {
  text: string;
  recalledMemoryIds: string[];
  dataClass: StoredDataClass;
}

export interface MemoryModule {
  readonly name: string;
  add(input: MemoryAddInput): MemoryAddResult;
  list(filter?: { kind?: MemoryKind; status?: MemoryRecord["status"] }): MemoryRecord[];
  search(query: string, options?: { kinds?: MemoryKind[]; maxDataClass?: StoredDataClass; limit?: number }): MemoryRecord[];
  recall(params: { session: SessionRecord; userQuery: string; scope: ChannelDataScope }): MemoryRecallResult | null;
  correct(id: string, input?: { correctedTruth?: string }): { corrected: MemoryRecord; correction: CorrectionRecord; replacement: MemoryRecord | null };
  purge(id: string): { purged: boolean };
  listCorrections(limit?: number): CorrectionRecord[];
  recordRevokedClaim(claim: string, reason: string): void;
  createTools(): ToolHandler[];
}

// ---------------------------------------------------------------------------
// 2. ContextContributor — Dynamic context appended after static system prefix
// ---------------------------------------------------------------------------

export interface ContextContributionInput {
  session: SessionRecord;
  userQuery: string;
  scope: ChannelDataScope;
}

export interface ContextContribution {
  text: string;
  dataClass: StoredDataClass;
  recalledMemoryIds?: string[];
}

export interface ContextContributor {
  readonly name: string;
  contribute(input: ContextContributionInput): ContextContribution | null;
}

// ---------------------------------------------------------------------------
// 3. LifecycleHooks — Post-turn & idle extension points
// ---------------------------------------------------------------------------

export interface TurnCompletedEvent {
  session: SessionRecord;
  userMessage: MessageRecord;
  assistantMessage: MessageRecord;
  toolExecutions: ToolExecutionRecord[];
}

export interface LifecycleHooks {
  onTurnCompleted?: (event: TurnCompletedEvent) => void;
  onIdle?: (session: SessionRecord) => void;
}

// ---------------------------------------------------------------------------
// 4. TaskExecutor — Pluggable backend for Work Sessions / external Coding Agents
// ---------------------------------------------------------------------------

export interface TaskExecutionRequest {
  workSession: SessionRecord;
  prompt: string;
  dataClass: StoredDataClass;
  allowRestrictedModelEgress?: boolean;
}

export interface TaskExecutionResult {
  outputText: string;
  toolExecutions: ToolExecutionRecord[];
  aborted: boolean;
  error?: string;
}

export interface TaskExecutor {
  readonly name: string;
  execute(request: TaskExecutionRequest): Promise<TaskExecutionResult>;
  cancel?(sessionId: string): boolean;
}
