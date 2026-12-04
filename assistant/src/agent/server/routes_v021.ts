import type { ApiRouterDeps } from "./routes_core.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
export async function handleV021Routes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const path = url.pathname, method = req.method.toUpperCase();
  if (path === "/api/skills" && method === "GET") return jsonResponse({ skills: deps.skills?.list() ?? [] });
  if (path === "/api/skills" && method === "POST")
    return jsonResponse({ skill: deps.skills!.upsert(await readJsonBody(req)) }, 201);
  const skill = /^\/api\/skills\/([^/]+)$/.exec(path);
  if (skill && method === "GET") return jsonResponse(deps.skills!.read(decodeURIComponent(skill[1]!)));
  if (skill && method === "PATCH") return jsonResponse({ skill: deps.skills!.update(decodeURIComponent(skill[1]!), await readJsonBody(req)) });
  if (path === "/api/wake-events" && method === "GET") return jsonResponse({ wakeEvents: deps.wakeQueue?.list() ?? [] });
  if (path === "/api/wake-events" && method === "POST")
    return jsonResponse({ wakeEvent: deps.wakeQueue!.enqueueWakeEvent(await readJsonBody(req)) }, 201);
  const wake = /^\/api\/wake-events\/([^/]+)$/.exec(path);
  if (wake && method === "DELETE") return jsonResponse({ cancelled: deps.wakeQueue!.cancel(decodeURIComponent(wake[1]!)) });
  return null;
}
