import path from "node:path";
import { TelegramAdapter } from "./agent/channels/telegram.ts";
import { MemoryStore } from "./agent/memory.ts";
import { PersonaStore } from "./agent/persona.ts";
import { MockModelProvider } from "./agent/providers/mock.ts";
import { OpenAIResponsesProvider } from "./agent/providers/openai.ts";
import { RoutineScheduler } from "./agent/routines.ts";
import { AssistantRuntime } from "./agent/runtime.ts";
import type { ConnectionSettingsSnapshot, ConnectionSettingsUpdate } from "./agent/server/routes_core.ts";
import { createAssistantServer, type RunningAssistantServer } from "./agent/server/server.ts";
import { createHostCommandTool } from "./agent/tools/host_command.ts";
import { createPimTools, InMemoryPimBackend, MacOSPimBackend, type PimBackend } from "./agent/tools/macos_pim.ts";
import { McpManager } from "./agent/tools/mcp_client.ts";
import { createWebTools } from "./agent/tools/web_tools.ts";
import { createWorkspaceTools, ReversibleWorkspace } from "./agent/tools/workspace.ts";
import { WorkSessionManager } from "./agent/work_sessions.ts";
import { type AssistantConfig, loadConfig } from "./config.ts";
import { BackupService } from "./kernel/backup.ts";
import { BudgetLedger } from "./kernel/budget.ts";
import { CredentialBroker, type ManagedSecretName, type SecretStoreBackend } from "./kernel/cred_broker.ts";
import { KernelDatabase } from "./kernel/db.ts";
import { KernelGateway } from "./kernel/gateway.ts";
import { PermissionPolicyStore } from "./kernel/policy.ts";
import { runStartupRecovery } from "./kernel/recovery.ts";
import { SideEffectLedger } from "./kernel/side_effects.ts";
import { KernelToolGateway } from "./kernel/tool_gateway.ts";
import type { ModelProvider, RecoveryReport } from "./types.ts";

export interface BootstrappedAssistant {
  config: AssistantConfig;
  db: KernelDatabase;
  backupService: BackupService;
  credBroker: CredentialBroker;
  budgetLedger: BudgetLedger;
  gateway: KernelGateway;
  toolGateway: KernelToolGateway;
  workspace: ReversibleWorkspace;
  pimBackend: PimBackend;
  mcpManager: McpManager;
  memoryStore: MemoryStore;
  personaStore: PersonaStore;
  runtime: AssistantRuntime;
  workSessions: WorkSessionManager;
  routines: RoutineScheduler;
  telegram: TelegramAdapter | null;
  recoveryReport: RecoveryReport;
  server: RunningAssistantServer;
  shutdown: () => void;
}

function resolvePersistedOpenAIConfig(db: KernelDatabase, config: AssistantConfig): {
  model: string;
  baseUrl: string;
} {
  const model = db.getState("openai_model")?.trim() || config.openaiModel;
  const baseUrl = (db.getState("openai_base_url")?.trim() || config.openaiBaseUrl).replace(/\/+$/, "");
  return { model, baseUrl };
}

function resolvePersistedTelegramAllowedIds(db: KernelDatabase, credBroker: CredentialBroker): string[] {
  const saved = db.getState("telegram_allowed_user_ids");
  if (saved !== null) {
    return saved
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return credBroker.getTelegramAllowedUserIds();
}

function createModelProvider(
  config: AssistantConfig,
  db: KernelDatabase,
  credBroker: CredentialBroker
): ModelProvider {
  if (config.providerMode === "mock") {
    return new MockModelProvider();
  }

  const apiKey = credBroker.getOpenAIApiKey();
  if (apiKey) {
    const { model, baseUrl } = resolvePersistedOpenAIConfig(db, config);
    return new OpenAIResponsesProvider({ apiKey, model, baseUrl });
  }

  if (config.providerMode === "openai") {
    throw new Error("ASSISTANT_PROVIDER=openai requires OPENAI_API_KEY (Keychain or env).");
  }

  return new MockModelProvider();
}

/**
 * Composition root wiring Kernel (Slices 01–05) and Agent with strict one-way boundaries:
 * `kernel/` never imports from `agent/`; all external model/tool/network/credential calls pass through Kernel gates.
 */
export function bootstrapAssistant(
  config: AssistantConfig = loadConfig(),
  overrides: {
    provider?: ModelProvider;
    pimBackend?: PimBackend;
    secretStore?: SecretStoreBackend;
    env?: Record<string, string | undefined>;
    disableBackgroundTimers?: boolean;
  } = {}
): BootstrappedAssistant {
  const startedAt = new Date().toISOString();
  const env = overrides.env ?? process.env;

  const db = new KernelDatabase({
    dataDir: config.dataDir,
    migrationsDir: config.migrationsDir,
    maxBackups: config.maxBackups,
  });
  const backupService = new BackupService(db, config.maxBackups);
  const recoveryReport = runStartupRecovery(db);

  if (db.listSessions("bot").length === 0) {
    db.createSession({ kind: "bot", title: "日常对话", channel: "web" });
  }

  const credBroker = new CredentialBroker(env, {
    store: overrides.secretStore,
    dataDir: config.dataDir,
  });
  const initialProvider = overrides.provider ?? createModelProvider(config, db, credBroker);
  const budgetLedger = new BudgetLedger(db, {
    dailyLimitUsd: config.dailyBudgetUsd,
    turnLimitUsd: config.turnBudgetUsd,
  });
  const gateway = new KernelGateway({
    db,
    budget: budgetLedger,
    provider: initialProvider,
    maxOutputTokensCap: config.maxOutputTokens,
  });
  const policyStore = new PermissionPolicyStore(db);
  const sideEffectLedger = new SideEffectLedger(db);
  const toolGateway = new KernelToolGateway(db, policyStore, sideEffectLedger);

  const workspace = new ReversibleWorkspace({
    workspaceDir: path.join(config.dataDir, "workspace"),
    snapshotsDir: path.join(config.dataDir, "workspace_snapshots"),
  });
  for (const t of createWorkspaceTools(workspace)) toolGateway.registerTool(t);

  const pimBackend: PimBackend =
    overrides.pimBackend ??
    (process.platform === "darwin" && env.ASSISTANT_PIM_BACKEND !== "memory"
      ? new MacOSPimBackend()
      : new InMemoryPimBackend());
  for (const t of createPimTools(pimBackend)) toolGateway.registerTool(t);

  for (const t of createWebTools()) toolGateway.registerTool(t);
  toolGateway.registerTool(createHostCommandTool(workspace.workspaceDir));

  const mcpManager = new McpManager(db, toolGateway);
  const memoryStore = new MemoryStore(db);
  for (const t of memoryStore.createTools()) toolGateway.registerTool(t);

  const personaStore = new PersonaStore(db);
  const runtime = new AssistantRuntime({
    db,
    gateway,
    personaStore,
    toolGateway,
    maxConcurrentSessions: config.maxConcurrentSessions,
    maxOutputTokens: config.maxOutputTokens,
    contextAugmenter: (params) => memoryStore.buildContextAugmentation(params),
    onTurnCompleted: (params) => {
      if (!routines.isGlobalBackgroundPaused()) {
        memoryStore.learnFromCompletedTurn(params);
      }
    },
  });

  const workSessions = new WorkSessionManager(db, sideEffectLedger, runtime);
  for (const t of workSessions.createTools()) toolGateway.registerTool(t);

  const routines = new RoutineScheduler(db, memoryStore, pimBackend, runtime);

  let telegram: TelegramAdapter | null = null;
  let serverUrl = `http://${config.host}:${config.port}`;

  const reloadTelegramAdapter = () => {
    telegram?.stop();
    telegram = null;
    const tgToken = credBroker.getTelegramBotToken();
    if (tgToken && !overrides.disableBackgroundTimers) {
      telegram = new TelegramAdapter(
        {
          botToken: tgToken,
          allowedUserIds: resolvePersistedTelegramAllowedIds(db, credBroker),
          webBaseUrl: serverUrl,
        },
        db,
        runtime
      );
      telegram.start();
    }
  };

  const hotReloadProvider = () => {
    // When user explicitly saves/clears credentials in-app, hot-swap provider immediately
    const apiKey = credBroker.getOpenAIApiKey();
    if (apiKey) {
      const { model, baseUrl } = resolvePersistedOpenAIConfig(db, config);
      gateway.setProvider(new OpenAIResponsesProvider({ apiKey, model, baseUrl }));
    } else {
      gateway.setProvider(overrides.provider ?? new MockModelProvider());
    }
  };

  const getConnectionSettings = (): ConnectionSettingsSnapshot => {
    const openaiStatus = credBroker.getOpenAIStatus();
    const telegramStatus = credBroker.getTelegramStatus();
    const { model, baseUrl } = resolvePersistedOpenAIConfig(db, config);
    const allowedUserIds = resolvePersistedTelegramAllowedIds(db, credBroker);
    return {
      storeKind: credBroker.getStoreKind(),
      provider: gateway.getProviderInfo(),
      openai: {
        present: openaiStatus.present,
        source: openaiStatus.source,
        maskedPreview: openaiStatus.maskedPreview,
        model,
        baseUrl,
      },
      telegram: {
        present: telegramStatus.present,
        source: telegramStatus.source,
        maskedPreview: telegramStatus.maskedPreview,
        enabled: Boolean(credBroker.getTelegramBotToken()),
        allowedUserIds,
      },
    };
  };

  const updateConnectionSettings = (patch: ConnectionSettingsUpdate): ConnectionSettingsSnapshot => {
    const changedFields: string[] = [];

    if (patch.openaiModel !== undefined && patch.openaiModel.trim()) {
      db.setState("openai_model", patch.openaiModel.trim().slice(0, 80));
      changedFields.push("openai_model");
    }
    if (patch.openaiBaseUrl !== undefined && patch.openaiBaseUrl.trim()) {
      const parsed = new URL(patch.openaiBaseUrl.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("OpenAI Base URL must use http:// or https://");
      }
      db.setState("openai_base_url", patch.openaiBaseUrl.trim().replace(/\/+$/, ""));
      changedFields.push("openai_base_url");
    }
    if (patch.openaiApiKey !== undefined && patch.openaiApiKey.trim()) {
      credBroker.setManagedSecret("OPENAI_API_KEY", patch.openaiApiKey.trim());
      changedFields.push("OPENAI_API_KEY");
    }
    if (patch.telegramBotToken !== undefined && patch.telegramBotToken.trim()) {
      credBroker.setManagedSecret("TELEGRAM_BOT_TOKEN", patch.telegramBotToken.trim());
      changedFields.push("TELEGRAM_BOT_TOKEN");
    }
    if (patch.telegramAllowedUserIds !== undefined) {
      const cleaned = patch.telegramAllowedUserIds.map((s) => s.trim()).filter(Boolean);
      db.setState("telegram_allowed_user_ids", cleaned.join(","));
      changedFields.push("telegram_allowed_user_ids");
    }

    hotReloadProvider();
    reloadTelegramAdapter();

    // Never log secret values in audit events!
    db.appendAuditEvent({
      eventType: "settings.connections_updated",
      actor: "user",
      dataClass: "public",
      payload: { changedFields, storeKind: credBroker.getStoreKind() },
    });

    const snapshot = getConnectionSettings();
    runtime.emit({ type: "system.status", status: { provider: snapshot.provider, telegramEnabled: snapshot.telegram.enabled } });
    return snapshot;
  };

  const clearConnectionSecret = (secret: ManagedSecretName): ConnectionSettingsSnapshot => {
    credBroker.deleteManagedSecret(secret);
    hotReloadProvider();
    reloadTelegramAdapter();
    db.appendAuditEvent({
      eventType: "settings.secret_cleared",
      actor: "user",
      dataClass: "public",
      payload: { secret },
    });
    const snapshot = getConnectionSettings();
    runtime.emit({ type: "system.status", status: { provider: snapshot.provider, telegramEnabled: snapshot.telegram.enabled } });
    return snapshot;
  };

  const server = createAssistantServer({
    host: config.host,
    port: config.port,
    webDir: config.webDir,
    deps: {
      db,
      backupService,
      credBroker,
      gateway,
      toolGateway,
      personaStore,
      runtime,
      workSessions,
      mcpManager,
      memoryStore,
      routines,
      getConnectionSettings,
      updateConnectionSettings,
      clearConnectionSecret,
      recoveryReport,
      startedAt,
    },
  });
  serverUrl = server.url;

  reloadTelegramAdapter();

  db.appendAuditEvent({
    eventType: "system.started",
    actor: "system",
    dataClass: "public",
    payload: {
      slice: "05",
      provider: initialProvider.name,
      model: initialProvider.model,
      isMock: initialProvider.isMock,
      telegramEnabled: Boolean(credBroker.getTelegramBotToken()),
      recoveryReport,
    },
  });

  if (!overrides.disableBackgroundTimers) {
    routines.start(60_000);
    mcpManager.connectEnabledOnStartup().catch(() => undefined);
  }

  const shutdown = () => {
    telegram?.stop();
    routines.stop();
    mcpManager.closeAll();
    runtime.abortAll();
    server.stop();
    db.close();
  };

  return {
    config,
    db,
    backupService,
    credBroker,
    budgetLedger,
    gateway,
    toolGateway,
    workspace,
    pimBackend,
    mcpManager,
    memoryStore,
    personaStore,
    runtime,
    workSessions,
    routines,
    telegram,
    recoveryReport,
    server,
    shutdown,
  };
}

if (import.meta.main) {
  const config = loadConfig();

  if (config.backupOnly) {
    const db = new KernelDatabase({
      dataDir: config.dataDir,
      migrationsDir: config.migrationsDir,
      maxBackups: config.maxBackups,
    });
    const backupService = new BackupService(db, config.maxBackups);
    const info = backupService.createBackup("cli");
    console.log(`[backup] Verified consistent backup created: ${info.path} (${info.sizeBytes} bytes)`);
    db.close();
    process.exit(0);
  }

  const app = bootstrapAssistant(config);
  const p = app.gateway.getProviderInfo();
  console.log(`[assistant] Running (Slices 01–05) at ${app.server.url}`);
  console.log(`[assistant] Data dir : ${app.config.dataDir}`);
  console.log(`[assistant] Provider : ${p.name} (${p.model})${p.isMock ? " [Mock 模式 — 请在 Web 设置中配置一次 API Key]" : ""}`);
  console.log(`[assistant] Telegram : ${app.telegram ? "connected (Mac online)" : "disabled (可在 Web 设置中配置)"}`);

  const onSignal = () => {
    console.log("\n[assistant] Shutting down cleanly...");
    app.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
}
