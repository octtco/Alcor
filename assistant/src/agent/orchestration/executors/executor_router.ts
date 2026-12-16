import type { KernelDatabase } from "../../../kernel/db.ts";
import type { BudgetCapMode, ExecutorCapabilities } from "../../../types.ts";
import type { TaskExecutionRequest, TaskExecutionResult, TaskExecutor } from "../../extensions/types.ts";
import { AcpExecutor, type AcpEffortLevel, type AcpExecutionMode } from "./acp_executor.ts";
import {
  listAcpAgentPresets, parseArgsString, VALID_ACP_AGENT_IDS,
  type AcpAgentPresetId, type AcpAgentPresetMeta, type AcpAgentStatus,
} from "./acp_registry.ts";

export type CodingExecutorId = "internal" | "acp";

export interface ExternalExecutorSettings {
  codingExecutor: CodingExecutorId;
  acpAgentId: AcpAgentPresetId;
  acpBinaryPath: string;
  acpCustomArgs: string;
  acpMode: AcpExecutionMode;
  acpModel: string;
  acpEffort: AcpEffortLevel;
  acpSandbox: boolean;
  acpWorktreeIsolation: boolean;
  acpTimeoutSec: number;
  acpIdleTtlSec: number;
}

export interface ExecutorSettingsSnapshot {
  settings: ExternalExecutorSettings;
  acpStatus: AcpAgentStatus;
  acpPresets: AcpAgentPresetMeta[];
  availableExecutors: Array<{
    id: CodingExecutorId;
    name: string;
    budgetCapMode: BudgetCapMode;
    capabilities: ExecutorCapabilities;
  }>;
}

const STATE_KEY = "external_executor_settings_v2";
const LEGACY_STATE_KEY = "external_executor_settings_v1";
const VALID_MODES = new Set<AcpExecutionMode>(["default", "accept-edits", "auto", "plan"]);
const VALID_EFFORTS = new Set<AcpEffortLevel>(["", "low", "medium", "high", "xhigh", "max"]);

const DEFAULTS: ExternalExecutorSettings = {
  codingExecutor: "internal",
  acpAgentId: "agy",
  acpBinaryPath: "",
  acpCustomArgs: "",
  acpMode: "accept-edits",
  acpModel: "",
  acpEffort: "",
  acpSandbox: true,
  acpWorktreeIsolation: true,
  acpTimeoutSec: 900,
  acpIdleTtlSec: 600,
};

function sanitizeSettings(patch: Record<string, unknown>, base = DEFAULTS): ExternalExecutorSettings {
  const next: ExternalExecutorSettings = { ...base };
  if (patch.codingExecutor !== undefined) {
    const raw = String(patch.codingExecutor);
    if (raw === "internal") next.codingExecutor = "internal";
    else if (raw === "acp" || raw === "agy_cli") next.codingExecutor = "acp";
    else throw new Error(`Unsupported codingExecutor: ${raw}`);
  }
  if (patch.acpAgentId !== undefined) {
    const raw = String(patch.acpAgentId) as AcpAgentPresetId;
    if (!VALID_ACP_AGENT_IDS.has(raw)) throw new Error(`Unsupported acpAgentId: ${raw}`);
    next.acpAgentId = raw;
  }
  const binPath = patch.acpBinaryPath ?? patch.agyBinaryPath;
  if (binPath !== undefined) next.acpBinaryPath = String(binPath).trim().slice(0, 300);
  if (patch.acpCustomArgs !== undefined) next.acpCustomArgs = String(patch.acpCustomArgs).trim().slice(0, 500);
  const mode = patch.acpMode ?? patch.agyMode;
  if (mode !== undefined) {
    if (!VALID_MODES.has(mode as AcpExecutionMode)) throw new Error(`Invalid acpMode: ${String(mode)}`);
    next.acpMode = mode as AcpExecutionMode;
  }
  const model = patch.acpModel ?? patch.agyModel;
  if (model !== undefined) next.acpModel = String(model).trim().slice(0, 120);
  const effort = patch.acpEffort ?? patch.agyEffort;
  if (effort !== undefined) {
    if (!VALID_EFFORTS.has(effort as AcpEffortLevel)) throw new Error(`Invalid acpEffort: ${String(effort)}`);
    next.acpEffort = effort as AcpEffortLevel;
  }
  const sandbox = patch.acpSandbox ?? patch.agySandbox;
  if (sandbox !== undefined) next.acpSandbox = Boolean(sandbox);
  const wt = patch.acpWorktreeIsolation ?? patch.agyWorktreeIsolation;
  if (wt !== undefined) next.acpWorktreeIsolation = Boolean(wt);
  const timeoutSec = patch.acpTimeoutSec ?? patch.agyTimeoutSec;
  if (timeoutSec !== undefined) {
    const n = Number(timeoutSec);
    if (!Number.isFinite(n) || n < 30 || n > 3600) throw new Error("acpTimeoutSec must be between 30 and 3600.");
    next.acpTimeoutSec = Math.floor(n);
  }
  if (patch.acpIdleTtlSec !== undefined) {
    const n = Number(patch.acpIdleTtlSec);
    if (!Number.isFinite(n) || n < 0 || n > 3600) throw new Error("acpIdleTtlSec must be between 0 and 3600.");
    next.acpIdleTtlSec = Math.floor(n);
  }
  return next;
}

/**
 * L3 Work Executor Router: routes `profile: "coding"` (or explicitly requested ACP agents)
 * to the standard `AcpExecutor` (Agent Registry + ACP v1) while keeping private/general tasks
 * on the built-in `RuntimeTaskExecutor` (never silently falling back across providers per V03).
 */
export class WorkExecutorRouter implements TaskExecutor {
  public readonly name = "work_executor_router";
  public readonly capabilities: ExecutorCapabilities = {
    supportsSteer: true,
    supportsFollowUp: true,
    supportsWorktreeIsolation: true,
    supportsReadOnlyMcp: true,
  };

  private readonly activeBySession = new Map<string, TaskExecutor>();
  private readonly defaultCodingExecutor: CodingExecutorId;

  constructor(
    private readonly db: KernelDatabase,
    private readonly internalExecutor: TaskExecutor,
    public readonly acpExecutor: AcpExecutor,
    options: { defaultCodingExecutor?: CodingExecutorId } = {},
  ) {
    this.defaultCodingExecutor = options.defaultCodingExecutor ?? "internal";
    this.syncAcpConfig();
  }

  public get budgetCapMode(): BudgetCapMode {
    return this.getSettings().codingExecutor === "acp"
      ? (this.acpExecutor.budgetCapMode ?? "observable")
      : (this.internalExecutor.budgetCapMode ?? "hard_cap");
  }

  public getSettings(): ExternalExecutorSettings {
    const fallback: ExternalExecutorSettings = { ...DEFAULTS, codingExecutor: this.defaultCodingExecutor };
    const raw = this.db.getState(STATE_KEY) ?? this.db.getState(LEGACY_STATE_KEY);
    if (!raw) return fallback;
    try { return sanitizeSettings(JSON.parse(raw) as Record<string, unknown>, fallback); }
    catch { return fallback; }
  }

  public updateSettings(patch: Record<string, unknown>): ExecutorSettingsSnapshot {
    const next = sanitizeSettings(patch, this.getSettings());
    this.db.setState(STATE_KEY, JSON.stringify(next));
    this.syncAcpConfig(next);
    this.db.appendAuditEvent({
      eventType: "settings.executors_updated",
      actor: "user",
      dataClass: "public",
      payload: {
        codingExecutor: next.codingExecutor,
        acpAgentId: next.acpAgentId,
        acpMode: next.acpMode,
        acpModel: next.acpModel || null,
        acpEffort: next.acpEffort || null,
        acpSandbox: next.acpSandbox,
        acpWorktreeIsolation: next.acpWorktreeIsolation,
        acpTimeoutSec: next.acpTimeoutSec,
        acpIdleTtlSec: next.acpIdleTtlSec,
      },
    });
    return this.getSnapshot();
  }

  private syncAcpConfig(settings = this.getSettings()): void {
    this.acpExecutor.updateConfig({
      agentId: settings.acpAgentId,
      binaryPath: settings.acpBinaryPath || undefined,
      customArgs: parseArgsString(settings.acpCustomArgs),
      mode: settings.acpMode,
      model: settings.acpModel || undefined,
      effort: settings.acpEffort,
      sandbox: settings.acpSandbox,
      worktreeIsolation: settings.acpWorktreeIsolation,
      timeoutSec: settings.acpTimeoutSec,
      idleTtlMs: settings.acpIdleTtlSec * 1000,
    });
  }

  public probeStatus(agentId?: AcpAgentPresetId): AcpAgentStatus {
    this.syncAcpConfig();
    return this.acpExecutor.checkStatus(agentId);
  }

  public getSnapshot(): ExecutorSettingsSnapshot {
    this.syncAcpConfig();
    return {
      settings: this.getSettings(),
      acpStatus: this.acpExecutor.checkStatus(),
      acpPresets: listAcpAgentPresets(),
      availableExecutors: [
        {
          id: "internal",
          name: this.internalExecutor.name,
          budgetCapMode: this.internalExecutor.budgetCapMode ?? "hard_cap",
          capabilities: this.internalExecutor.capabilities ?? { supportsSteer: true, supportsFollowUp: true },
        },
        {
          id: "acp",
          name: this.acpExecutor.name,
          budgetCapMode: this.acpExecutor.budgetCapMode,
          capabilities: this.acpExecutor.capabilities,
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
    const isExternal = selected === this.acpExecutor;
    return {
      executorName: selected.name,
      budgetCapMode: selected.budgetCapMode ?? "hard_cap",
      isExternal,
    };
  }

  private pickExecutor(profile?: "general" | "coding", explicitExecutor?: string): TaskExecutor {
    if (explicitExecutor === "internal") return this.internalExecutor;
    if (explicitExecutor === "acp" || explicitExecutor === "agy_cli" || (explicitExecutor && VALID_ACP_AGENT_IDS.has(explicitExecutor as AcpAgentPresetId))) {
      return this.acpExecutor;
    }
    const settings = this.getSettings();
    if (profile === "coding" && settings.codingExecutor === "acp") return this.acpExecutor;
    return this.internalExecutor;
  }

  public async execute(request: TaskExecutionRequest): Promise<TaskExecutionResult> {
    let profile: "general" | "coding" = "general";
    let explicitExecutor: string | undefined;
    let explicitAgentId: string | undefined = request.agentId;
    try {
      const spec = JSON.parse(request.workSession.taskSpecJson ?? "{}") as { profile?: string; executor?: string; acpAgentId?: string };
      if (spec.profile === "coding") profile = "coding";
      if (typeof spec.executor === "string") explicitExecutor = spec.executor;
      if (typeof spec.acpAgentId === "string" && spec.acpAgentId.trim()) explicitAgentId = spec.acpAgentId.trim();
      else if (explicitExecutor && VALID_ACP_AGENT_IDS.has(explicitExecutor as AcpAgentPresetId)) explicitAgentId = explicitExecutor;
    } catch { /* fallback to general */ }

    this.syncAcpConfig();
    const chosen = this.pickExecutor(profile, explicitExecutor);
    this.activeBySession.set(request.workSession.id, chosen);
    try {
      return await chosen.execute({ ...request, agentId: explicitAgentId });
    } finally {
      if (this.activeBySession.get(request.workSession.id) === chosen) {
        this.activeBySession.delete(request.workSession.id);
      }
    }
  }

  public async steer(sessionId: string, note: string): Promise<boolean | { accepted: boolean; truncated?: boolean; stopReason?: string }> {
    const active = this.activeBySession.get(sessionId);
    if (active?.steer) return active.steer(sessionId, note);
    return this.acpExecutor.steer(sessionId, note);
  }

  public cancel(sessionId: string): boolean {
    const active = this.activeBySession.get(sessionId);
    if (active?.cancel) return active.cancel(sessionId);
    const a = this.acpExecutor.cancel(sessionId);
    const b = this.internalExecutor.cancel?.(sessionId) ?? false;
    return a || b;
  }

  public async dispose(): Promise<void> {
    await this.acpExecutor.dispose();
  }
}
