import type { Server, ServerWebSocket } from "bun";
import { type ApiRouterDeps, handleApiRequest } from "./routes.ts";

export interface AssistantServerOptions { host: string; port: number; deps: ApiRouterDeps; apiToken?: string; }
export interface RunningAssistantServer { server: Server<undefined>; url: string; stop: () => void; }

export function isAllowedLocalOrigin(req: Request): boolean {
  const origin = req.headers.get("Origin");
  if (!origin) return true;
  try { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(origin).hostname); }
  catch { return false; }
}

function isAuthorized(req: Request, url: URL, expectedToken?: string): boolean {
  const token = expectedToken?.trim();
  if (!token) return true;
  const auth = req.headers.get("Authorization")?.trim() ?? "";
  return (auth.startsWith("Bearer ") && auth.slice(7).trim() === token) || url.searchParams.get("token")?.trim() === token;
}

export function createAssistantServer(options: AssistantServerOptions): RunningAssistantServer {
  const sockets = new Set<ServerWebSocket<undefined>>();
  const unsubscribe = options.deps.runtime.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const ws of sockets) {
      try { ws.send(payload); } catch { sockets.delete(ws); }
    }
  });

  const server = Bun.serve<undefined>({
    hostname: options.host,
    port: options.port,
    async fetch(req, bunServer) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (!isAllowedLocalOrigin(req)) return Response.json({ error: "Forbidden cross-origin request" }, { status: 403 });
        if (!isAuthorized(req, url, options.apiToken)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return bunServer.upgrade(req) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (url.pathname.startsWith("/api/")) {
        if (req.method === "GET" && url.pathname === "/api/health") return Response.json({ ok: true });
        if (req.method !== "GET" && req.method !== "HEAD" && !isAllowedLocalOrigin(req)) {
          return Response.json({ error: "Forbidden cross-origin request" }, { status: 403 });
        }
        if (!isAuthorized(req, url, options.apiToken)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        // Approval waits for the browser command (up to 60s), not just for an inbox update.
        if (req.method === "POST" && /^\/api\/inbox\/[^/]+\/approve$/.test(url.pathname)) bunServer.timeout(req, 80);
        return handleApiRequest(req, url, options.deps);
      }
      return new Response("Not Found", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "system.status", status: { online: true, provider: options.deps.gateway.getProviderInfo() } }));
      },
      message(_ws, _msg) { /* Commands use HTTP POST; WS carries server-push events. */ },
      close(ws) { sockets.delete(ws); },
    },
  });

  return {
    server,
    url: `http://${server.hostname}:${server.port}`,
    stop: () => {
      unsubscribe();
      for (const ws of sockets) { try { ws.close(); } catch { /* closing */ } }
      sockets.clear();
      server.stop(true);
    },
  };
}
