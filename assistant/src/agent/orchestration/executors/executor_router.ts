import type { KernelDatabase } from "../../../kernel/db.ts";
import type { BudgetCapMode, ExecutorCapabilities } from "../../../types.ts";
import type { TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../../extensions/types.ts";
import { AgyExecutor, type AgyEffortLevel, type AgyExecutionMode, type AgyExecutorStatus } from "./agy_executor.ts";

export type CodingExecutorId = "internal" | "agy_cli";

export interface ExternalExecutorSettings {
  codingExecutor: CodingExecutorId;
  agyBinaryPath: string;
  agyMode: AgyExecutionMode;
  agyModel: string;
  agyEffort: AgyEffortLevel;
  agySandbox: boolean;
  agyWorktreeIsolation: boolean;
  agyTimeoutSec: number;
}

export interface ExecutorSettingsSnapshot {
  settings: ExternalExecutorSettings;
  agyStatus: AgyExecutorStatus;
  availableExecutors: Array<{
    id: CodingExecutorId;
    name: string;
    budgetCapMode: BudgetCapMode;
    capabilities: ExecutorCapabilities;
  }>;
}

const STATE_KEY = "external_executor_settings_v1";
const VALID_MODES = new Set<AgyExecutionMode>(["default", "accept-edits", "auto", "plan"]);
const VALID_EFFORTS = new Set<AgyEffortLevel>(["", "low", "medium", "high", "xhigh", "max"]);

const DEFAULTS: ExternalExecutorSettings = {
  codingExecutor: "internal",
  agyBinaryPath: "",
  agyMode: "auto",
  agyModel: "",
  agyEffort: "",
  agySandbox: true,
  agyWorktreeIsolation: true,
  agyTimeoutSec: 900,
};

function sanitizeSettings(patch: Partial<ExternalExecutorSettings>, base = DEFAULTS): ExternalExecutorSettings {
  const next: ExternalExecutorSettings = { ...base };
  if (patch.codingExecutor !== undefined) {
    if (patch.codingExecutor !== "internal" && patch.codingExecutor !== "agy_cli") {
      throw new Error(`Unsupported codingExecutor: ${String(patch.codingExecutor)}`);
    }
    next.codingExecutor = patch.codingExecutor;
  }
  if (patch.agyBinaryPath !== undefined) {
    next.agyBinaryPath = String(patch.agyBinaryPath).trim().slice(0, 300);
  }
  if (patch.agyMode !== undefined) {
    if (!VALID_MODES.has(patch.agyMode)) throw new Error(`Invalid agyMode: ${String(patch.agyMode)}`);
    next.agyMode = patch.agyMode;
  }
  if (patch.agyModel !== undefined) {
    next.agyModel = String(patch.agyModel).trim().slice(0, 120);
  }
  if (patch.agyEffort !== undefined) {
    if (!VALID_EFFORTS.has(patch.agyEffort)) throw new Error(`Invalid agyEffort: ${String(patch.agyEffort)}`);
    next.agyEffort = patch.agyEffort;
  }
  if (patch.agySandbox !== undefined) next.agySandbox = Boolean(patch.agySandbox);
  if (patch.agyWorktreeIsolation !== undefined) next.agyWorktreeIsolation = Boolean(patch.agyWorktreeIsolation);
  if (patch.agyTimeoutSec !== undefined) {
    const n = Number(patch.agyTimeoutSec);
    if (!Number.isFinite(n) || n < 30 || n > 3600) throw new Error("agyTimeoutSec must be between 30 and 3600.");
    next.agyTimeoutSec = Math.floor(n);
  }
  return next;
}

/**
 * L3 Work Executor Router: routes `profile: "coding"` (or explicitly requested `agy_cli`) Work Sessions
 * to Antigravity CLI (`AgyExecutor`) while keeping lightweight general background tasks on the built-in
 * `RuntimeTaskExecutor` (never silently falling back across providers on failure per V03).
 */
export class WorkExecutorRouter implements TaskExecutor {
  public readonly name = "work_executor_router";
  public readonly capabilities: ExecutorCapabilities = {
    supportsSteer: true,
    supportsFollowUp: true,
    supportsWorktreeIsolation: true,
    supportsReadOnlyMcp: false,
  };

  private readonly activeBySession = new Map<string, TaskExecutor>();
  private readonly defaultCodingExecutor: CodingExecutorId;

  constructor(
    private readonly db: KernelDatabase,
    private readonly internalExecutor: TaskExecutor,
    public readonly agyExecutor: AgyExecutor,
    options: { defaultCodingExecutor?: CodingExecutorId } = {},
  ) {
    this.defaultCodingExecutor = options.defaultCodingExecutor ?? "internal";
    this.syncAgyConfig();
  }

  public get budgetCapMode(): BudgetCapMode {
    return this.getSettings().codingExecutor === "agy_cli"
      ? (this.agyExecutor.budgetCapMode ?? "observable")
      : (this.internalExecutor.budgetCapMode ?? "hard_cap");
  }

  public getSettings(): ExternalExecutorSettings {
    const raw = this.db.getState(STATE_KEY);
    const fallback: ExternalExecutorSettings = { ...DEFAULTS, codingExecutor: this.defaultCodingExecutor };
    if (!raw) return fallback;
    try { return sanitizeSettings(JSON.parse(raw) as Partial<ExternalExecutorSettings>, fallback); }
    catch { return fallback; }
  }

  public updateSettings(patch: Partial<ExternalExecutorSettings>): ExecutorSettingsSnapshot {
    const next = sanitizeSettings(patch, this.getSettings());
    this.db.setState(STATE_KEY, JSON.stringify(next));
    this.syncAgyConfig(next);
    this.db.appendAuditEvent({
      eventType: "settings.executors_updated",
      actor: "user",
      dataClass: "public",
      payload: {
        codingExecutor: next.codingExecutor,
        agyMode: next.agyMode,
        agyModel: next.agyModel || null,
        agyEffort: next.agyEffort || null,
        agySandbox: next.agySandbox,
        agyWorktreeIsolation: next.agyWorktreeIsolation,
        agyTimeoutSec: next.agyTimeoutSec,
      },
    });
    return this.getSnapshot();
  }

  private syncAgyConfig(settings = this.getSettings()): void {
    this.agyExecutor.updateConfig({
      binaryPath: settings.agyBinaryPath || undefined,
      mode: settings.agyMode,
      model: settings.agyModel || undefined,
      effort: settings.agyEffort,
      sandbox: settings.agySandbox,
      worktreeIsolation: settings.agyWorktreeIsolation,
      timeoutSec: settings.agyTimeoutSec,
    });
  }

  public getSnapshot(): ExecutorSettingsSnapshot {
    return {
      settings: this.getSettings(),
      agyStatus: this.agyExecutor.checkStatus(),
      availableExecutors: [
        {
          id: "internal",
          name: this.internalExecutor.name,
          budgetCapMode: this.internalExecutor.budgetCapMode ?? "hard_cap",
          capabilities: this.internalExecutor.capabilities ?? { supportsSteer: true, supportsFollowUp: true },
        },
        {
          id: "agy_cli",
          name: this.agyExecutor.name,
          budgetCapMode: this.agyExecutor.budgetCapMode,
          capabilities: this.agyExecutor.capabilities,
        },
      ],
    };
  }

  public resolveExecutionTarget(params: { profile?: "general" | "coding"; explicitExecutor?: string }): {
    executorName: string;
    budgetCapMode: BudgetCapMode;
    isExternal: boolean;
  } {
    const selected = this.pickExecutor(params.profile, params.explicitExecutor);
    const isExternal = selected === this.agyExecutor;
    return {
      executorName: selected.name,
      budgetCapMode: selected.budgetCapMode ?? "hard_cap",
      isExternal,
    };
  }

  private pickExecutor(profile?: "general" | "coding", explicitExecutor?: string): TaskExecutor {
    if (explicitExecutor === "agy_cli") return this.agyExecutor;
    if (explicitExecutor === "internal") return this.internalExecutor;
    const settings = this.getSettings();
    if (profile === "coding" && settings.codingExecutor === "agy_cli") return this.agyExecutor;
    return this.internalExecutor;
  }

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    let profile: "general" | "coding" = "general";
    let explicitExecutor: string | undefined;
    try {
      const spec = JSON.parse(request.workSession.taskSpecJson ?? "{}") as { profile?: string; executor?: string };
      if (spec.profile === "coding") profile = "coding";
      if (typeof spec.executor === "string") explicitExecutor = spec.executor;
    } catch { /* fallback to general */ }

    this.syncAgyConfig();
    const chosen = this.pickExecutor(profile, explicitExecutor);
    this.activeBySession.set(request.workSession.id, chosen);
    try {
      return await chosen.execute(request);
    } finally {
      if (this.activeBySession.get(request.workSession.id) === chosen) {
        this.activeBySession.delete(request.workSession.id);
      }
    }
  }

  public cancel(sessionId: string): boolean {
    const active = this.activeBySession.get(sessionId);
    if (active?.cancel) return active.cancel(sessionId);
    const a = this.agyExecutor.cancel(sessionId);
    const b = this.internalExecutor.cancel?.(sessionId) ?? false;
    return a || b;
  }
}
