import { BudgetExceededError } from "../kernel/budget.ts";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifyLocalSensitivity } from "../kernel/classifier.ts";
import type { KernelDatabase } from "../kernel/db.ts";
import { EgressBlockedError, type KernelGateway } from "../kernel/gateway.ts";
import type { KernelToolGateway } from "../kernel/tool_gateway.ts";
import type {
  MessageRecord,
  ModelConversationItem,
  ModelInputMessage,
  ModelToolCall,
  ModelUsage,
  RuntimeEvent,
  SessionRecord,
  StoredDataClass,
  StructuredFactCard,
  ToolExecutionRecord,
} from "../types.ts";
import { INVARIABLE_EXECUTION_PROTOCOL, type PersonaStore } from "./persona.ts";
import type { IdentityStore } from "./identity.ts";
import { type ConcurrencyPriority, type ConcurrencyStats, SessionConcurrencyController } from "./scheduler_lock.ts";
import type { FeedbackAnalyzer } from "./feedback.ts";
import type { TrialGuard } from "../kernel/trial_guard.ts";

export interface RuntimeOptions {
  db: KernelDatabase;
  gateway: KernelGateway;
  personaStore: PersonaStore;
  identityStore?: IdentityStore;
  toolGateway?: KernelToolGateway;
  maxConcurrentSessions?: number;
  maxOutputTokens?: number;
  maxContextMessages?: number;
  maxToolSteps?: number;
  feedback?: FeedbackAnalyzer;
  trialGuard?: TrialGuard;
  trustedConversationEgress?: boolean;
  onForegroundActivity?: (completed: boolean) => void;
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
  dataClass?: StoredDataClass;
  allowRestrictedModelEgress?: boolean;
}

export interface TurnHandle {
  session: SessionRecord;
  userMessage: MessageRecord;
  completion: Promise<TurnResult>;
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

const STREAM_FLUSH_INTERVAL_MS = 150;
export const EXECUTION_PROTOCOL_PREFIX = INVARIABLE_EXECUTION_PROTOCOL;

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
      detail: ex.errorText ?? undefined,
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
 * - Multi-step sequential tool calling via `KernelToolGateway` + system-rendered `StructuredFactCard`.
 * - Streaming persistence (`streaming` -> `committed` | `interrupted` | `error`).
 */
export class AssistantRuntime {
  private readonly db: KernelDatabase;
  private readonly gateway: KernelGateway;
  private readonly personaStore: PersonaStore;
  private readonly identityStore?: IdentityStore;
  private readonly toolGateway?: KernelToolGateway;
  private readonly concurrency: SessionConcurrencyController;
  private readonly maxOutputTokens: number;
  private readonly maxContextMessages: number;
  private readonly maxToolSteps: number;
  private readonly contextAugmenter?: RuntimeOptions["contextAugmenter"];
  private readonly onTurnCompleted?: RuntimeOptions["onTurnCompleted"];
  private readonly feedback?: FeedbackAnalyzer;
  private readonly trialGuard?: TrialGuard;
  private readonly trustedConversationEgress: boolean;
  private readonly onForegroundActivity?: RuntimeOptions["onForegroundActivity"];
  private readonly onTurnFailed?: RuntimeOptions["onTurnFailed"];
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<EventListener>();

  constructor(options: RuntimeOptions) {
    this.db = options.db;
    this.gateway = options.gateway;
    this.personaStore = options.personaStore;
    this.identityStore = options.identityStore;
    this.toolGateway = options.toolGateway;
    this.concurrency = new SessionConcurrencyController(options.maxConcurrentSessions ?? 3);
    this.maxOutputTokens = options.maxOutputTokens ?? 2048;
    this.maxContextMessages = options.maxContextMessages ?? 30;
    this.maxToolSteps = Math.max(1, options.maxToolSteps ?? 8);
    this.contextAugmenter = options.contextAugmenter;
    this.onTurnCompleted = options.onTurnCompleted;
    this.feedback = options.feedback;
    this.trialGuard = options.trialGuard;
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
  }

  public sendMessage(input: SendMessageInput): TurnHandle {
    const trimmed = input.content.trim();
    if (!trimmed) {
      throw new Error("Message content cannot be empty.");
    }

    const session = this.db.getSession(input.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${input.sessionId}`);
    }

    if (session.kind === "work" && this.db.getState("restore_paused") === "true") {
      throw new Error("Background work sessions are paused after database restore; verify state and resume first.");
    }

    if (session.kind === "work" && this.db.getState("pause_all_background") === "true") {
      throw new Error("Global background pause switch is active; resume background execution in settings first.");
    }

    const localScan = classifyLocalSensitivity(trimmed);
    if (localScan.level === "secret")
      throw new EgressBlockedError("Message contains sensitive secret patterns and was rejected before storage.", "secret");
    const autoDetectedRestricted = localScan.level === "restricted";
    const messageDataClass: StoredDataClass =
      input.dataClass === "restricted" || autoDetectedRestricted
        ? "restricted"
        : input.dataClass ?? session.dataClass;
    const isRestricted = messageDataClass === "restricted" || session.dataClass === "restricted";

    if (session.title === "新对话" && this.db.listMessages(session.id).length === 0) {
      const nextTitle = deriveSafeTitle(trimmed, session.id, isRestricted);
      this.db.updateSessionTitle(session.id, nextTitle);
      session.title = nextTitle;
    }

    const userMessage = this.db.insertMessage({
      sessionId: session.id,
      role: "user",
      content: trimmed,
      status: "committed",
      dataClass: messageDataClass,
    });
    this.emit({ type: "message.created", sessionId: session.id, message: userMessage });
    if (session.kind === "bot") this.onForegroundActivity?.(false);

    const priority: ConcurrencyPriority = session.kind === "bot" ? "foreground" : "background";

    const completion = this.concurrency.runInSession(session.id, priority, () =>
      this.executeTurn({
        session,
        userMessage,
        allowRestrictedModelEgress: input.allowRestrictedModelEgress,
      })
    ).catch((error) => {
      this.toolGateway?.clearTurn(session.id);
      this.onTurnFailed?.(session.id);
      try { this.trialGuard?.recordRuntimeException(error); } catch { /* preserve original error */ }
      throw error;
    });

    return { session, userMessage, completion };
  }

  private buildModelContext(sessionId: string, upToMessageId: string): ModelInputMessage[] {
    const all = this.db.listMessages(sessionId);
    const telegram = this.db.getSession(sessionId)?.channel.startsWith("telegram") === true;
    const context: ModelInputMessage[] = [];

    for (const msg of all) {
      if (msg.role !== "user" && msg.role !== "assistant") continue;
      if (telegram && msg.dataClass === "restricted" && msg.id !== upToMessageId) continue;
      if (msg.status === "committed") {
        context.push({
          role: msg.role,
          content: msg.content,
          dataClass: msg.dataClass,
        });
      } else if (msg.status === "interrupted" && msg.content.trim()) {
        context.push({
          role: msg.role,
          content: `${msg.content}\n[注：此条回复曾被中断]`,
          dataClass: msg.dataClass,
        });
      }
      if (msg.id === upToMessageId) break;
    }

    return context.slice(-this.maxContextMessages);
  }

  private async executeTurn(params: {
    session: SessionRecord;
    userMessage: MessageRecord;
    allowRestrictedModelEgress?: boolean;
  }): Promise<TurnResult> {
    const { session, userMessage } = params;
    try { this.feedback?.analyze(userMessage); } catch { /* feedback never blocks a turn */ }
    const persona = this.personaStore.getActive();
    const scope = this.gateway.getChannelDataScope(session.kind === "work" ? "worker" : "companion");
    let instructions = this.identityStore
      ? this.identityStore.compileSystemInstructions(session.kind === "work"
        ? this.personaStore.compileSystemInstructions(persona, "work") : EXECUTION_PROTOCOL_PREFIX, session.kind)
      : this.personaStore.compileSystemInstructions(persona, session.kind);
    if (scope === "work_only" || scope === "public_only")
      instructions = instructions.replace(/\n\[USER\.md\][\s\S]*?(?=\n\[(?:SOUL|STYLE|AGENTS)\.md\]|$)/, "");
    const identityHashes = this.identityStore?.getHashes() ?? this.readIdentityHashes();
    let recalledMemoryIds: string[] = [];
    const contextDataClasses: StoredDataClass[] = [];

    // Optional decoupled memory/task_lesson augmentation (never alters security policy)
    if (this.contextAugmenter && scope !== "public_only") {
      const extra = this.contextAugmenter({ session, userQuery: userMessage.content, scope });
      if (extra) {
        instructions = `${instructions}\n\n${extra.text}`;
        recalledMemoryIds = extra.recalledMemoryIds;
        contextDataClasses.push(extra.dataClass);
      }
    }

    const modelMessages = (scope === "work_only" ? this.buildModelContext(session.id, userMessage.id).slice(-1)
      : this.buildModelContext(session.id, userMessage.id)).filter((m) => scope !== "public_only" || m.dataClass === "public");
    const items: ModelConversationItem[] = modelMessages.map((m) => ({
      type: "message",
      role: m.role,
      content: m.content,
      dataClass: m.dataClass,
    }));

    const contextClasses = [userMessage.dataClass, ...contextDataClasses];
    const responseDataClass: StoredDataClass = contextClasses.includes("restricted")
      ? "restricted"
      : contextClasses.includes("personal")
        ? "personal"
        : "public";

    const providerInfo = this.gateway.getProviderInfo();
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
      },
    });
    this.emit({ type: "message.created", sessionId: session.id, message: assistantMessage });

    const controller = new AbortController();
    this.activeControllers.set(session.id, controller);

    const enabledTools = this.toolGateway ? this.toolGateway.listDescriptors(false)
      .filter((tool) => scope !== "public_only" || !["memory_search", "memory_save_raw"].includes(tool.name)) : [];
    const executedTools: ToolExecutionRecord[] = [];
    let accumulated = "";
    let lastFlushAt = Date.now();
    const aggregateUsage: ModelUsage = {
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
    let lastResponseId: string | null = null;

    try {
      for (let step = 0; step < this.maxToolSteps; step += 1) {
        if (controller.signal.aborted) {
          throw new DOMException("Turn aborted", "AbortError");
        }

        let stepText = "";
        let pendingCalls: ModelToolCall[] = [];

        const stream = this.gateway.streamModel({
          sessionId: session.id,
          messageId: assistantMessage.id,
          identityHashes,
          roleSlot: session.kind === "work" ? "worker" : "companion",
          recalledMemoryIds,
          contextDataClasses,
          instructions,
          messages: modelMessages,
          items,
          tools: enabledTools.length > 0 ? enabledTools : undefined,
          maxOutputTokens: this.maxOutputTokens,
          allowRestrictedModelEgress: params.allowRestrictedModelEgress,
          metadata: { trustedConversation: this.trustedConversationEgress && scope === "full_trust" && session.kind === "bot" },
          signal: controller.signal,
        });

        for await (const chunk of stream) {
          if (chunk.type === "delta") {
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
            if (chunk.toolCalls && chunk.toolCalls.length > 0) {
              pendingCalls = chunk.toolCalls;
            }
            aggregateUsage.inputTokens += chunk.usage.inputTokens;
            aggregateUsage.cachedTokens += chunk.usage.cachedTokens;
            aggregateUsage.outputTokens += chunk.usage.outputTokens;
            aggregateUsage.estimatedCostUsd = Number(
              (aggregateUsage.estimatedCostUsd + chunk.usage.estimatedCostUsd).toFixed(6)
            );
            if (chunk.responseId) lastResponseId = chunk.responseId;
          }
        }

        if (pendingCalls.length === 0 || !this.toolGateway) {
          break;
        }

        // Execute sequential tool calls strictly through KernelToolGateway
        let hitApprovalGate = false;
        for (const call of pendingCalls) {
          if (scope === "public_only" && ["memory_search", "memory_save_raw"].includes(call.name)) {
            items.push({ type: "function_call", callId: call.callId, name: call.name,
              argumentsJson: call.argumentsJson || "{}", dataClass: "public" });
            items.push({ type: "function_call_output", callId: call.callId,
              output: "Memory tools unavailable in public-only scope.", dataClass: "public" });
            continue;
          }
          let parsedArgs: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(call.argumentsJson || "{}");
            parsedArgs = parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {};
          } catch {
            parsedArgs = {};
          }

          items.push({
            type: "function_call",
            callId: call.callId,
            name: call.name,
            argumentsJson: call.argumentsJson || "{}",
            dataClass: responseDataClass,
          });

          const outcome = await this.toolGateway.invoke(call.name, parsedArgs, {
            sessionId: session.id,
            messageId: assistantMessage.id,
            channel: session.channel,
            contextDataClasses: [userMessage.dataClass, ...contextDataClasses],
            channelDataScope: scope,
          });
          executedTools.push(outcome.execution);

          if (outcome.approval) {
            this.emit({ type: "inbox.updated", approvalId: outcome.approval.id });
            hitApprovalGate = true;
          }

          items.push({
            type: "function_call_output",
            callId: call.callId,
            output: outcome.outputText,
            dataClass: outcome.execution.dataClass,
          });
        }

        // If any step requires human approval, continue one final model narration pass or stop if last step
        if (hitApprovalGate && step === this.maxToolSteps - 1) {
          break;
        }
      }

      const factCard = buildToolFactCard(executedTools);
      assistantMessage = this.db.updateMessage(assistantMessage.id, {
        content: accumulated || (factCard ? "已完成工具调用，详细结果见上方结构化事实卡片。" : ""),
        status: "committed",
        metadata: {
          usage: aggregateUsage,
          responseId: lastResponseId,
          factCard: factCard ?? null,
          toolExecutionIds: executedTools.map((e) => e.id),
        },
      });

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
      if (session.kind === "bot") this.onForegroundActivity?.(true);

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
            factCard: factCard ?? null,
          },
        });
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
          errorCode:
            err instanceof EgressBlockedError
              ? err.code
              : err instanceof BudgetExceededError
                ? err.code
                : "MODEL_ERROR",
          errorMessage: errorText,
          factCard: factCard ?? null,
        },
      });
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
