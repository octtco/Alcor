import path from "node:path";

export type ProviderMode = "auto" | "openai" | "mock";

export interface AssistantConfig {
  dataDir: string;
  migrationsDir: string;
  webDir: string;
  host: string;
  port: number;
  providerMode: ProviderMode;
  openaiModel: string;
  openaiBaseUrl: string;
  dailyBudgetUsd: number;
  researchDailyBudgetUsd: number;
  turnBudgetUsd: number;
  maxOutputTokens: number;
  maxBackups: number;
  maxConcurrentSessions: number;
  backupOnly: boolean;
}

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonnegativeNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback;
}

function parseProviderMode(value: string | undefined): ProviderMode {
  if (value === "openai" || value === "mock" || value === "auto") {
    return value;
  }
  return "auto";
}

export function loadConfig(argv: string[] = process.argv.slice(2), env: Record<string, string | undefined> = process.env): AssistantConfig {
  const assistantRoot = path.resolve(import.meta.dir, "..");
  const repoRoot = path.resolve(assistantRoot, "..");

  let dataDir = env.ASSISTANT_DATA_DIR
    ? path.resolve(env.ASSISTANT_DATA_DIR)
    : path.join(repoRoot, "data", "assistant");
  let host = env.ASSISTANT_HOST ?? "127.0.0.1";
  let port = parsePort(env.ASSISTANT_PORT, 3789);
  let providerMode = parseProviderMode(env.ASSISTANT_PROVIDER);
  let backupOnly = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = path.resolve(argv[i + 1]!);
      i += 1;
    } else if (arg?.startsWith("--data-dir=")) {
      dataDir = path.resolve(arg.slice("--data-dir=".length));
    } else if (arg === "--port" && argv[i + 1]) {
      port = parsePort(argv[i + 1], port);
      i += 1;
    } else if (arg?.startsWith("--port=")) {
      port = parsePort(arg.slice("--port=".length), port);
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--provider" && argv[i + 1]) {
      providerMode = parseProviderMode(argv[i + 1]);
      i += 1;
    } else if (arg?.startsWith("--provider=")) {
      providerMode = parseProviderMode(arg.slice("--provider=".length));
    } else if (arg === "--backup-only") {
      backupOnly = true;
    }
  }

  return {
    dataDir,
    migrationsDir: path.join(assistantRoot, "migrations"),
    webDir: path.join(assistantRoot, "web"),
    host,
    port,
    providerMode,
    openaiModel: env.OPENAI_MODEL ?? "gpt-4.1",
    openaiBaseUrl: (env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    dailyBudgetUsd: parsePositiveNumber(env.ASSISTANT_DAILY_BUDGET_USD, 5.0),
    researchDailyBudgetUsd: parseNonnegativeNumber(env.ASSISTANT_RESEARCH_BUDGET_USD, 0.20),
    turnBudgetUsd: parsePositiveNumber(env.ASSISTANT_TURN_BUDGET_USD, 0.5),
    maxOutputTokens: Math.floor(parsePositiveNumber(env.ASSISTANT_MAX_OUTPUT_TOKENS, 2048)),
    maxBackups: Math.floor(parsePositiveNumber(env.ASSISTANT_MAX_BACKUPS, 10)),
    maxConcurrentSessions: Math.max(2, Math.floor(parsePositiveNumber(env.ASSISTANT_MAX_CONCURRENT_SESSIONS, 3))),
    backupOnly,
  };
}
