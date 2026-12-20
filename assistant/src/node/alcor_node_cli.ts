import os from "node:os";
import { validateRemoteNodeId } from "../agent/orchestration/device_node_protocol.ts";
import { AlcorNodeDaemon } from "./alcor_node_daemon.ts";

export interface ParsedNodeCliArgs {
  hubUrl: string;
  nodeId: string;
  label?: string;
  token?: string;
  workspaceRoot: string;
  enablePim: boolean;
  help: boolean;
}

function defaultNodeIdFromHost(): string {
  const sanitized = os
    .hostname()
    .replace(/\.local$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 80);
  if (!sanitized || sanitized.toLowerCase() === "local") return "alcor-node";
  return sanitized;
}

export function formatAlcorNodeCliHelp(): string {
  return [
    "Alcor Outbound Thin Device Node Daemon (`alcor-node`)",
    "",
    "Usage:",
    "  bun run src/node/alcor_node_cli.ts --hub <url> --node-id <id> [options]",
    "",
    "Options:",
    "  --hub <url>         Alcor Hub HTTP/WS URL (env: ALCOR_HUB_URL)",
    "  --node-id <id>      Unique remote node ID, cannot be 'local' (env: ALCOR_NODE_ID)",
    "  --label <name>      Human-readable device label (env: ALCOR_NODE_LABEL)",
    "  --token <token>     Paired node bearer token (env: ALCOR_NODE_TOKEN)",
    "  --workspace <dir>   Default working directory for ACP tasks (env: ALCOR_NODE_WORKSPACE)",
    "  --no-pim            Disable macOS Calendar & Reminders PIM proxy on this node",
    "  -h, --help          Show this help message",
  ].join("\n");
}

/** Parses CLI arguments + `ALCOR_*` environment variables for `alcor-node`. */
export function parseAlcorNodeCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedNodeCliArgs {
  let hubUrl = env.ALCOR_HUB_URL?.trim() ?? "";
  let nodeId = env.ALCOR_NODE_ID?.trim() ?? "";
  let label = env.ALCOR_NODE_LABEL?.trim() || undefined;
  let token = env.ALCOR_NODE_TOKEN?.trim() || undefined;
  let workspaceRoot = env.ALCOR_NODE_WORKSPACE?.trim() || process.cwd();
  let enablePim = true;
  let help = false;

  const takeValue = (flag: string, inlineVal: string | undefined, idx: number): { value: string; nextIdx: number } => {
    if (inlineVal !== undefined) return { value: inlineVal, nextIdx: idx };
    const next = argv[idx + 1];
    if (next === undefined || next.startsWith("-")) {
      throw new Error(`Missing value for ${flag}.`);
    }
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--no-pim") {
      enablePim = false;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineVal = eq > 0 ? arg.slice(eq + 1) : undefined;

    switch (flag) {
      case "--hub": {
        const res = takeValue(flag, inlineVal, i);
        hubUrl = res.value.trim();
        i = res.nextIdx;
        break;
      }
      case "--node-id": {
        const res = takeValue(flag, inlineVal, i);
        nodeId = res.value.trim();
        i = res.nextIdx;
        break;
      }
      case "--label": {
        const res = takeValue(flag, inlineVal, i);
        label = res.value.trim() || undefined;
        i = res.nextIdx;
        break;
      }
      case "--token": {
        const res = takeValue(flag, inlineVal, i);
        token = res.value.trim() || undefined;
        i = res.nextIdx;
        break;
      }
      case "--workspace": {
        const res = takeValue(flag, inlineVal, i);
        workspaceRoot = res.value.trim() || workspaceRoot;
        i = res.nextIdx;
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!nodeId) {
    nodeId = defaultNodeIdFromHost();
  }

  return {
    hubUrl,
    nodeId,
    ...(label ? { label } : {}),
    ...(token ? { token } : {}),
    workspaceRoot,
    enablePim,
    help,
  };
}

if (import.meta.main) {
  try {
    const parsed = parseAlcorNodeCliArgs(process.argv.slice(2), process.env);
    if (parsed.help) {
      console.log(formatAlcorNodeCliHelp());
      process.exit(0);
    }
    if (!parsed.hubUrl) {
      console.error("Error: --hub <url> (or ALCOR_HUB_URL) is required.\n");
      console.error(formatAlcorNodeCliHelp());
      process.exit(1);
    }
    const idCheck = validateRemoteNodeId(parsed.nodeId);
    if (!idCheck.ok) {
      console.error(`Error: ${idCheck.error}`);
      process.exit(1);
    }

    const daemon = new AlcorNodeDaemon({
      hubUrl: parsed.hubUrl,
      nodeId: idCheck.nodeId,
      label: parsed.label,
      token: parsed.token,
      workspaceRoot: parsed.workspaceRoot,
      enablePim: parsed.enablePim,
      onLog: (level, message) => {
        const prefix = `[alcor-node:${idCheck.nodeId}]`;
        if (level === "error") console.error(`${prefix} ${message}`);
        else if (level === "warn") console.warn(`${prefix} ${message}`);
        else console.log(`${prefix} ${message}`);
      },
    });

    const shutdown = (sig: string) => {
      console.log(`[alcor-node:${idCheck.nodeId}] Received ${sig}, stopping daemon...`);
      daemon.stop();
      process.exit(0);
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));

    console.log(
      `[alcor-node:${idCheck.nodeId}] Connecting to ${parsed.hubUrl} (workspace=${parsed.workspaceRoot}, pim=${parsed.enablePim}, auth=${parsed.token ? "bearer_token" : "none"})`,
    );
    daemon.start();
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
