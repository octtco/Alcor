import fs from "node:fs";
import path from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { type ApiRouterDeps, handleApiRequest } from "./routes.ts";
import { resolveBotId, eventBotId } from "./bot_scope.ts";
import type { TrialGuard } from "../../kernel/trial_guard.ts";

export interface AssistantServerOptions {
  host: string;
  port: number;
  webDir: string;
  deps: ApiRouterDeps;
  trialGuard?: TrialGuard;
  apiToken?: string;
}

export interface RunningAssistantServer {
  server: Server<{ botId: string }>;
  url: string;
  stop: () => void;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function isAllowedLocalOrigin(req: Request): boolean {
  const origin = req.headers.get("Origin");
  if (!origin) return true;
  try { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(origin).hostname); }
  catch { return false; }
}

function isAuthorizedByApiToken(req: Request, url: URL, expectedToken?: string): boolean {
  const token = expectedToken?.trim();
  if (!token) return true;
  const auth = req.headers.get("Authorization")?.trim() ?? "";
  if (auth.startsWith("Bearer ") && auth.slice(7).trim() === token) return true;
  if (url.searchParams.get("token")?.trim() === token) return true;
  return false;
}

function serveStaticFile(webDir: string, pathname: string): Response {
  const safeRelative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(webDir);
  const candidate = path.resolve(resolvedRoot, safeRelative);

  // Prevent directory traversal outside `webDir`
  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    return new Response("Forbidden", { status: 403 });
  }

  let filePath = candidate;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // Fallback to index.html for SPA paths without file extensions
    if (!path.extname(safeRelative)) {
      filePath = path.join(resolvedRoot, "index.html");
    } else {
      return new Response("Not Found", { status: 404 });
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  return new Response(Bun.file(filePath), {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": ext === ".html" ? "no-cache" : "no-store",
    },
  });
}

/**
 * Thin Bun.serve HTTP + WebSocket transport adapter.
 * Subscribes to `AssistantRuntime` events and fans them out to connected WebSocket clients.
 */
export function createAssistantServer(options: AssistantServerOptions): RunningAssistantServer {
  const sockets = new Set<ServerWebSocket<{ botId: string }>>();

  const unsubscribe = options.deps.runtime.subscribe((event) => {
    const botId = eventBotId(event, options.deps);
    const serialized = JSON.stringify(event);
    for (const ws of sockets) {
      if (botId !== null && ws.data.botId !== botId) continue;
      try {
        ws.send(serialized);
      } catch {
        sockets.delete(ws);
      }
    }
  });

  const server = Bun.serve<{ botId: string }>({
    hostname: options.host,
    port: options.port,
    async fetch(req, bunServer) {
      const url = new URL(req.url);

      if (url.pathname === "/ws") {
        if (!isAllowedLocalOrigin(req)) return Response.json({ error: "Forbidden cross-origin request" }, { status: 403 });
        if (!isAuthorizedByApiToken(req, url, options.apiToken)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        let botId: string;
        try { botId = resolveBotId(req, url, options.deps); }
        catch { return Response.json({ error: "Bot not found." }, { status: 404 }); }
        const upgraded = bunServer.upgrade(req, { data: { botId } });
        if (upgraded) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }

      if (url.pathname.startsWith("/api/")) {
        if (req.method === "GET" && url.pathname === "/api/health") {
          return Response.json({ ok: true });
        }
        if (req.method !== "GET" && req.method !== "HEAD" && !isAllowedLocalOrigin(req))
          return Response.json({ error: "Forbidden cross-origin request" }, { status: 403 });
        if (!isAuthorizedByApiToken(req, url, options.apiToken))
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        const kernelResponse = await options.trialGuard?.handleRequest(req, url);
        if (kernelResponse) return kernelResponse;
        return handleApiRequest(req, url, options.deps);
      }

      return serveStaticFile(options.webDir, url.pathname);
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(
          JSON.stringify({
            type: "system.status",
            status: {
              online: true,
              provider: options.deps.gateway.getProviderInfo(),
            },
          })
        );
      },
      message(_ws, _message) {
        // Slice 01 uses HTTP POST for commands & WS for server-push streaming events
      },
      close(ws) {
        sockets.delete(ws);
      },
    },
  });

  const url = `http://${server.hostname}:${server.port}`;

  return {
    server,
    url,
    stop: () => {
      unsubscribe();
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      sockets.clear();
      server.stop(true);
    },
  };
}
