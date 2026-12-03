import type {
  BudgetSummary,
  DataClass,
  ModelProvider,
  ModelStreamChunk,
  ModelStreamRequest,
  ModelUsage,
  StoredDataClass,
} from "../types.ts";
import { BudgetExceededError, BudgetLedger } from "./budget.ts";
import type { KernelDatabase } from "./db.ts";
import { detectInlineSecretPattern, evaluateEgressPolicy } from "./egress.ts";

export class EgressBlockedError extends Error {
  public readonly code = "EGRESS_BLOCKED";
  constructor(
    message: string,
    public readonly effectiveDataClass: DataClass
  ) {
    super(message);
    this.name = "EgressBlockedError";
  }
}

export interface KernelGatewayOptions {
  db: KernelDatabase;
  budget: BudgetLedger;
  provider: ModelProvider;
  maxOutputTokensCap: number;
  defaultReserveUsd?: number;
}

function toStoredDataClass(dc: DataClass): StoredDataClass {
  return dc === "secret" ? "restricted" : dc;
}

/**
 * Single controlled gateway in `src/kernel/` through which ALL model calls must flow:
 * 1. Enforces Data Egress Matrix (source tags + inline secret defense-in-depth).
 * 2. Enforces `maxOutputTokens` hard cap.
 * 3. Atomically reserves budget in SQLite before dispatch and settles/releases on completion/error.
 * 4. Appends structured entries to `audit_events`.
 *
 * Note: In Slice 01 (single Bun process), this is a code-convention and test-enforced logical boundary,
 * not an OS-level sandbox against untrusted arbitrary code.
 */
export class KernelGateway {
  private readonly db: KernelDatabase;
  private readonly budget: BudgetLedger;
  private provider: ModelProvider;
  private readonly maxOutputTokensCap: number;
  private readonly defaultReserveUsd: number;

  constructor(options: KernelGatewayOptions) {
    this.db = options.db;
    this.budget = options.budget;
    this.provider = options.provider;
    this.maxOutputTokensCap = Math.max(64, options.maxOutputTokensCap);
    this.defaultReserveUsd = options.defaultReserveUsd ?? 0.05;
  }

  public setProvider(provider: ModelProvider): void {
    this.provider = provider;
  }

  public getProviderInfo(): { name: string; model: string; isMock: boolean } {
    return {
      name: this.provider.name,
      model: this.provider.model,
      isMock: this.provider.isMock,
    };
  }

  public getBudgetSummary(): BudgetSummary {
    return this.budget.getSummary();
  }

  public async *streamModel(request: ModelStreamRequest): AsyncGenerator<ModelStreamChunk, void, unknown> {
    // 1. Data Egress Policy Check (source classification + inline secret defense-in-depth)
    const inputClasses: DataClass[] = [
      ...request.messages.map((m) => m.dataClass),
      ...(request.items ?? []).map((item) => item.dataClass),
    ];
    const textsToInspect = [
      request.instructions,
      ...request.messages.map((m) => m.content),
      ...(request.items ?? []).map((item) =>
        item.type === "message"
          ? item.content
          : item.type === "function_call"
            ? item.argumentsJson
            : item.output
      ),
    ];
    const hasInlineSecret = detectInlineSecretPattern(textsToInspect);
    if (hasInlineSecret) {
      inputClasses.push("secret");
    }

    const egress = evaluateEgressPolicy(inputClasses, "openai_model", {
      allowRestrictedModelEgress: request.allowRestrictedModelEgress,
    });

    if (!egress.allowed) {
      this.db.appendAuditEvent({
        eventType: "gateway.egress_blocked",
        sessionId: request.sessionId,
        actor: "kernel",
        dataClass: toStoredDataClass(egress.effectiveDataClass),
        payload: {
          target: egress.target,
          effectiveDataClass: egress.effectiveDataClass,
          detectedInlineSecret: hasInlineSecret,
          reason: egress.reason ?? "Egress blocked",
        },
      });
      throw new EgressBlockedError(egress.reason ?? "Model egress blocked by Kernel policy.", egress.effectiveDataClass);
    }

    // 2. Clamp maxOutputTokens to Kernel cap
    const maxOutputTokens = Math.min(Math.max(16, request.maxOutputTokens), this.maxOutputTokensCap);

    // 3. Atomic SQLite Budget Reservation
    const reserveUsd = request.estimatedReserveUsd ?? (this.provider.isMock ? 0 : this.defaultReserveUsd);
    let reservationId: string;
    try {
      const reservation = this.budget.reserve({
        sessionId: request.sessionId,
        provider: this.provider.name,
        model: this.provider.model,
        reserveUsd,
      });
      reservationId = reservation.id;
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        this.db.appendAuditEvent({
          eventType: "gateway.budget_blocked",
          sessionId: request.sessionId,
          actor: "kernel",
          dataClass: "public",
          payload: {
            provider: this.provider.name,
            model: this.provider.model,
            reserveUsd,
            reason: err.message,
          },
        });
      }
      throw err;
    }

    this.db.appendAuditEvent({
      eventType: "gateway.model_started",
      sessionId: request.sessionId,
      actor: "kernel",
      dataClass: toStoredDataClass(egress.effectiveDataClass),
      payload: {
        reservationId,
        provider: this.provider.name,
        model: this.provider.model,
        isMock: this.provider.isMock,
        messageCount: request.messages.length,
        maxOutputTokens,
        reserveUsd,
      },
    });

    let settled = false;
    let partialChars = 0;

    try {
      const stream = this.provider.stream({
        instructions: request.instructions,
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        items: request.items?.map((item) => {
          if (item.type === "message") {
            return { type: "message" as const, role: item.role, content: item.content };
          }
          if (item.type === "function_call") {
            return {
              type: "function_call" as const,
              callId: item.callId,
              name: item.name,
              argumentsJson: item.argumentsJson,
            };
          }
          return {
            type: "function_call_output" as const,
            callId: item.callId,
            output: item.output,
          };
        }),
        tools: request.tools,
        maxOutputTokens,
        signal: request.signal,
      });

      for await (const chunk of stream) {
        if (chunk.type === "delta") {
          partialChars += chunk.text.length;
          yield chunk;
        } else if (chunk.type === "completed") {
          this.budget.settle(reservationId, chunk.usage);
          settled = true;
          this.db.appendAuditEvent({
            eventType: "gateway.model_completed",
            sessionId: request.sessionId,
            actor: "kernel",
            dataClass: toStoredDataClass(egress.effectiveDataClass),
            payload: {
              reservationId,
              provider: this.provider.name,
              model: this.provider.model,
              responseId: chunk.responseId ?? null,
              usage: chunk.usage,
            },
          });
          yield chunk;
        }
      }

      if (!settled) {
        this.budget.release(reservationId);
        settled = true;
      }
    } catch (err) {
      if (!settled) {
        // Estimate conservative partial cost on mid-stream abort if non-mock and tokens were generated
        if (!this.provider.isMock && partialChars > 0) {
          const approxOutTokens = Math.max(1, Math.ceil(partialChars / 3));
          const partialUsage: ModelUsage = {
            inputTokens: 0,
            cachedTokens: 0,
            outputTokens: approxOutTokens,
            estimatedCostUsd: Number(((approxOutTokens / 1_000_000) * 8).toFixed(6)),
          };
          this.budget.settle(reservationId, partialUsage);
        } else {
          this.budget.release(reservationId);
        }
        settled = true;
      }

      const isAbort = request.signal?.aborted || (err instanceof Error && err.name === "AbortError");
      this.db.appendAuditEvent({
        eventType: isAbort ? "gateway.model_aborted" : "gateway.model_error",
        sessionId: request.sessionId,
        actor: "kernel",
        dataClass: "public",
        payload: {
          reservationId,
          provider: this.provider.name,
          model: this.provider.model,
          partialChars,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  }
}
