import { randomUUID } from "node:crypto";
import type { BackupService } from "../../kernel/backup.ts";
import { classifyLocalSensitivity } from "../../kernel/classifier.ts";
import type { CredentialBroker } from "../../kernel/cred_broker.ts";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { KernelGateway } from "../../kernel/gateway.ts";
import type { KernelToolGateway } from "../../kernel/tool_gateway.ts";
import type { RecoveryReport, SessionKind, StoredDataClass } from "../../types.ts";
import type { IdentityStore } from "../identity.ts";
import { readWorkspaceImage, saveUploadedImage } from "../image_attachments.ts";
import type { MemoryModule } from "../extensions/types.ts";
import type { ModelSettingsManager } from "../model_settings.ts";
import type { AssistantRuntime } from "../runtime.ts";
import type { SideChatManager } from "../side_chats.ts";
import type { ReversibleWorkspace } from "../tools/workspace.ts";
import type { WorkSessionManager } from "../work_sessions.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";

const MAX_UPLOAD_TEXT_BYTES = 1_048_576;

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
}

export interface ConnectionSettingsUpdate {
  openaiApiKey?: string;
  openaiModel?: string;
  openaiBaseUrl?: string;
}

export interface ApiRouterDeps {
  db: KernelDatabase;
  backupService: BackupService;
  credBroker: CredentialBroker;
  gateway: KernelGateway;
  toolGateway: KernelToolGateway;
  runtime: AssistantRuntime;
  workSessions: WorkSessionManager;
  memoryStore: MemoryModule;
  identity: IdentityStore;
  modelSettings: ModelSettingsManager;
  sideChats: SideChatManager;
  workspace?: ReversibleWorkspace;
  getConnectionSettings: () => ConnectionSettingsSnapshot;
  updateConnectionSettings: (update: ConnectionSettingsUpdate) => ConnectionSettingsSnapshot;
  clearConnectionSecret: (key: "OPENAI_API_KEY") => ConnectionSettingsSnapshot;
  recoveryReport: RecoveryReport;
  startedAt: string;
}

function parseDataClass(value: unknown): StoredDataClass | undefined {
  if (value === "public" || value === "personal" || value === "restricted") return value;
  return undefined;
}

function parseSessionKind(value: unknown): SessionKind {
  return value === "work" ? "work" : "bot";
}

function importWorkspaceUpload(workspace: ReversibleWorkspace, filename: string, content: string) {
  const name = filename.replace(/[^\p{L}\p{N}._-]/gu, "").replace(/^\.+/, "");
  const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  let safeName = "";
  for (const char of Array.from(name).slice(0, 80)) {
    if (Buffer.byteLength(`${stamp}-${safeName}${char}`) > 240) break;
    safeName += char;
  }
  safeName ||= "attachment";
  const file = workspace.writeFile(`inbox_files/${stamp}-${safeName}`, content);
  const fullIncluded = content.length <= 16_000;
  return {
    workspacePath: file.path,
    basename: safeName,
    sizeBytes: file.sizeBytes,
    preview: content.slice(0, 4_000),
    fullIncluded,
    content: fullIncluded ? content : undefined,
  };
}

export async function handleCoreRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  if (method === "GET" && pathname === "/api/status") {
    const provider = deps.gateway.getProviderInfo();
    const cred = deps.credBroker.getOpenAIStatus();
    const restorePaused = deps.db.getState("restore_paused") === "true";
    const restorePausedReason = deps.db.getState("restore_paused_reason") || null;
    const pauseAllBackground = deps.db.getState("pause_all_background") === "true";
    const pendingInboxCount = deps.toolGateway.ledger.listApprovals("pending").length;

    return jsonResponse({
      online: true,
      slice: "core",
      startedAt: deps.startedAt,
      provider,
      credentialSource: cred.source,
      credentialPresent: cred.present,
      budget: deps.gateway.getBudgetSummary(),
      concurrency: deps.runtime.getConcurrencyStats(),
      recovery: deps.recoveryReport,
      restorePaused,
      restorePausedReason,
      pauseAllBackground,
      pendingInboxCount,
      lastBackupAt: deps.db.getState("last_backup_at"),
      migrations: deps.db.getAppliedMigrations(),
    });
  }

  if (method === "GET" && pathname === "/api/settings/connections") {
    return jsonResponse({ connections: deps.getConnectionSettings() });
  }

  if (method === "PUT" && pathname === "/api/settings/connections") {
    const body = await readJsonBody<ConnectionSettingsUpdate>(req);
    const updated = deps.updateConnectionSettings({
      openaiApiKey: typeof body.openaiApiKey === "string" ? body.openaiApiKey : undefined,
      openaiModel: typeof body.openaiModel === "string" ? body.openaiModel : undefined,
      openaiBaseUrl: typeof body.openaiBaseUrl === "string" ? body.openaiBaseUrl : undefined,
    });
    return jsonResponse({ connections: updated });
  }

  const clearSecretMatch = /^\/api\/settings\/connections\/secret\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && clearSecretMatch) {
    const key = decodeURIComponent(clearSecretMatch[1]!);
    if (key !== "OPENAI_API_KEY") return errorResponse(`Unsupported secret key: ${key}`, 400);
    return jsonResponse({ connections: deps.clearConnectionSecret(key) });
  }

  if (method === "POST" && pathname === "/api/system/clear-restore-pause") {
    deps.db.clearRestorePause();
    deps.runtime.emit({ type: "system.status", status: { restorePaused: false } });
    return jsonResponse({ ok: true, restorePaused: false });
  }

  if (method === "POST" && pathname === "/api/system/background-pause") {
    const body = await readJsonBody<{ paused?: boolean }>(req);
    const paused = Boolean(body.paused);
    deps.db.setState("pause_all_background", String(paused));
    return jsonResponse({ ok: true, pauseAllBackground: paused });
  }

  // --- Workspace file & image attachments ---
  if (pathname === "/api/workspace/import-image" && method === "POST") {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const body = await readJsonBody<{ filename?: unknown; dataBase64?: unknown } | null>(req);
    if (typeof body?.dataBase64 !== "string" || (body.filename !== undefined && typeof body.filename !== "string")) {
      return errorResponse("Expected image base64 and an optional filename.", 400);
    }
    const image = saveUploadedImage(deps.workspace.workspaceDir, {
      filename: typeof body.filename === "string" ? body.filename : "image",
      dataBase64: body.dataBase64,
    });
    return jsonResponse({ image, url: "/api/workspace/image?path=" + encodeURIComponent(image.workspacePath) }, 201);
  }

  if (pathname === "/api/workspace/image" && method === "GET") {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const workspacePath = url.searchParams.get("path");
    if (!workspacePath) return errorResponse("An image path is required.", 400);
    try {
      const { bytes, attachment } = readWorkspaceImage(deps.workspace.workspaceDir, workspacePath, true);
      return new Response(bytes, {
        headers: {
          "Content-Type": attachment.mimeType,
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT"
        ? errorResponse("Image not found.", 404)
        : errorResponse("Invalid workspace image path or file.", 400);
    }
  }

  if (pathname === "/api/workspace/import-upload" && method === "POST") {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const body = await readJsonBody<{ filename?: unknown; content?: unknown } | null>(req);
    if (typeof body?.filename !== "string" || !body.filename.trim()) return errorResponse("A filename is required.");
    if (typeof body.content !== "string" || body.content.includes("\0") || Buffer.byteLength(body.content) > MAX_UPLOAD_TEXT_BYTES) {
      return errorResponse(`Content must be text without NUL bytes and at most ${MAX_UPLOAD_TEXT_BYTES} bytes.`);
    }
    return jsonResponse(importWorkspaceUpload(deps.workspace, body.filename, body.content), 201);
  }

  // --- Sessions ---
  if (method === "GET" && pathname === "/api/sessions") {
    const kindParam = url.searchParams.get("kind");
    const kind = kindParam === "bot" || kindParam === "work" ? kindParam : undefined;
    return jsonResponse({ sessions: deps.db.listSessions(kind) });
  }

  if (method === "POST" && pathname === "/api/sessions") {
    const body = await readJsonBody<{ title?: string; kind?: string; dataClass?: string; channel?: string }>(req);
    const session = deps.db.createSession({
      title: typeof body.title === "string" ? body.title : undefined,
      kind: parseSessionKind(body.kind),
      dataClass: parseDataClass(body.dataClass) ?? "personal",
      channel: typeof body.channel === "string" ? body.channel : "native",
    });
    return jsonResponse({ session }, 201);
  }

  const sessionMessagesMatch = /^\/api\/sessions\/([^/]+)\/(messages|steer)$/.exec(pathname);
  if (sessionMessagesMatch) {
    const sessionId = decodeURIComponent(sessionMessagesMatch[1]!);
    const isSteerRoute = sessionMessagesMatch[2] === "steer";
    const session = deps.db.getSession(sessionId);
    if (!session) return errorResponse("Session not found", 404);
    if (method === "GET" && !isSteerRoute) {
      return jsonResponse({
        session,
        messages: deps.db.listMessages(sessionId),
        active: deps.runtime.isSessionActive(sessionId),
        activeTurn: deps.runtime.getActiveTurnSnapshot(sessionId),
      });
    }

    if (method === "POST") {
      const body = await readJsonBody<{
        content?: unknown;
        images?: unknown;
        dataClass?: string;
        allowRestrictedModelEgress?: boolean;
        autoClassify?: boolean;
        steerIfActive?: boolean;
      } | null>(req);
      if (!body || (body.content !== undefined && typeof body.content !== "string")) {
        return errorResponse("`content` must be a string.", 400);
      }
      const content = typeof body.content === "string" ? body.content : "";
      const images = [];
      if (body.images !== undefined) {
        if (!Array.isArray(body.images)) return errorResponse("`images` must be an array.", 400);
        if (body.images.length && !deps.workspace) return errorResponse("Workspace unavailable.", 503);
        for (const image of body.images) {
          if (typeof image?.workspacePath !== "string") return errorResponse("Invalid image attachment.", 400);
          try {
            images.push(readWorkspaceImage(deps.workspace!.workspaceDir, image.workspacePath, false).attachment);
          } catch {
            return errorResponse("Invalid workspace image path or file.", 400);
          }
        }
      }
      if (!content.trim() && !images.length) return errorResponse("Message content cannot be empty.", 400);

      const localScan = classifyLocalSensitivity([content, ...images.map(({ basename }) => basename)].join("\n"));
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

      if (body.autoClassify === true && localScan.level === "restricted" && body.allowRestrictedModelEgress !== true) {
        return jsonResponse({
          needsRestrictedConfirm: true,
          matchedSignals: localScan.matchedSignals,
          summary: localScan.summary,
        });
      }

      const explicitClass = parseDataClass(body.dataClass);
      const effectiveClass: StoredDataClass | undefined =
        localScan.level === "restricted" ? "restricted" : explicitClass;

      const input = {
        sessionId,
        content,
        images,
        dataClass: effectiveClass,
        allowRestrictedModelEgress: body.allowRestrictedModelEgress === true,
      };
      if (isSteerRoute || (body.steerIfActive === true && deps.runtime.isSessionActive(sessionId))) {
        const { mode, session: steeredSession, userMessage, completion } = deps.runtime.steerSession(input);
        completion?.catch(() => undefined);
        return jsonResponse({ mode, session: steeredSession, userMessage, accepted: true }, 202);
      }
      const handle = deps.runtime.sendMessage(input);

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
    if (!deps.db.getSession(sessionId)) return errorResponse("Session not found", 404);
    return jsonResponse({ sessionId, aborted: deps.runtime.abortSession(sessionId) });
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

  if (method === "GET" && pathname === "/api/audit") {
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return jsonResponse({
      events: deps.db.listAuditEvents(Number.isFinite(limit) ? limit : 50),
    });
  }

  return null;
}
