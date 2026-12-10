import { BudgetExceededError } from "../kernel/budget.ts";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifyLocalSensitivity } from "../kernel/classifier.ts";
import type { KernelDatabase, SessionCompaction } from "../kernel/db.ts";
import { detectInlineSecretPattern, resolveEffectiveDataClass } from "../kernel/egress.ts";
import { EgressBlockedError, type KernelGateway } from "../kernel/gateway.ts";
import type { KernelToolGateway } from "../kernel/tool_gateway.ts";
import type { TelemetryStore } from "../kernel/telemetry.ts";
import { validateToolArgs } from "../kernel/policy.ts";
import type {
  ActiveTurnSnapshot,
  ApprovalRequestRecord,
  BudgetSummary,
  ChannelDataScope,
  MessageImageAttachment,
  MessageRecord,
  ModelConversationItem,
  ModelInputMessage,
  ModelStreamRequest,
  ModelToolCall,
  ModelUsage,
  PersistedToolTraceEntry,
  RuntimeEvent,
  SessionRecord,
  StoredDataClass,
  StructuredFactCard,
  TelemetryTaskKind,
  ToolDescriptor,
  ToolExecutionRecord,
  WorkerHarnessMode,
} from "../types.ts";
import { COMPANION_GROUNDING_PROTOCOL, INVARIABLE_EXECUTION_PROTOCOL, type PersonaStore } from "./persona.ts";
import { parseToolArguments, reserveToolCallId, withTurnContext } from "./conversation_items.ts";
import type { IdentityStore } from "./identity.ts";
import { type ConcurrencyPriority, type ConcurrencyStats, SessionConcurrencyController } from "./scheduler_lock.ts";
import type { FeedbackAnalyzer } from "./feedback.ts";
import type { TrialGuard } from "../kernel/trial_guard.ts";
import type { AutonomySettings } from "./autonomy.ts";
import type { SandboxWorkspaceManager } from "./sandbox_workspace.ts";
import type { SpaceStore } from "./spaces.ts";

import { estimateTokens, isContextOverflowError, resolveContextWindow } from "./compaction.ts";
import { checkpointItem, compactConversation, modelMessagesFromItems, type CompactionEvent } from "./rolling_context.ts";
import { canRunToolInParallel, ToolRwLock } from "./tool_rwlock.ts";
import { isImageInputRejectionError, materializeWireImages, readWorkspaceImage } from "./image_attachments.ts";

export interface RuntimeOptions {
  db: KernelDatabase;
  gateway: KernelGateway;
  personaStore: PersonaStore;
  identityStore?: IdentityStore;
  toolGateway?: KernelToolGateway;
  getAutonomySettings?: () => AutonomySettings;
  buildLiveWorkMap?: (session: SessionRecord) => string | null;
  sandboxWorkspace?: SandboxWorkspaceManager;
  spaces?: SpaceStore;
  onBeforeBotTurn?: (session: SessionRecord, userContent: string) => string | null;
  workspaceDir?: string;
  getBudgetSummary?: () => BudgetSummary;
  maxConcurrentSessions?: number;
  maxOutputTokens?: number;
  maxContextMessages?: number;
  maxToolSteps?: number;
  maxWorkerToolSteps?: number;
  contextWindowTokens?: number;
  compactionReserveTokens?: number;
  compactionKeepRecentTokens?: number;
  feedback?: FeedbackAnalyzer;
  trialGuard?: TrialGuard;
  telemetry?: TelemetryStore;
  resolveTaskKind?: (session: SessionRecord) => TelemetryTaskKind;
  trustedConversationEgress?: boolean;
  onForegroundActivity?: (completed: boolean, session: SessionRecord) => void;
  onTurnFailed?: (sessionId: string) => void;
  contextAugmenter?: (params: {
    session: SessionRecord;
    userQuery: string;
    scope: import("../types.ts").ChannelDataScope;
  }) => { text: string; recalledMemoryIds: string[]; dataClass: StoredDataClass } | null;
  onTurnCompleted?: (params: {
    session: SessionRecord;
    userMessage: MessageRecord;
    assistantMessage: MessageRecord;
    toolExecutions: ToolExecutionRecord[];
  }) => void;
}

export interface SendMessageInput {
  sessionId: string;
  content: string;
  images?: MessageImageAttachment[];
  dataClass?: StoredDataClass;
  allowRestrictedModelEgress?: boolean;
}

export interface TurnHandle {
  session: SessionRecord;
  userMessage: MessageRecord;
  completion: Promise<TurnResult>;
}

type SteerHandle = ({ mode: "started" } & TurnHandle) |
  { mode: "steered"; session: SessionRecord; userMessage: MessageRecord; completion?: never };

interface PendingSteer {
  message: MessageRecord;
  images: MessageImageAttachment[];
  allowRestrictedModelEgress?: boolean;
}

export interface TurnResult {
  assistantMessage: MessageRecord;
  toolExecutions: ToolExecutionRecord[];
  factCard?: StructuredFactCard;
  usage?: ModelUsage;
  aborted: boolean;
  error?: string;
}

type EventListener = (event: RuntimeEvent) => void;
type ToolCallItem = Extract<ModelConversationItem, { type: "function_call" }>;
type ToolOutputItem = Extract<ModelConversationItem, { type: "function_call_output" }>;
type ToolAdmission = "parallel" | "exclusive";

interface ToolBatchResult {
  admission: ToolAdmission;
  unavailable?: boolean;
  call: ToolCallItem;
  output?: ToolOutputItem;
  trace?: PersistedToolTraceEntry;
  execution?: ToolExecutionRecord;
  approval?: ApprovalRequestRecord;
}

type ContextMessage = MessageRecord & { role: ModelInputMessage["role"] };

function isReasoningRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, body, message } = error as { status?: number; body?: string; message?: string };
  return status === 400 && /reasoning|thinking|effort|unknown parameter/i.test([body, message].join("\n"));
}

const STREAM_FLUSH_INTERVAL_MS = 150;
const RECENT_TOOL_TRACE_MESSAGES = 4;
const PROMPT_CACHE_WARM_WINDOW_MS = 5 * 60_000;
const TOOL_CLEAR_HOT_THRESHOLD_CHARS = 40_000; // ~10k tokens
const TOOL_OUTPUT_SPILL_THRESHOLD_CHARS = 10_000;
const EXCLUDE_CLEAR_TOOLS = new Set(["memory_search", "skill_load", "knowledge_read", "life_log_query"]);
const SANDBOX_TOOLS = new Set(["sandbox_bash", "sandbox_read", "sandbox_edit", "sandbox_propose_diff"]);
const LEGACY_CODING_TOOLS = new Set(["coding_list", "coding_read", "coding_grep", "coding_write", "coding_test"]);
const COMPANION_CORE_TOOLS = new Set(["web_search", "memory_search", "memory_write", "open_loop_manage",
  "work_session", "wakeup_manage", "skill_load", "life_log_query"]);
const TOOL_SEARCH: ToolDescriptor = {
  name: "tool_search",
  description: "按关键词查找并临时启用当前回合所需的低频/扩展工具（如日历、提醒、网页抓取、知识库、工作区读写、技能管理、空间、身份档案、Fast Path 订阅或 MCP 工具）。",
  parameters: { type: "object", properties: { query: { type: "string", maxLength: 120,
    description: "关键词，留空可列出全部可用扩展工具名" } }, additionalProperties: false },
  defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public",
};
const PRIVATE_SCOPE_TOOLS = new Set(["memory_search", "memory_save_raw", "fast_path_subscribe", "knowledge_read", "host_read_file", "life_log_query"]);
const COMPANION_ONLY_TOOLS = new Set(["identity_write", "memory_save_raw"]);
export const EXECUTION_PROTOCOL_PREFIX = INVARIABLE_EXECUTION_PROTOCOL;
export const COMPANION_PROTOCOL_PREFIX = COMPANION_GROUNDING_PROTOCOL;

function harnessAllows(name: string, kind: SessionRecord["kind"], mode: WorkerHarnessMode): boolean {
  if (kind === "bot") return name !== "work_request_clarification" && !SANDBOX_TOOLS.has(name) && !LEGACY_CODING_TOOLS.has(name);
  if (mode === "legacy_tools") return !SANDBOX_TOOLS.has(name);
  if (COMPANION_ONLY_TOOLS.has(name) || LEGACY_CODING_TOOLS.has(name)) return false;
  return mode !== "pure_freehand" || (name !== "sandbox_read" && name !== "sandbox_edit");
}

function commandDetail(ex: ToolExecutionRecord): string | undefined {
  if (ex.toolName !== "sandbox_bash" || typeof ex.args.command !== "string" ||
    !ex.result || typeof ex.result !== "object") return undefined;
  const { exitCode, durationMs, timedOut } = ex.result as Partial<{ exitCode: number | null; durationMs: number; timedOut: boolean }>;
  if (typeof durationMs !== "number") return undefined;
  return `$ ${ex.args.command.replace(/\s+/g, " ").slice(0, 80)} · exit ${exitCode ?? "—"} · ${(durationMs / 1000).toFixed(1)}s${timedOut ? " · timeout" : ""}`;
}

function summarizeToolStart(toolName: string, args: Record<string, unknown>): string {
  const field = (key: string) => typeof args[key] === "string" ? args[key] : "";
  switch (toolName) {
    case "tool_search": return `查找扩展工具：${field("query") || "全部"}`;
    case "web_search": return `搜索网页：${field("query").slice(0, 60)}`;
    case "web_fetch": return `抓取网页：${field("url").slice(0, 70)}`;
    case "memory_search": return `检索记忆：${field("query").slice(0, 60)}`;
    case "workspace_read":
    case "workspace_write": return `${toolName === "workspace_read" ? "读取" : "写入"}工作区：${field("path")}`;
    case "knowledge_read": return `只读知识库(${field("action") || "read"})：${(field("path") || field("query") || "目录").slice(0, 60)}`;
    case "host_read_file": return `申请只读提权：${field("path").slice(0, 80)}`;
    case "sandbox_bash": return `$ ${field("command").replace(/\s+/g, " ").slice(0, 70)}`;
    case "sandbox_read":
    case "sandbox_edit": return `沙箱${toolName === "sandbox_read" ? "读取" : "编辑"}：${field("path")}`;
    case "work_session":
    case "work_session_spawn": return field("action") === "spawn" || toolName === "work_session_spawn"
      ? `派发后台任务：${field("title").slice(0, 60)}`
      : `管理后台任务(${field("action") || "control"})：${field("workSessionId").slice(0, 24)}`;
    case "wakeup_manage": return `管理自主闹钟(${field("action")})：${field("reason").slice(0, 50)}`;
    case "memory_write": return field("action") === "feedback" ? `记录经验反馈：${field("outcome")}` : `写入长期记忆(${field("kind")})`;
    case "skill_load": return `加载技能：${field("slug")}`;
    case "life_log_query": return `查询生活与健康日志：${field("date") || field("keyword") || "近期"}`;
    default: return toolName;
  }
}

function toolTracePreview(text: string, limit: number): string {
  if (detectInlineSecretPattern([text])) return "[redacted secret]";
  return text.slice(0, limit);
}

function traceArguments(raw: string): string {
  if (detectInlineSecretPattern([raw])) return '{"_redacted":true}';
  if (raw.length <= 4_000 && parseToolArguments(raw)) return raw;
  return JSON.stringify({ _truncated: true, preview: raw.slice(0, 240) });
}

function deriveSafeTitle(content: string, sessionId: string, isRestricted: boolean): string {
  if (isRestricted) {
    return `受限会话 #${sessionId.slice(-4)}`;
  }
  const firstLine = content.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return "新对话";
  const chars = Array.from(firstLine);
  return chars.length > 26 ? `${chars.slice(0, 26).join("")}…` : firstLine;
}

/**
 * Builds a deterministic, system-owned StructuredFactCard straight from real Kernel tool records.
 * Guarantees Persona commentary below can NEVER mask failed, pending, or unknown operations (v5.4 Section 9.1).
 */
export function buildToolFactCard(executions: readonly ToolExecutionRecord[]): StructuredFactCard | undefined {
  if (executions.length === 0) return undefined;

  let succeededCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let unknownCount = 0;

  const items = executions.map((ex) => {
    if (ex.status === "completed") succeededCount += 1;
    else if (ex.status === "awaiting_approval" || ex.status === "pending" || ex.status === "planned" || ex.status === "approved") {
      pendingCount += 1;
    } else if (ex.status === "unknown") unknownCount += 1;
    else failedCount += 1;

    return {
      label: ex.toolName,
      status: ex.status,
      detail: ex.errorText ?? commandDetail(ex),
      sideEffect: ex.sideEffect,
    };
  });

  let status: StructuredFactCard["status"] = "completed";
  if (unknownCount > 0) status = "unknown";
  else if (pendingCount > 0) status = "awaiting_approval";
  else if (failedCount > 0 && succeededCount > 0) status = "partial";
  else if (failedCount > 0) status = "failed";

  return {
    kind: "tool_batch",
    title: `工具执行事实摘要（共 ${executions.length} 项）`,
    status,
    succeededCount,
    failedCount,
    pendingCount,
    unknownCount,
    items,
  };
}

/**
 * Core conversation runtime orchestrating:
 * - Per-session strict serialization + cross-session bounded concurrency w/ foreground slot priority.
 * - Independent immediate abort control channel (never blocked behind queued turns).
 * - Multi-step tool batches with FIFO shared/exclusive admission via `KernelToolGateway` + system-rendered `StructuredFactCard`.
 * - Streaming persistence (`streaming` -> `committed` | `interrupted` | `error`).
 */
export class AssistantRuntime {
  private readonly db: KernelDatabase;
  private readonly gateway: KernelGateway;
  private readonly personaStore: PersonaStore;
  private readonly identityStore?: IdentityStore;
  private readonly toolGateway?: KernelToolGateway;
  private readonly getAutonomySettings?: RuntimeOptions["getAutonomySettings"];
  private readonly buildLiveWorkMap?: RuntimeOptions["buildLiveWorkMap"];
  private readonly sandboxWorkspace?: SandboxWorkspaceManager;
  private readonly spaces?: SpaceStore;
  private readonly onBeforeBotTurn?: RuntimeOptions["onBeforeBotTurn"];
  private readonly workspaceDir: string;
  private readonly getBudgetSummary?: RuntimeOptions["getBudgetSummary"];
  private readonly concurrency: SessionConcurrencyController;
  private readonly maxOutputTokens: number;
  private readonly maxContextMessages: number;
  private readonly maxToolSteps: number;
  private readonly maxWorkerToolSteps: number;
  private readonly contextWindowTokens?: number;
  private readonly compactionReserveTokens: number;
  private readonly compactionKeepRecentTokens: number;
  private readonly contextAugmenter?: RuntimeOptions["contextAugmenter"];
  private readonly onTurnCompleted?: RuntimeOptions["onTurnCompleted"];
  private readonly feedback?: FeedbackAnalyzer;
  private readonly trialGuard?: TrialGuard;
  private readonly telemetry?: TelemetryStore;
  private readonly resolveTaskKind?: (session: SessionRecord) => TelemetryTaskKind;
  private readonly trustedConversationEgress: boolean;
  private readonly onForegroundActivity?: RuntimeOptions["onForegroundActivity"];
  private readonly onTurnFailed?: RuntimeOptions["onTurnFailed"];
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly pendingSteers = new Map<string, PendingSteer[]>();
  private readonly activeSnapshots = new Map<string, ActiveTurnSnapshot>();
  private readonly listeners = new Set<EventListener>();

  constructor(options: RuntimeOptions) {
    this.db = options.db;
    this.gateway = options.gateway;
    this.personaStore = options.personaStore;
    this.identityStore = options.identityStore;
    this.toolGateway = options.toolGateway;
    this.getAutonomySettings = options.getAutonomySettings;
    this.buildLiveWorkMap = options.buildLiveWorkMap;
    this.sandboxWorkspace = options.sandboxWorkspace;
    this.spaces = options.spaces;
    this.onBeforeBotTurn = options.onBeforeBotTurn;
    this.workspaceDir = options.workspaceDir ?? path.join(options.db.dataDir, "workspace");
    this.getBudgetSummary = options.getBudgetSummary;
    this.concurrency = new SessionConcurrencyController(options.maxConcurrentSessions ?? 3);
    this.maxOutputTokens = options.maxOutputTokens ?? 2048;
    this.maxContextMessages = options.maxContextMessages ?? 200;
    this.maxToolSteps = Math.max(1, options.maxToolSteps ?? 12);
    this.maxWorkerToolSteps = Math.max(1, options.maxWorkerToolSteps ?? options.maxToolSteps ?? 36);
    this.contextWindowTokens = options.contextWindowTokens;
    this.compactionReserveTokens = Math.max(0, options.compactionReserveTokens ?? 16_384);
    this.compactionKeepRecentTokens = Math.max(0, options.compactionKeepRecentTokens ?? 20_000);
    this.contextAugmenter = options.contextAugmenter;
    this.onTurnCompleted = options.onTurnCompleted;
    this.feedback = options.feedback;
    this.trialGuard = options.trialGuard;
    this.telemetry = options.telemetry;
    this.resolveTaskKind = options.resolveTaskKind;
    this.trustedConversationEgress = options.trustedConversationEgress === true;
    this.onForegroundActivity = options.onForegroundActivity;
    this.onTurnFailed = options.onTurnFailed;
  }

  public subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public emit(event: RuntimeEvent): void {
    if (event.type === "tool.started" || event.type === "tool.completed") {
      const snapshot = this.activeSnapshots.get(event.sessionId);
      if (snapshot?.messageId === event.messageId) {
        const { callId, toolName } = event;
        if (event.type === "tool.started") {
          snapshot.tools.push({ callId, toolName, summary: event.summary, status: "running" });
        } else {
          const { status, detail, approval } = event;
          const tool = snapshot.tools.findLast((entry) => entry.callId === callId && entry.status === "running");
          if (tool) Object.assign(tool, { status, detail, approval });
          else snapshot.tools.push({ callId, toolName, summary: toolName, status, detail, approval });
        }
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never let a subscriber crash runtime execution
      }
    }
  }

  public getConcurrencyStats(): ConcurrencyStats {
    return this.concurrency.getStats();
  }

  public isSessionActive(sessionId: string): boolean {
    return this.activeControllers.has(sessionId);
  }

  public getActiveTurnSnapshot(sessionId: string): ActiveTurnSnapshot | null {
    const snapshot = this.activeSnapshots.get(sessionId);
    return snapshot ? structuredClone(snapshot) : null;
  }

  public waitForSessionIdle(sessionId: string): Promise<void> {
    return this.concurrency.waitForSessionIdle(sessionId);
  }

  public abortSession(sessionId: string): boolean {
    const controller = this.activeControllers.get(sessionId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  public abortAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
    this.activeSnapshots.clear();
    this.pendingSteers.clear();
  }

  private prepareMessage(input: SendMessageInput) {
    const images = (input.images ?? []).map(({ workspacePath }) =>
      readWorkspaceImage(this.workspaceDir, workspacePath, false).attachment);
    const trimmed = input.content.trim() || (images.length ? "请查看我发送的图片。" : "");
    if (!trimmed) {
      throw new Error("Message content cannot be empty.");
    }

    const session = this.db.getSession(input.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${input.sessionId}`);
    }

    this.db.assertActiveBot(session.botId);
    if (session.kind === "work" && this.db.getState("restore_paused") === "true") {
      throw new Error("Background work sessions are paused after database restore; verify state and resume first.");
    }

    if (session.kind === "work" && this.db.getState("pause_all_background") === "true") {
      throw new Error("Global background pause switch is active; resume background execution in settings first.");
    }

    const localScan = classifyLocalSensitivity([trimmed, ...images.map(({ basename }) => basename)].join("\n"));
    if (localScan.level === "secret")
      throw new EgressBlockedError("Message contains sensitive secret patterns and was rejected before storage.", "secret");
    const autoDetectedRestricted = localScan.level === "restricted";
    const messageDataClass: StoredDataClass =
      input.dataClass === "restricted" || autoDetectedRestricted
        ? "restricted"
        : input.dataClass ?? session.dataClass;
    return { session, images, content: trimmed, dataClass: messageDataClass };
  }

  public steerSession(input: SendMessageInput): SteerHandle {
    if (!this.isSessionActive(input.sessionId)) return { mode: "started", ...this.sendMessage(input) };
    const { session, images, content, dataClass } = this.prepareMessage(input);
    const userMessage = this.db.insertMessage({
      sessionId: session.id, role: "user", content, status: "committed", dataClass,
      metadata: { steered: true, ...(images.length ? { images } : {}) },
    });
    const queue = this.pendingSteers.get(session.id) ?? [];
    queue.push({ message: userMessage, images, allowRestrictedModelEgress: input.allowRestrictedModelEgress });
    this.pendingSteers.set(session.id, queue);
    const snapshot = this.activeSnapshots.get(session.id);
    if (snapshot) snapshot.pendingSteerCount = queue.length;
    this.emit({ type: "message.created", sessionId: session.id, message: userMessage });
    this.emit({ type: "turn.steered", sessionId: session.id, message: userMessage });
    return { mode: "steered", session, userMessage };
  }

  public sendMessage(input: SendMessageInput): TurnHandle {
    const { session, images, content, dataClass } = this.prepareMessage(input);
    const isRestricted = dataClass === "restricted" || session.dataClass === "restricted";

    if (session.title === "新对话" && this.db.listMessages(session.id).length === 0) {
      const nextTitle = deriveSafeTitle(content, session.id, isRestricted);
      this.db.updateSessionTitle(session.id, nextTitle);
      session.title = nextTitle;
    }

    const userMessage = this.db.insertMessage({
      sessionId: session.id,
      role: "user",
      content,
      status: "committed",
      dataClass,
      metadata: images.length ? { images } : undefined,
    });
    this.emit({ type: "message.created", sessionId: session.id, message: userMessage });
    return { session, userMessage, completion: this.queueTurn(session, userMessage, input.allowRestrictedModelEgress) };
  }

  private queueTurn(session: SessionRecord, userMessage: MessageRecord, allowRestrictedModelEgress?: boolean): Promise<TurnResult> {
    if (session.kind === "bot") this.onForegroundActivity?.(false, session);
    const priority: ConcurrencyPriority = session.kind === "bot" ? "foreground" : "background";

    return this.concurrency.runInSession(session.id, priority, () =>
      this.executeTurn({
        session,
        userMessage,
        allowRestrictedModelEgress,
      })
    ).catch((error) => {
      this.toolGateway?.clearTurn(session.id);
      this.onTurnFailed?.(session.id);
      try { this.trialGuard?.recordRuntimeException(error); } catch { /* preserve original error */ }
      throw error;
    });

  }

  private contextHistory(all: MessageRecord[], session: SessionRecord, upToMessageId: string,
    scope: ChannelDataScope, afterIndex: number): ContextMessage[] {
    const telegram = session.channel.startsWith("telegram");
    const cutoff = all.findIndex((msg) => msg.id === upToMessageId);
    const limit = scope === "work_only" ? 1 : this.maxContextMessages;
    const context: ContextMessage[] = [];

    for (let i = cutoff < 0 ? all.length - 1 : cutoff; i > afterIndex && context.length < limit; i -= 1) {
      const msg = all[i]!;
      if (msg.role !== "user" && msg.role !== "assistant") continue;
      if (telegram && msg.dataClass === "restricted" && msg.id !== upToMessageId) continue;
      const hasTrace = msg.role === "assistant" && Boolean(msg.metadata.toolTrace?.length);
      const interrupted = msg.status === "interrupted" && (msg.content.trim().length > 0 || hasTrace);
      if (msg.status !== "committed" && !interrupted) continue;
      context.push({ ...msg, role: msg.role });
    }

    return context.reverse().filter((msg) => scope !== "public_only" || msg.dataClass === "public");
  }

  private spillLargeToolOutput(callId: string, toolName: string, rawOutput: string): string {
    if (
      rawOutput.length <= TOOL_OUTPUT_SPILL_THRESHOLD_CHARS ||
      toolName === "sandbox_bash" ||
      detectInlineSecretPattern([rawOutput])
    ) {
      return rawOutput;
    }
    try {
      const spillsDir = path.join(this.db.dataDir, "tool_spills");
      fs.mkdirSync(spillsDir, { recursive: true });
      const safeId = callId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "spill";
      const filePath = path.join(spillsDir, `${Date.now()}_${safeId}.txt`);
      fs.writeFileSync(filePath, rawOutput, { encoding: "utf8", mode: 0o600 });
      const head = rawOutput.slice(0, 4_000);
      const tail = rawOutput.slice(-1_200);
      return `${head}\n\n[... 已省略中间 ${rawOutput.length - 5_200} 字符；完整输出（共 ${rawOutput.length} 字符）已无损落盘至 ${filePath} ...]\n\n${tail}`;
    } catch {
      return rawOutput;
    }
  }

  private buildConversationItems(
    session: SessionRecord,
    history: ContextMessage[],
    scope: ChannelDataScope,
    telegram: boolean,
    availableTools: ReadonlySet<string>,
    itemMessageIds: Map<ModelConversationItem, string>,
  ): ModelConversationItem[] {
    const traces = history.map((msg) => msg.role === "assistant" ? (msg.metadata.toolTrace ?? []).filter((entry) => {
      const dataClass = entry.dataClass ?? msg.dataClass;
      const resolvedName = this.toolGateway?.resolveToolName(entry.toolName) ?? entry.toolName;
      return (availableTools.has(entry.toolName) || availableTools.has(resolvedName)) && (scope !== "public_only" || dataClass === "public")
        && (!telegram || dataClass !== "restricted");
    }) : []);

    // Monotonic Prompt-Cache-safe tool output clearing watermark:
    // Freeze historical outputs during hot cache (<5m) unless clearable volume crosses a large batch threshold (~10k tokens).
    const traceMsgIndices: number[] = [];
    for (let i = 0; i < traces.length; i += 1) {
      if (traces[i]!.length > 0) traceMsgIndices.push(i);
    }
    let effectiveCutoffIdx = session.toolClearCutoffMessageId
      ? history.findIndex((m) => m.id === session.toolClearCutoffMessageId)
      : -1;
    const eligibleCutoffIdx = traceMsgIndices.length > RECENT_TOOL_TRACE_MESSAGES
      ? traceMsgIndices[traceMsgIndices.length - RECENT_TOOL_TRACE_MESSAGES - 1]!
      : -1;
    if (eligibleCutoffIdx > effectiveCutoffIdx) {
      const lastCallMs = session.lastModelCallAt ? Date.parse(session.lastModelCallAt) : NaN;
      const cacheIsCold = !Number.isFinite(lastCallMs) || (Date.now() - lastCallMs) > PROMPT_CACHE_WARM_WINDOW_MS;
      let clearableChars = 0;
      for (let i = effectiveCutoffIdx + 1; i <= eligibleCutoffIdx; i += 1) {
        for (const entry of traces[i]!) {
          const resolvedName = this.toolGateway?.resolveToolName(entry.toolName) ?? entry.toolName;
          if (EXCLUDE_CLEAR_TOOLS.has(entry.toolName) || EXCLUDE_CLEAR_TOOLS.has(resolvedName)) continue;
          clearableChars += (entry.outputPreview || entry.errorText || "").length;
        }
      }
      if ((cacheIsCold && clearableChars > 0) || clearableChars >= TOOL_CLEAR_HOT_THRESHOLD_CHARS) {
        effectiveCutoffIdx = eligibleCutoffIdx;
        const newCutoffId = history[effectiveCutoffIdx]!.id;
        this.db.updateSessionToolClearState(session.id, { cutoffMessageId: newCutoffId });
      }
    }

    const usedCallIds = new Set<string>();
    const items: ModelConversationItem[] = [];
    for (const [msgIndex, msg] of history.entries()) {
      const start = items.length;
      const entries = traces[msgIndex]!;
      const pastWatermark = msgIndex <= effectiveCutoffIdx;
      for (const [callIndex, entry] of entries.entries()) {
        const callId = reserveToolCallId(`hist_${msg.id}_${callIndex}_${entry.callId}`, usedCallIds);
        const dataClass = entry.dataClass ?? msg.dataClass;
        const resolvedName = this.toolGateway?.resolveToolName(entry.toolName) ?? entry.toolName;
        const clearOutput = pastWatermark && !EXCLUDE_CLEAR_TOOLS.has(entry.toolName) && !EXCLUDE_CLEAR_TOOLS.has(resolvedName);
        const output = clearOutput
          ? `[tool output cleared; status=${entry.status}${entry.errorText ? `; error=${entry.errorText.slice(0, 200)}` : ""}]`
          : (entry.outputPreview || entry.errorText || `[tool status=${entry.status}]`).slice(0, 1_500);
        items.push(
          { type: "function_call", callId, name: entry.toolName, argumentsJson: traceArguments(entry.argumentsJson ?? entry.argsPreview), vendorExtra: entry.vendorExtra, dataClass },
          { type: "function_call_output", callId, output, dataClass },
        );
      }
      if (msg.content !== "") items.push({ type: "message", role: msg.role, content: msg.content, dataClass: msg.dataClass });
      for (let index = start; index < items.length; index += 1) itemMessageIds.set(items[index]!, msg.id);
    }
    return items;
  }

  private async executeTurn(params: {
    session: SessionRecord;
    userMessage: MessageRecord;
    allowRestrictedModelEgress?: boolean;
  }): Promise<TurnResult> {
    const { session, userMessage } = params;
    const startedAt = Date.now();
    const turnStartedIso = new Date(startedAt).toISOString();
    const ctxPerfStart = performance.now();
    const taskKind: TelemetryTaskKind = this.resolveTaskKind
      ? this.resolveTaskKind(session)
      : session.kind === "work"
        ? "work_session"
        : session.channel === "web_sidechat"
          ? "side_chat"
          : session.channel.startsWith("eval")
            ? "eval_lab"
            : "main_chat";
    const traceId = this.telemetry?.newTraceId("turn") ?? null;
    const settings = this.getAutonomySettings?.();
    const harnessMode = settings?.workerHarnessMode ?? "balanced_sandbox";
    try { this.feedback?.analyze(userMessage); } catch { /* feedback never blocks a turn */ }
    const persona = this.personaStore.getActive();
    const roleSlot = session.kind === "work" ? "worker" : "companion";
    const telegram = session.channel.startsWith("telegram");
    const scope = this.gateway.getChannelDataScope(roleSlot);
    const effectiveMaxSteps = session.kind === "work" ? this.maxWorkerToolSteps : this.maxToolSteps;
    let instructions = this.identityStore
      ? this.identityStore.compileSystemInstructions(session.kind === "work"
        ? this.personaStore.compileSystemInstructions(persona, "work") : COMPANION_PROTOCOL_PREFIX, session.kind, session.botId)
      : this.personaStore.compileSystemInstructions(persona, session.kind);
    if (scope === "work_only" || scope === "public_only")
      instructions = instructions.replace(/(?:^|\n)\[USER\.md\][\s\S]*?(?=\n\[|$)/, "");
    const identityHashes = this.identityStore?.getHashes(session.botId) ?? this.readIdentityHashes();
    let recalledMemoryIds: string[] = [];
    const contextDataClasses: StoredDataClass[] = [];
    const turnDynamicContext: string[] = [];

    if (session.kind === "bot" && this.onBeforeBotTurn) {
      try {
        const notice = this.onBeforeBotTurn(session, userMessage.content);
        if (notice) {
          turnDynamicContext.push(notice);
          contextDataClasses.push("personal");
        }
      } catch { /* pre-turn hook never blocks a turn */ }
    }

    // Side Chat anchor context: inject original anchored parent message + immediate neighbors
    if (session.kind === "bot" && session.channel === "web_sidechat" && scope !== "public_only") {
      try {
        const sideRow = this.db.raw.query<{ parent_session_id: string; anchor_message_id: string | null; topic: string }, [string]>(
          "SELECT parent_session_id, anchor_message_id, topic FROM side_chats WHERE session_id = ?"
        ).get(session.id);
        if (sideRow) {
          const anchorLines: string[] = [`旁聊主题：${sideRow.topic}`];
          let anchorClass: StoredDataClass = "personal";
          if (sideRow.anchor_message_id) {
            const parentMsgs = this.db.listMessages(sideRow.parent_session_id).filter((m) => m.status === "committed");
            const idx = parentMsgs.findIndex((m) => m.id === sideRow.anchor_message_id);
            if (idx >= 0) {
              const slice = parentMsgs.slice(Math.max(0, idx - 1), Math.min(parentMsgs.length, idx + 2));
              for (const m of slice) {
                if (telegram && m.dataClass === "restricted") continue;
                if (m.dataClass === "restricted") anchorClass = "restricted";
                const tag = m.id === sideRow.anchor_message_id ? "[锚定消息]" : "[邻近上文]";
                anchorLines.push(`${tag} ${m.role === "user" ? "用户" : "助手"}：${m.content.slice(0, 1200)}`);
              }
            }
          }
          turnDynamicContext.push(`[SIDE CHAT ANCHOR]\n${anchorLines.join("\n")}\n[/SIDE CHAT ANCHOR]`);
          contextDataClasses.push(anchorClass);
        }
      } catch { /* side chat anchor lookup never blocks turn */ }
    }

    // Bound Space context for Workers: inject briefMarkdown, checklist, and statusFields
    if (session.kind === "work" && session.spaceId && this.spaces && scope !== "public_only") {
      try {
        const space = this.spaces.getSpace(session.spaceId, session.botId);
        if (space && (!telegram || space.dataClass !== "restricted")) {
          const checklistLines = space.checklist.slice(0, 20).map((item) => {
            const entry = item as { done?: unknown; label?: unknown };
            return `- [${entry.done ? "x" : " "}] ${String(entry.label ?? "")}`;
          });
          const statusEntries = Object.entries(space.statusFields ?? {}).slice(0, 12).map(([k, v]) => `- ${k}: ${v}`);
          const parts = [
            `[SPACE CONTEXT — ${space.title} (${space.id})]`,
            space.briefMarkdown.trim() ? `简介：\n${space.briefMarkdown.trim().slice(0, 3000)}` : "",
            checklistLines.length ? `清单：\n${checklistLines.join("\n")}` : "",
            statusEntries.length ? `状态字段：\n${statusEntries.join("\n")}` : "",
            `[/SPACE CONTEXT]`,
          ].filter(Boolean);
          turnDynamicContext.push(parts.join("\n"));
          contextDataClasses.push(space.dataClass);
        }
      } catch { /* space context injection never blocks turn */ }
    }

    if (session.kind === "bot" && scope !== "public_only" && settings?.liveWorkMapEnabled !== false) {
      const map = this.buildLiveWorkMap?.(session);
      if (map) {
        turnDynamicContext.push(map);
        contextDataClasses.push("personal");
      }
    }

    // Optional decoupled memory/task_lesson augmentation (never alters security policy)
    if (this.contextAugmenter && scope !== "public_only") {
      const extra = this.contextAugmenter({ session, userQuery: userMessage.content, scope });
      if (extra?.text && (!telegram || extra.dataClass !== "restricted")) {
        turnDynamicContext.push(extra.text);
        recalledMemoryIds = extra.recalledMemoryIds;
        contextDataClasses.push(extra.dataClass);
      }
    }

    const enabledTools = (this.toolGateway?.listDescriptors(false) ?? [])
      .filter((tool) => harnessAllows(tool.name, session.kind, harnessMode) &&
        (scope !== "public_only" || !PRIVATE_SCOPE_TOOLS.has(tool.name)));
    const slimming = session.kind === "bot" && settings?.companionToolSlimming !== false;
    const coreTools = slimming ? enabledTools.filter((tool) => COMPANION_CORE_TOOLS.has(tool.name)) : enabledTools;
    const deferredTools = slimming ? enabledTools.filter((tool) => !COMPANION_CORE_TOOLS.has(tool.name) && tool.name !== TOOL_SEARCH.name) : [];
    const replayableTools = new Set(enabledTools.filter((tool) => tool.effectiveMode !== "deny").map((tool) => tool.name));
    if (slimming) replayableTools.add(TOOL_SEARCH.name);
    const allMessages = this.db.listMessages(session.id);
    const canCompact = this.gateway.retainsModelHistory(session.id, roleSlot);
    const storedCheckpoint = canCompact ? this.db.getSessionCompaction(session.id) : null;
    const currentIndex = allMessages.findIndex(({ id }) => id === userMessage.id);
    const checkpointIndex = storedCheckpoint ? allMessages.findIndex(({ id }) => id === storedCheckpoint.cutoffMessageId) : -1;
    let checkpoint = storedCheckpoint && checkpointIndex >= 0 && checkpointIndex < currentIndex &&
      (scope !== "public_only" || storedCheckpoint.dataClass === "public") &&
      (!telegram || storedCheckpoint.dataClass !== "restricted") ? storedCheckpoint : null;
    const includedStart = checkpoint ? checkpointIndex : -1;
    const history = this.contextHistory(allMessages, session, userMessage.id, scope, includedStart);
    const itemMessageIds = new Map<ModelConversationItem, string>();
    const items = this.buildConversationItems(session, history, scope, telegram, replayableTools, itemMessageIds);
    const imageAttachments = new Map(history.filter((msg) => msg.role === "user" && msg.metadata.images?.length)
      .map((msg) => [msg.id, msg.metadata.images!]));
    const currentItem = items.find((item) => itemMessageIds.get(item) === userMessage.id);
    if (currentItem?.type === "message") {
      currentItem.content = withTurnContext(currentItem.content, turnDynamicContext.join("\n\n"));
      currentItem.dataClass = resolveEffectiveDataClass([currentItem.dataClass, ...contextDataClasses]);
    }
    if (checkpoint) items.unshift(checkpointItem(checkpoint.summaryText, checkpoint.dataClass));
    const historicalCalls = items.filter((item) => item.type === "function_call");
    const referencedTools = new Set(historicalCalls.map((item) => item.name));
    const usedCallIds = new Set(historicalCalls.map((item) => item.callId));

    const contextClasses = [userMessage.dataClass, ...contextDataClasses];
    let responseDataClass: StoredDataClass = contextClasses.includes("restricted")
      ? "restricted"
      : contextClasses.includes("personal")
        ? "personal"
        : "public";

    const providerInfo = this.gateway.getSessionProviderInfo(session.id, roleSlot);
    const contextWindow = this.contextWindowTokens ?? resolveContextWindow(providerInfo.model);
    let assistantMessage = this.db.insertMessage({
      sessionId: session.id,
      role: "assistant",
      content: "",
      status: "streaming",
      dataClass: responseDataClass,
      metadata: {
        provider: providerInfo.name,
        model: providerInfo.model,
        isMock: providerInfo.isMock,
        personaVersion: session.kind === "bot" ? persona.version : null,
        traceId,
        taskKind,
      },
    });
    const controller = new AbortController();
    const snapshot: ActiveTurnSnapshot = { messageId: assistantMessage.id, tools: [], reasoningSummary: "", pendingSteerCount: 0 };
    this.activeControllers.set(session.id, controller);
    this.activeSnapshots.set(session.id, snapshot);
    this.emit({ type: "message.created", sessionId: session.id, message: assistantMessage });
    if (this.telemetry && traceId) {
      try {
        this.telemetry.recordSpan({
          traceId,
          taskKind,
          spanKind: "context_assemble",
          name: "context.assemble",
          sessionId: session.id,
          messageId: assistantMessage.id,
          roleSlot: session.kind === "work" ? "worker" : "companion",
          status: "completed",
          durationMs: Math.max(0, Math.round(performance.now() - ctxPerfStart)),
          startedAt: turnStartedIso,
          endedAt: new Date().toISOString(),
          attributes: {
            recalledMemoryCount: recalledMemoryIds.length,
            contextMessageCount: history.length + Number(Boolean(checkpoint)),
            scope,
            harnessMode,
          },
        });
      } catch {
        // telemetry never blocks a turn
      }
    }

    const unlockedDeferredTools = new Set<string>();
    const executedTools: ToolExecutionRecord[] = [];
    const turnApprovals: ApprovalRequestRecord[] = [];
    const turnToolTrace: PersistedToolTraceEntry[] = [];
    let accumulated = "";
    let reasoningAccumulated = "";
    let imagesDisabled = false;
    let reasoningDisabled = false;
    let allowRestrictedModelEgress = params.allowRestrictedModelEgress;
    let hasRestrictedSteers = false;
    const restrictsOriginalContext = contextClasses.includes("restricted") || items.some((item) => item.dataClass === "restricted");
    const reasoningSummary = (): string | undefined => {
      const trimmed = reasoningAccumulated.trim();
      return classifyLocalSensitivity(trimmed).level === "secret" ? "[redacted secret]" : trimmed.slice(0, 6_000) || undefined;
    };
    let lastFlushAt = Date.now();
    const aggregateUsage: ModelUsage = {
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
    let lastResponseId: string | null = null;
    let stepsExecuted = 0;
    let compaction: CompactionEvent | undefined;
    const rwLock = new ToolRwLock();

    const drainSteers = (stepText?: string): boolean => {
      const queue = this.pendingSteers.get(session.id);
      if (!queue?.length) return false;
      this.pendingSteers.delete(session.id);
      snapshot.pendingSteerCount = 0;
      if (stepText) items.push({ type: "message", role: "assistant", content: stepText, dataClass: responseDataClass });
      const steerMessageIds = queue.map(({ message, images, allowRestrictedModelEgress: allowed }) => {
        const item: ModelConversationItem = { type: "message", role: "user", content: message.content, dataClass: message.dataClass };
        items.push(item);
        itemMessageIds.set(item, message.id);
        if (images.length) imageAttachments.set(message.id, images);
        contextDataClasses.push(message.dataClass);
        responseDataClass = resolveEffectiveDataClass([responseDataClass, message.dataClass]) as StoredDataClass;
        if (message.dataClass === "restricted") {
          const alreadyRestricted = restrictsOriginalContext || hasRestrictedSteers ||
            items.some((entry) => entry !== item && entry.dataClass === "restricted");
          allowRestrictedModelEgress = allowed === true && (!alreadyRestricted || allowRestrictedModelEgress === true);
          hasRestrictedSteers = true;
        }
        return message.id;
      });
      assistantMessage = this.db.updateMessage(assistantMessage.id, { dataClass: responseDataClass });
      this.emit({ type: "turn.steer_applied", sessionId: session.id, messageId: assistantMessage.id, steerMessageIds });
      if (this.telemetry && traceId) {
        try {
          this.telemetry.recordSpan({ traceId, taskKind, spanKind: "other", name: "steer.applied",
            sessionId: session.id, messageId: assistantMessage.id, roleSlot, status: "completed",
            attributes: { steerMessageIds } });
        } catch { /* Telemetry does not block the turn. */ }
      }
      return true;
    };

    const prepareWireItems = () => {
      const imageItems = items.filter((item) => item.type === "message" && imageAttachments.has(itemMessageIds.get(item)!));
      const recent = new Set(imageItems.slice(-3));
      return items.map((item): ModelConversationItem => {
        if (item.type !== "message") return item;
        const attachments = imageAttachments.get(itemMessageIds.get(item)!);
        if (!attachments?.length) return item;
        const names = attachments.map(({ basename }) => basename).join(", ");
        if (!recent.has(item)) return { ...item, content: `${item.content}\n[历史图片已省略: ${names}]` };
        if (imagesDisabled) return { ...item, content: `${item.content}\n[当前模型不支持图片输入，已移除附带图片: ${names}]` };
        const images = materializeWireImages(this.workspaceDir, attachments);
        return images.length ? { ...item, images } : { ...item, content: `${item.content}\n[图片文件不可用: ${names}]` };
      });
    };

    const compact = async (request: ModelStreamRequest, trigger: CompactionEvent["trigger"], keepRecentTokens: number) => {
      if (!canCompact && session.kind !== "work") return false;
      const result = await compactConversation({
        db: this.db, gateway: this.gateway, telemetry: this.telemetry, items, itemMessageIds,
        currentUserId: userMessage.id, request, checkpoint, keepRecentTokens, trigger,
        canPersist: (cutoffId) => {
          if (storedCheckpoint && includedStart < 0) return false;
          const cutoff = allMessages.findIndex(({ id }) => id === cutoffId);
          if (scope !== "public_only" && !telegram) return true;
          const visible = (dataClass: StoredDataClass) =>
            (scope !== "public_only" || dataClass === "public") && (!telegram || dataClass !== "restricted");
          return allMessages.slice(includedStart + 1, cutoff + 1).every((msg) =>
            visible(msg.dataClass) && (msg.metadata.toolTrace ?? []).every((entry) => visible(entry.dataClass ?? msg.dataClass)));
        },
      });
      if (!result) return false;
      checkpoint = result.checkpoint;
      compaction = result.event;
      return true;
    };

    try {
      if (session.kind === "work" && harnessMode !== "legacy_tools" && this.sandboxWorkspace) {
        try {
          const ctx = this.sandboxWorkspace.resolveContext(session.spaceId, session.botId);
          const visiblePath = (file: string) => scope === "public_only" ? "(available through tools)" : JSON.stringify(file);
          if (scope !== "public_only") contextDataClasses.push("personal");
          instructions += `\n\n[SANDBOX RUNTIME]
Harness: ${harnessMode}. Writable sandbox directory: ${visiblePath(ctx.workDir)}.
Bound repository: ${ctx.boundRepoPath ? visiblePath(ctx.boundRepoPath) : "none"}; sandboxMode: ${ctx.mode}.
Shell starts in ${visiblePath(ctx.cwd)}. Network access: ${ctx.allowNetwork ? "enabled by this Space" : "disabled"}.
Use sandbox_bash for commands inside the workspace. In read-only mode, keep generated files in the writable scratch directory.
In isolated_copy mode, sandbox_propose_diff submits changes for host-side review and application; a proposal does not write to the bound repository.
[/SANDBOX RUNTIME]`;
        } catch {
          instructions += `\n\n[SANDBOX RUNTIME]\nHarness: ${harnessMode}. Sandbox workspace initialization failed. Sandbox tools may report the configuration error.\n[/SANDBOX RUNTIME]`;
        }
      }
      if (session.kind === "work" && session.taskSpecJson) {
        try {
          const parsedSpec = JSON.parse(session.taskSpecJson) as { profile?: string };
          if (parsedSpec.profile === "coding") {
            instructions += `\n\n[CODING WORKER PROFILE]\nThis is a coding-focused Work Session. Inspect the relevant files first, make minimal and well-scoped changes, run tests or build checks to verify your changes, and use sandbox_propose_diff to submit clean diffs when modifying an isolated repository.\n[/CODING WORKER PROFILE]`;
          }
        } catch { /* ignore invalid spec json */ }
      }
      for (let step = 0; step < effectiveMaxSteps; step += 1) {
        if (controller.signal.aborted) {
          throw new DOMException("Turn aborted", "AbortError");
        }

        let stepText = "";
        let pendingCalls: ModelToolCall[] = [];

        const visibleTools = slimming ? [...coreTools, TOOL_SEARCH,
          ...deferredTools.filter((tool) => unlockedDeferredTools.has(tool.name) || referencedTools.has(tool.name))] : coreTools;
        stepsExecuted = step + 1;
        const request: ModelStreamRequest = {
          sessionId: session.id,
          messageId: assistantMessage.id,
          identityHashes,
          roleSlot,
          taskKind,
          traceId: traceId ?? undefined,
          stepIndex: step + 1,
          recalledMemoryIds,
          contextDataClasses,
          instructions,
          messages: [],
          queryPreview: userMessage.content,
          items,
          tools: visibleTools.length > 0 ? visibleTools : undefined,
          maxOutputTokens: this.maxOutputTokens,
          allowRestrictedModelEgress,
          metadata: { trustedConversation: this.trustedConversationEgress && scope === "full_trust" && session.kind === "bot" },
          signal: controller.signal,
        };
        const estimatedTokens = estimateTokens(instructions) + estimateTokens(visibleTools) + estimateTokens(items);
        if (estimatedTokens > contextWindow - this.compactionReserveTokens) {
          await compact(request, "threshold", Math.min(this.compactionKeepRecentTokens,
            Math.max(0, contextWindow - this.compactionReserveTokens - estimateTokens(instructions) - estimateTokens(visibleTools))));
        }

        let emittedOutput = false;
        let compactedOverflow = false;
        for (;;) {
          const wireItems = prepareWireItems();
          request.items = wireItems;
          const currentTurnItemStart = currentItem ? items.indexOf(currentItem) : -1;
          request.currentTurnItemStart = currentTurnItemStart >= 0 ? currentTurnItemStart : undefined;
          request.messages = modelMessagesFromItems(wireItems);
          if (reasoningDisabled) {
            request.reasoningEffort = "off";
            request.reasoningSummary = false;
            request.omitReasoningParameters = true;
          }
          request.metadata = { ...request.metadata, compaction };
          try {
            for await (const chunk of this.gateway.streamModel(request)) {
              emittedOutput ||= chunk.type === "tool_call" || chunk.type === "completed" || Boolean(chunk.text);

              if (chunk.type === "reasoning_delta") {
                if (!chunk.text) continue;
                const previousSummary = snapshot.reasoningSummary;
                reasoningAccumulated += chunk.text;
                snapshot.reasoningSummary = reasoningSummary() ?? "";
                if (snapshot.reasoningSummary !== "[redacted secret]" || previousSummary !== snapshot.reasoningSummary) {
                  const delta = snapshot.reasoningSummary === "[redacted secret]" ? snapshot.reasoningSummary : chunk.text;
                  this.emit({ type: "message.reasoning_delta", sessionId: session.id, messageId: assistantMessage.id, delta });
                }
              } else if (chunk.type === "delta") {
                stepText += chunk.text;
                accumulated += chunk.text;
                this.emit({
                  type: "message.delta",
                  sessionId: session.id,
                  messageId: assistantMessage.id,
                  delta: chunk.text,
                });

                const now = Date.now();
                if (now - lastFlushAt >= STREAM_FLUSH_INTERVAL_MS) {
                  assistantMessage = this.db.updateMessage(assistantMessage.id, { content: accumulated });
                  lastFlushAt = now;
                }
              } else if (chunk.type === "completed") {
                if (!stepText && chunk.text) {
                  stepText = chunk.text;
                  accumulated += chunk.text;
                }
                if (chunk.toolCalls?.length) pendingCalls = chunk.toolCalls;
                aggregateUsage.inputTokens += chunk.usage.inputTokens;
                aggregateUsage.cachedTokens += chunk.usage.cachedTokens;
                aggregateUsage.outputTokens += chunk.usage.outputTokens;
                aggregateUsage.estimatedCostUsd = Number(
                  (aggregateUsage.estimatedCostUsd + chunk.usage.estimatedCostUsd).toFixed(6)
                );
                if (chunk.responseId) lastResponseId = chunk.responseId;
              }
            }
            controller.signal.throwIfAborted();
            break;
          } catch (error) {
            if (emittedOutput || controller.signal.aborted) throw error;
            if (!imagesDisabled && request.messages.some((message) => message.images?.length) && isImageInputRejectionError(error)) {
              imagesDisabled = true;
              this.db.appendAuditEvent({ eventType: "runtime.images_stripped_fallback", sessionId: session.id,
                actor: "agent", dataClass: responseDataClass, payload: { messageId: assistantMessage.id, stepIndex: step + 1 } });
              continue;
            }
            if (!reasoningDisabled && providerInfo.reasoningEffort !== undefined && isReasoningRejection(error)) {
              reasoningDisabled = true;
              this.db.appendAuditEvent({ eventType: "runtime.reasoning_effort_fallback", sessionId: session.id,
                actor: "agent", dataClass: responseDataClass, payload: { messageId: assistantMessage.id, stepIndex: step + 1 } });
              continue;
            }
            if (compactedOverflow || !isContextOverflowError(error) ||
              !await compact(request, "overflow", Math.max(512, Math.floor(this.compactionKeepRecentTokens / 2)))) throw error;
            compactedOverflow = true;
          }
        }

        if (pendingCalls.length === 0 || (!this.toolGateway && !slimming)) {
          if (step + 1 < effectiveMaxSteps && drainSteers(stepText)) continue;
          break;
        }

        let hitApprovalGate = false;
        const initialExecutionCount = executedTools.length;
        const stepCalls: ToolCallItem[] = [];
        const stepOutputs: ToolOutputItem[] = [];
        const admissions: Array<{ toolName: string; admission: ToolAdmission }> = [];
        const batchFailure: { error?: unknown; failed: boolean } = { failed: false };
        const results = await Promise.all(pendingCalls.map((call) => {
          if (!this.toolGateway && (!slimming || call.name !== TOOL_SEARCH.name)) return null;
          const callId = reserveToolCallId(call.callId, usedCallIds);
          const resolvedName = this.toolGateway?.resolveToolName(call.name) ?? call.name;
          const descriptor = this.toolGateway?.getDescriptor(resolvedName) ?? null;
          const permission = descriptor && this.toolGateway?.policy.resolveEffectivePermission(descriptor).mode;
          // Scoped handlers can escalate to single approval when invoked.
          const admission: ToolAdmission = permission !== "scoped" && canRunToolInParallel(resolvedName, descriptor, permission ?? undefined)
            ? "parallel" : "exclusive";
          const run = async (): Promise<ToolBatchResult | null> => {
            if (controller.signal.aborted || batchFailure.failed) return null;
            const toolPerf = performance.now();
            const toolStartedIso = new Date().toISOString();
            const parsedArgs = parseToolArguments(call.argumentsJson) ?? {};
            const argumentsJson = JSON.stringify(parsedArgs);
            const traceVendorExtra = call.vendorExtra && !detectInlineSecretPattern([JSON.stringify(call.vendorExtra)])
              ? call.vendorExtra : undefined;
            const callItem: ToolCallItem = { ...call, type: "function_call", callId, argumentsJson, dataClass: responseDataClass };
            const result: ToolBatchResult = { call: callItem, admission };
            const activity = { sessionId: session.id, messageId: assistantMessage.id,
              callId: call.callId, toolName: call.name };
            const traceCall = { callId: call.callId, toolName: call.name, argsPreview: toolTracePreview(argumentsJson, 240),
              argumentsJson: traceArguments(argumentsJson), vendorExtra: traceVendorExtra, admission };
            const setOutput = (output: string) => {
              result.output = { type: "function_call_output", callId, output, dataClass: callItem.dataClass };
            };

            try {
              const scopeBlocked = scope === "public_only" && (PRIVATE_SCOPE_TOOLS.has(call.name) || PRIVATE_SCOPE_TOOLS.has(resolvedName));
              if (scopeBlocked || !harnessAllows(resolvedName, session.kind, harnessMode)) {
                setOutput(scopeBlocked ? "Tool unavailable in public-only scope." : "Tool unavailable in this session harness.");
                result.unavailable = true;
                return result;
              }
              if (slimming && call.name === TOOL_SEARCH.name) {
                this.emit({ type: "tool.started", ...activity, summary: summarizeToolStart(call.name, parsedArgs) });
                const searchPerf = performance.now();
                const searchStartedIso = new Date().toISOString();
                const validation = validateToolArgs(TOOL_SEARCH.parameters, parsedArgs);
                const query = typeof parsedArgs.query === "string" ? parsedArgs.query.trim().toLowerCase() : "";
                const matches = query
                  ? deferredTools.filter((tool) => tool.name.toLowerCase().includes(query) || tool.description.toLowerCase().includes(query))
                  : deferredTools;
                const unlocked = matches.slice(0, 8).map(({ name, description }) => ({ name, description }));
                if (validation.ok) for (const { name } of unlocked) unlockedDeferredTools.add(name);
                const status = validation.ok ? "completed" : "failed";
                const errorText = validation.ok ? undefined : validation.errors.join(" ");
                const remainingNames = matches.slice(8).map((tool) => tool.name);
                const output = JSON.stringify(validation.ok ? {
                  unlocked,
                  totalDeferred: deferredTools.length,
                  ...(remainingNames.length ? { available: remainingNames, truncated: true } : {}),
                } : { error: errorText });
                setOutput(output);
                result.trace = { ...traceCall, status, dataClass: responseDataClass, outputPreview: toolTracePreview(output, 1_500),
                  errorText: errorText && toolTracePreview(errorText, 400) };
                this.emit({ type: "tool.completed", ...activity, status,
                  detail: errorText ?? `已找到 ${unlocked.length} 个扩展工具` });
                if (this.telemetry && traceId) {
                  try {
                    this.telemetry.recordSpan({
                      traceId,
                      taskKind,
                      spanKind: "tool_search",
                      name: "tool.tool_search",
                      sessionId: session.id,
                      messageId: assistantMessage.id,
                      status: validation.ok ? "completed" : "failed",
                      durationMs: Math.max(0, Math.round(performance.now() - searchPerf)),
                      startedAt: searchStartedIso,
                      endedAt: new Date().toISOString(),
                      attributes: { queryLen: query.length, unlockedCount: unlocked.length, stepIndex: step + 1 },
                    });
                  } catch { /* ignore */ }
                }
                return result;
              }

              if (!this.toolGateway) return null;
              if (replayableTools.has(call.name)) referencedTools.add(call.name);
              this.emit({ type: "tool.started", ...activity, summary: summarizeToolStart(call.name, parsedArgs) });
              const outcome = await this.toolGateway.invoke(call.name, parsedArgs, {
                sessionId: session.id,
                messageId: assistantMessage.id,
                channel: session.channel,
                contextDataClasses: [userMessage.dataClass, ...contextDataClasses],
                channelDataScope: scope,
              });
              const execution = outcome.execution;
              result.execution = execution;
              result.approval = outcome.approval;
              const traceDataClass = resolveEffectiveDataClass([responseDataClass, execution.dataClass]) as StoredDataClass;
              result.trace = { ...traceCall, status: execution.status, dataClass: traceDataClass,
                outputPreview: toolTracePreview(outcome.outputText, 1_500),
                errorText: execution.errorText ? toolTracePreview(execution.errorText, 400) : undefined,
                approvalId: outcome.approval?.id };
              this.emit({ type: "tool.completed", ...activity, status: execution.status,
                detail: execution.errorText ?? commandDetail(execution) ?? outcome.approval?.title, approval: outcome.approval });

              const hideOutput = scope === "public_only" && traceDataClass !== "public";
              if (!hideOutput) callItem.dataClass = traceDataClass;
              const modelOutput = hideOutput
                ? "Tool result unavailable in public-only scope."
                : this.spillLargeToolOutput(callId, resolvedName, outcome.outputText);
              setOutput(modelOutput);
              return result;
            } catch (error) {
              if (!batchFailure.failed) Object.assign(batchFailure, { error, failed: true });
              const detail = formatHonestError(error);
              result.trace = { ...traceCall, status: "failed", dataClass: responseDataClass, errorText: toolTracePreview(detail, 400) };
              this.emit({ type: "tool.completed", ...activity, status: "failed", detail });
              return result;
            } finally {
              if (this.telemetry && traceId) {
                try {
                  const status = result.unavailable ? "rejected" : result.trace?.status;
                  this.telemetry.recordSpan({
                    traceId, taskKind, spanKind: "tool_call", name: "tool." + call.name,
                    sessionId: session.id, messageId: assistantMessage.id, roleSlot,
                    status: status === "completed" ? "completed" : status === "awaiting_approval" ? "awaiting_approval"
                      : status === "rejected" ? "blocked" : "failed",
                    durationMs: Math.max(0, Math.round(performance.now() - toolPerf)),
                    startedAt: toolStartedIso, endedAt: new Date().toISOString(),
                    attributes: { toolName: call.name, sideEffect: descriptor?.sideEffect ?? false,
                      permissionMode: result.execution?.permissionMode, approvalGated: Boolean(result.approval),
                      stepIndex: step + 1, admission },
                  });
                } catch { /* Telemetry does not block the turn. */ }
              }
            }
          };
          return admission === "parallel" ? rwLock.runShared(run) : rwLock.runExclusive(run);
        }));

        for (const result of results) {
          if (!result) continue;
          const { call, output, trace, execution, approval, admission } = result;
          stepCalls.push(call);
          if (output) stepOutputs.push(output);
          if (trace) turnToolTrace.push(trace);
          if (execution) executedTools.push(execution);
          if (approval) {
            turnApprovals.push(approval);
            this.emit({ type: "inbox.updated", approvalId: approval.id, botId: session.botId });
            hitApprovalGate = true;
          }
          admissions.push({ toolName: call.name, admission });
          this.db.appendAuditEvent({ eventType: "tool.admitted", sessionId: session.id, actor: "agent",
            dataClass: "public", payload: { messageId: assistantMessage.id, stepIndex: step + 1,
              toolName: call.name, admission } });
        }
        this.db.mergeTurnTraceStepMetadata(assistantMessage.id, step + 1, { toolAdmissions: admissions });
        if (batchFailure.failed) throw batchFailure.error;
        controller.signal.throwIfAborted();

        items.push(...stepCalls, ...stepOutputs);
        const lastItem = items.at(-1);
        if (settings?.sandboxMeterEnabled !== false && executedTools.length > initialExecutionCount &&
          lastItem?.type === "function_call_output" && pendingCalls.at(-1)?.name !== TOOL_SEARCH.name) {
          const { inputTokens, cachedTokens, outputTokens, estimatedCostUsd } = aggregateUsage;
          const cachedPct = inputTokens ? Math.round(100 * cachedTokens / inputTokens) : 0;
          const budget = this.getBudgetSummary?.();
          const budgetPart = budget ? ` | daily left $${budget.remainingUsd.toFixed(2)}` : "";
          const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
          lastItem.output += `\n[meter] step ${step + 1}/${effectiveMaxSteps} | in ${inputTokens} (cached ${cachedPct}%) out ${outputTokens} | cost $${estimatedCostUsd.toFixed(4)}${budgetPart} | ${elapsedSec}s`;
        }

        if (step + 1 < effectiveMaxSteps) drainSteers();
      }

      this.db.updateSessionToolClearState(session.id, { lastModelCallAt: new Date().toISOString() });
      const factCard = buildToolFactCard(executedTools);
      assistantMessage = this.db.updateMessage(assistantMessage.id, {
        content: accumulated || (factCard
          ? factCard.pendingCount > 0
            ? "有需要你确认的操作，批完我马上接着处理。"
            : factCard.failedCount > 0
              ? `刚才有 ${factCard.failedCount} 步工具执行失败了，你可以看下报错详情，或者告诉我怎么调整。`
              : "这几步操作已经跑完了。"
          : ""),
        status: "committed",
        metadata: {
          usage: aggregateUsage,
          responseId: lastResponseId,
          factCard: factCard ?? null,
          toolExecutionIds: executedTools.map((e) => e.id),
          inlineApprovals: turnApprovals,
          toolTrace: turnToolTrace.length ? turnToolTrace : undefined,
          reasoningSummary: reasoningSummary(),
          traceId,
          taskKind,
        },
      });
      if (this.telemetry && traceId) {
        try {
          this.telemetry.recordSpan({
            traceId,
            taskKind,
            spanKind: "turn",
            name: `${taskKind}.turn`,
            sessionId: session.id,
            messageId: assistantMessage.id,
            roleSlot: session.kind === "work" ? "worker" : "companion",
            provider: providerInfo.name,
            model: providerInfo.model,
            status: "completed",
            inputTokens: aggregateUsage.inputTokens,
            cachedTokens: aggregateUsage.cachedTokens,
            outputTokens: aggregateUsage.outputTokens,
            costUsd: aggregateUsage.estimatedCostUsd,
            durationMs: Math.max(0, Date.now() - startedAt),
            startedAt: turnStartedIso,
            endedAt: new Date().toISOString(),
            attributes: { steps: stepsExecuted, toolCount: executedTools.length, channel: session.channel },
          });
        } catch { /* ignore */ }
      }

      this.emit({
        type: "message.completed",
        sessionId: session.id,
        message: assistantMessage,
        usage: aggregateUsage,
      });

      if (this.onTurnCompleted) {
        try {
          this.onTurnCompleted({
            session,
            userMessage,
            assistantMessage,
            toolExecutions: executedTools,
          });
        } catch {
          // Post-turn hooks must never fail the committed turn
        }
      }
      this.trialGuard?.recordRuntimeSuccess();
      if (session.kind === "bot") this.onForegroundActivity?.(true, session);

      return {
        assistantMessage,
        toolExecutions: executedTools,
        factCard,
        usage: aggregateUsage,
        aborted: false,
      };
    } catch (err) {
      const isAbort = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
      const factCard = buildToolFactCard(executedTools);
      if (isAbort) {
        assistantMessage = this.db.updateMessage(assistantMessage.id, {
          content: accumulated,
          status: "interrupted",
          metadata: {
            interruptedReason: "user_aborted",
            partialChars: accumulated.length,
            inlineApprovals: turnApprovals,
            toolTrace: turnToolTrace.length ? turnToolTrace : undefined,
            reasoningSummary: reasoningSummary(),
            factCard: factCard ?? null,
            traceId,
            taskKind,
          },
        });
        if (this.telemetry && traceId) {
          try {
            this.telemetry.recordSpan({
              traceId,
              taskKind,
              spanKind: "turn",
              name: `${taskKind}.turn`,
              sessionId: session.id,
              messageId: assistantMessage.id,
              status: "aborted",
              inputTokens: aggregateUsage.inputTokens,
              cachedTokens: aggregateUsage.cachedTokens,
              outputTokens: aggregateUsage.outputTokens,
              costUsd: aggregateUsage.estimatedCostUsd,
              durationMs: Math.max(0, Date.now() - startedAt),
              startedAt: turnStartedIso,
              endedAt: new Date().toISOString(),
              attributes: { steps: stepsExecuted, toolCount: executedTools.length, reason: "user_aborted" },
            });
          } catch { /* ignore */ }
        }
        this.emit({
          type: "message.interrupted",
          sessionId: session.id,
          message: assistantMessage,
          reason: "user_aborted",
        });
        return { assistantMessage, toolExecutions: executedTools, factCard, aborted: true };
      }

      const errorText = formatHonestError(err);
      if (!(err instanceof EgressBlockedError) && !(err instanceof BudgetExceededError))
        try { this.trialGuard?.recordRuntimeException(err); } catch { /* report the original turn error */ }
      assistantMessage = this.db.updateMessage(assistantMessage.id, {
        content: accumulated ? `${accumulated}\n\n[错误] ${errorText}` : `[错误] ${errorText}`,
        status: "error",
        metadata: {
          systemError: true,
          partialContent: accumulated || null,
          errorCode:
            err instanceof EgressBlockedError
              ? err.code
              : err instanceof BudgetExceededError
                ? err.code
                : "MODEL_ERROR",
          errorMessage: errorText,
          inlineApprovals: turnApprovals,
          toolTrace: turnToolTrace.length ? turnToolTrace : undefined,
          reasoningSummary: reasoningSummary(),
          factCard: factCard ?? null,
          traceId,
          taskKind,
        },
      });
      if (this.telemetry && traceId) {
        try {
          this.telemetry.recordSpan({
            traceId,
            taskKind,
            spanKind: "turn",
            name: `${taskKind}.turn`,
            sessionId: session.id,
            messageId: assistantMessage.id,
            status: "failed",
            inputTokens: aggregateUsage.inputTokens,
            cachedTokens: aggregateUsage.cachedTokens,
            outputTokens: aggregateUsage.outputTokens,
            costUsd: aggregateUsage.estimatedCostUsd,
            durationMs: Math.max(0, Date.now() - startedAt),
            startedAt: turnStartedIso,
            endedAt: new Date().toISOString(),
            attributes: {
              steps: stepsExecuted,
              toolCount: executedTools.length,
              errorCode: err instanceof EgressBlockedError ? err.code : err instanceof BudgetExceededError ? err.code : "MODEL_ERROR",
            },
          });
        } catch { /* ignore */ }
      }
      this.emit({
        type: "message.error",
        sessionId: session.id,
        message: assistantMessage,
        error: errorText,
      });
      return { assistantMessage, toolExecutions: executedTools, factCard, aborted: false, error: errorText };
    } finally {
      this.toolGateway?.clearTurn(session.id, assistantMessage.id);
      if (assistantMessage.status !== "committed") this.toolGateway?.clearTurn(session.id);
      if (assistantMessage.status !== "committed") this.onTurnFailed?.(session.id);
      if (this.activeControllers.get(session.id) === controller) {
        this.activeControllers.delete(session.id);
        this.activeSnapshots.delete(session.id);
        const lateSteers = this.pendingSteers.get(session.id);
        this.pendingSteers.delete(session.id);
        if (assistantMessage.status === "committed" && !controller.signal.aborted && lateSteers) {
          for (const { message, allowRestrictedModelEgress: allowed } of lateSteers)
            this.queueTurn(session, message, allowed).catch(() => undefined);
        }
      }
    }
  }

  private readIdentityHashes(): Record<string, string> {
    const hashes: Record<string, string> = {};
    const identityDir = path.join(this.db.dataDir, "identity");
    for (const name of ["SOUL.md", "STYLE.md", "USER.md", "AGENTS.md"]) {
      const filename = path.join(identityDir, name);
      try {
        const stat = fs.lstatSync(filename);
        if (stat.isFile()) hashes[name] = createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
      } catch {
        // Step 0 can run before the Step 1 identity files have been seeded.
      }
    }
    return hashes;
  }
}

function formatHonestError(err: unknown): string {
  if (err instanceof EgressBlockedError) {
    return `数据出站拦截：${err.message}`;
  }
  if (err instanceof BudgetExceededError) {
    return `预算上限拦截：${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}
