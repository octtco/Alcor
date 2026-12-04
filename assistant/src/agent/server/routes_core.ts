import type { BackupService } from "../../kernel/backup.ts";
import { classifyLocalSensitivity } from "../../kernel/classifier.ts";
import type { CredentialBroker } from "../../kernel/cred_broker.ts";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { KernelGateway } from "../../kernel/gateway.ts";
import type { KernelToolGateway } from "../../kernel/tool_gateway.ts";
import type { PersonaInput, RecoveryReport, SessionKind, StoredDataClass } from "../../types.ts";
import { TelegramAdapter } from "../channels/telegram.ts";
import type { MemoryStore } from "../memory.ts";
import type { PersonaStore } from "../persona.ts";
import type { RoutineScheduler } from "../routines.ts";
import type { AssistantRuntime } from "../runtime.ts";
import type { McpManager } from "../tools/mcp_client.ts";
import type { WorkSessionManager } from "../work_sessions.ts";
import type { IdentityStore } from "../identity.ts";
import type { ModelSettingsManager } from "../model_settings.ts";
import type { SideChatManager } from "../side_chats.ts";
import type { SpaceStore } from "../spaces.ts";
import type { MomentsManager } from "../moments.ts";
import type { LaunchdManager } from "../../kernel/launchd.ts";
import type { AutonomyManager } from "../autonomy.ts";
import type { SkillStore } from "../skills.ts";
import type { WakeQueue } from "../wake_scheduler.ts";
import type { FeedbackAnalyzer } from "../feedback.ts";
import type { LabRunner } from "../../eval/lab_runner.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";

export interface ConnectionSettingsSnapshot {
  storeKind: "keychain" | "local_file";
  provider: { name: string; model: string; isMock: boolean };
  openai: {
    present: boolean;
    source: string;
    maskedPreview: string | null;
    model: string;
    baseUrl: string;
  };
  telegram: {
    present: boolean;
    source: string;
    maskedPreview: string | null;
    enabled: boolean;
    allowedUserIds: string[];
  };
}

export interface ConnectionSettingsUpdate {
  openaiApiKey?: string;
  openaiModel?: string;
  openaiBaseUrl?: string;
  telegramBotToken?: string;
  telegramAllowedUserIds?: string[];
}

export interface ApiRouterDeps {
  db: KernelDatabase;
  backupService: BackupService;
  credBroker: CredentialBroker;
  gateway: KernelGateway;
  toolGateway: KernelToolGateway;
  personaStore: PersonaStore;
  runtime: AssistantRuntime;
  workSessions: WorkSessionManager;
  mcpManager: McpManager;
  memoryStore: MemoryStore;
  routines: RoutineScheduler;
  identity: IdentityStore;
  modelSettings: ModelSettingsManager;
  sideChats: SideChatManager;
  spaces: SpaceStore;
  moments: MomentsManager;
  launchd: LaunchdManager;
  autonomy?: AutonomyManager;
  skills?: SkillStore;
  wakeQueue?: WakeQueue;
  feedback?: FeedbackAnalyzer;
  labRunner?: LabRunner;
  ablationSuites?: { run(names?: Array<"personalization" | "capability_transfer" | "metacognition" | "persona_regression">): Promise<unknown> };
  getConnectionSettings: () => ConnectionSettingsSnapshot;
  updateConnectionSettings: (patch: ConnectionSettingsUpdate) => ConnectionSettingsSnapshot;
  clearConnectionSecret: (secret: "OPENAI_API_KEY" | "TELEGRAM_BOT_TOKEN") => ConnectionSettingsSnapshot;
  recoveryReport: RecoveryReport;
  startedAt: string;
}

function parseDataClass(value: unknown): StoredDataClass | undefined {
  if (value === "public" || value === "personal" || value === "restricted") {
    return value;
  }
  return undefined;
}

function parseSessionKind(value: unknown): SessionKind {
  return value === "work" ? "work" : "bot";
}

/**
 * Handles core Slice 01 endpoints: status, auth token verify, sessions, messages, persona, budget, backups & audit.
 */
export async function handleCoreRoutes(
  req: Request,
  url: URL,
  deps: ApiRouterDeps
): Promise<Response | null> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  // --- System Status & Controls ---
  if (method === "GET" && pathname === "/api/status") {
    const provider = deps.gateway.getProviderInfo();
    const cred = deps.credBroker.getOpenAIStatus();
    const persona = deps.personaStore.getActive();
    const restorePaused = deps.db.getState("restore_paused") === "true";
    const restorePausedReason = deps.db.getState("restore_paused_reason") || null;
    const pauseAllBackground = deps.routines.isGlobalBackgroundPaused();
    const pendingInboxCount = deps.toolGateway.ledger.listApprovals("pending").length;

    const conn = deps.getConnectionSettings();

    return jsonResponse({
      online: true,
      slice: "05",
      startedAt: deps.startedAt,
      provider,
      credentialSource: cred.source,
      credentialPresent: cred.present,
      telegramEnabled: conn.telegram.enabled,
      budget: deps.gateway.getBudgetSummary(),
      concurrency: deps.runtime.getConcurrencyStats(),
      recovery: deps.recoveryReport,
      restorePaused,
      restorePausedReason,
      pauseAllBackground,
      pendingInboxCount,
      lastBackupAt: deps.db.getState("last_backup_at"),
      activePersona: { version: persona.version, name: persona.name },
      migrations: deps.db.getAppliedMigrations(),
    });
  }

  // --- In-App Persistent Connections & Credentials (stored in Keychain + hot-reloaded) ---
  if (method === "GET" && pathname === "/api/settings/connections") {
    return jsonResponse({ connections: deps.getConnectionSettings() });
  }

  if (method === "PUT" && pathname === "/api/settings/connections") {
    const body = await readJsonBody<ConnectionSettingsUpdate>(req);
    const updated = deps.updateConnectionSettings({
      openaiApiKey: typeof body.openaiApiKey === "string" ? body.openaiApiKey : undefined,
      openaiModel: typeof body.openaiModel === "string" ? body.openaiModel : undefined,
      openaiBaseUrl: typeof body.openaiBaseUrl === "string" ? body.openaiBaseUrl : undefined,
      telegramBotToken: typeof body.telegramBotToken === "string" ? body.telegramBotToken : undefined,
      telegramAllowedUserIds: Array.isArray(body.telegramAllowedUserIds)
        ? body.telegramAllowedUserIds.map(String)
        : undefined,
    });
    return jsonResponse({ connections: updated });
  }

  const clearSecretMatch = /^\/api\/settings\/connections\/secret\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && clearSecretMatch) {
    const key = decodeURIComponent(clearSecretMatch[1]!);
    if (key !== "OPENAI_API_KEY" && key !== "TELEGRAM_BOT_TOKEN") {
      return errorResponse(`Unsupported secret key: ${key}`, 400);
    }
    const updated = deps.clearConnectionSecret(key);
    return jsonResponse({ connections: updated });
  }

  if (method === "POST" && pathname === "/api/system/clear-restore-pause") {
    deps.db.clearRestorePause();
    deps.runtime.emit({ type: "system.status", status: { restorePaused: false } });
    return jsonResponse({ ok: true, restorePaused: false });
  }

  if (method === "POST" && pathname === "/api/system/background-pause") {
    const body = await readJsonBody<{ paused?: boolean }>(req);
    const paused = deps.routines.setGlobalBackgroundPaused(Boolean(body.paused));
    return jsonResponse({ ok: true, pauseAllBackground: paused });
  }

  if (method === "GET" && pathname === "/api/auth/verify") {
    const token = url.searchParams.get("token") ?? "";
    if (!token) return errorResponse("Missing token", 400);
    return jsonResponse(TelegramAdapter.verifyWebAuthToken(deps.db, token));
  }

  // --- Sessions ---
  if (method === "GET" && pathname === "/api/sessions") {
    const kindParam = url.searchParams.get("kind");
    const kind = kindParam === "bot" || kindParam === "work" ? kindParam : undefined;
    return jsonResponse({ sessions: deps.db.listSessions(kind) });
  }

  if (method === "POST" && pathname === "/api/sessions") {
    const body = await readJsonBody<{
      title?: string;
      kind?: string;
      dataClass?: string;
      channel?: string;
    }>(req);
    const session = deps.db.createSession({
      title: typeof body.title === "string" ? body.title : undefined,
      kind: parseSessionKind(body.kind),
      dataClass: parseDataClass(body.dataClass) ?? "personal",
      channel: typeof body.channel === "string" ? body.channel : "web",
    });
    return jsonResponse({ session }, 201);
  }

  const sessionMessagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname);
  if (sessionMessagesMatch) {
    const sessionId = decodeURIComponent(sessionMessagesMatch[1]!);
    if (method === "GET") {
      const session = deps.db.getSession(sessionId);
      if (!session) return errorResponse("Session not found", 404);
      return jsonResponse({
        session,
        messages: deps.db.listMessages(sessionId),
        active: deps.runtime.isSessionActive(sessionId),
      });
    }

    if (method === "POST") {
      const body = await readJsonBody<{
        content?: string;
        dataClass?: string;
        allowRestrictedModelEgress?: boolean;
        autoClassify?: boolean;
      }>(req);
      if (typeof body.content !== "string" || !body.content.trim()) {
        return errorResponse("`content` must be a non-empty string.", 400);
      }

      // Zero-overhead local sensitivity check before storing or dispatching to cloud models
      const localScan = classifyLocalSensitivity(body.content);
      if (localScan.level === "secret") {
        deps.db.appendAuditEvent({
          eventType: "gateway.secret_blocked_pre_send",
          sessionId,
          actor: "kernel",
          dataClass: "restricted",
          payload: { matchedSignals: localScan.matchedSignals },
        });
        return jsonResponse(
          {
            error: localScan.summary ?? "检测到疑似密钥或私钥，已由本机内核拦截。",
            blockedSecret: true,
            matchedSignals: localScan.matchedSignals,
          },
          400
        );
      }

      if (body.autoClassify === true && localScan.level === "restricted" && body.allowRestrictedModelEgress !== true)
        return jsonResponse({ needsRestrictedConfirm: true, matchedSignals: localScan.matchedSignals,
          summary: localScan.summary });

      const explicitClass = parseDataClass(body.dataClass);
      const effectiveClass: StoredDataClass | undefined =
        localScan.level === "restricted" ? "restricted" : explicitClass;

      const handle = deps.runtime.sendMessage({
        sessionId,
        content: body.content,
        dataClass: effectiveClass,
        allowRestrictedModelEgress: body.allowRestrictedModelEgress === true,
      });

      if (url.searchParams.get("sync") === "true") {
        const result = await handle.completion;
        return jsonResponse({
          session: deps.db.getSession(sessionId),
          userMessage: handle.userMessage,
          assistantMessage: result.assistantMessage,
          factCard: result.factCard,
          usage: result.usage,
          aborted: result.aborted,
          error: result.error,
        });
      }

      handle.completion.catch(() => undefined);
      return jsonResponse({ session: handle.session, userMessage: handle.userMessage, accepted: true }, 202);
    }
  }

  const sessionAbortMatch = /^\/api\/sessions\/([^/]+)\/abort$/.exec(pathname);
  if (method === "POST" && sessionAbortMatch) {
    const sessionId = decodeURIComponent(sessionAbortMatch[1]!);
    return jsonResponse({ sessionId, aborted: deps.runtime.abortSession(sessionId) });
  }

  // --- Persona ---
  if (method === "GET" && pathname === "/api/persona") {
    return jsonResponse({
      active: deps.personaStore.getActive(),
      versions: deps.personaStore.listVersions(),
    });
  }

  if (method === "PUT" && pathname === "/api/persona") {
    const body = await readJsonBody<PersonaInput>(req);
    const updated = deps.personaStore.update({
      name: String(body.name ?? ""),
      tagline: String(body.tagline ?? ""),
      stylePrompt: String(body.stylePrompt ?? ""),
      traits: Array.isArray(body.traits) ? body.traits.map(String) : [],
      boundariesNote: typeof body.boundariesNote === "string" ? body.boundariesNote : undefined,
    });
    deps.runtime.emit({ type: "persona.updated", persona: updated });
    return jsonResponse({ active: updated, versions: deps.personaStore.listVersions() });
  }

  if (method === "POST" && pathname === "/api/persona/rollback") {
    const body = await readJsonBody<{ version?: number }>(req);
    const version = Number(body.version);
    if (!Number.isInteger(version) || version < 1) {
      return errorResponse("`version` must be a positive integer.", 400);
    }
    const active = deps.personaStore.rollback(version);
    deps.runtime.emit({ type: "persona.updated", persona: active });
    return jsonResponse({ active, versions: deps.personaStore.listVersions() });
  }

  // --- Budget ---
  if (method === "GET" && pathname === "/api/budget") {
    return jsonResponse({ budget: deps.gateway.getBudgetSummary() });
  }

  // --- Backups & Safe Restore ---
  if (method === "GET" && pathname === "/api/backups") {
    return jsonResponse({ backups: deps.backupService.listBackups() });
  }

  if (method === "POST" && pathname === "/api/backups") {
    const body = req.headers.get("content-length") === "0"
      ? {}
      : await readJsonBody<{ reason?: string }>(req).catch(() => ({ reason: "manual" }));
    const backup = deps.backupService.createBackup(body.reason || "manual");
    return jsonResponse({ backup, backups: deps.backupService.listBackups() }, 201);
  }

  if (method === "POST" && pathname === "/api/backups/verify") {
    const body = await readJsonBody<{ filename?: string }>(req);
    if (!body.filename) return errorResponse("`filename` is required.", 400);
    const targetPath = deps.backupService.resolveManagedBackup(body.filename);
    return jsonResponse({ filename: body.filename, verification: deps.backupService.verifyBackup(targetPath) });
  }

  if (method === "POST" && pathname === "/api/backups/restore") {
    const body = await readJsonBody<{ filename?: string }>(req);
    if (!body.filename) return errorResponse("`filename` is required.", 400);
    deps.runtime.abortAll();
    const targetPath = deps.backupService.resolveManagedBackup(body.filename);
    const result = deps.backupService.restoreFromBackup(targetPath);
    deps.runtime.emit({ type: "system.status", status: { restorePaused: true, restoredFrom: body.filename } });
    return jsonResponse({ result, backups: deps.backupService.listBackups() });
  }

  // --- Audit & Capability Gaps ---
  if (method === "GET" && pathname === "/api/audit") {
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return jsonResponse({
      events: deps.db.listAuditEvents(Number.isFinite(limit) ? limit : 50),
      capabilityGaps: deps.memoryStore.listCapabilityGaps(),
    });
  }

  return null;
}
