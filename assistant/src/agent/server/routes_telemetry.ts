import type { TelemetryEventCategory, TelemetryEventInput, TelemetryPlatform } from "../../kernel/telemetry.ts";
import type { TelemetryTaskKind } from "../../types.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import type { ApiRouterDeps } from "./routes_core.ts";

/**
 * Local-first Telemetry & Execution Observability routes:
 * - POST /api/telemetry/events      (batch or single UI click / interaction ingestion)
 * - GET  /api/telemetry/summary     (per-task token/cost, tool latencies, top clicks, upgrade signals)
 * - GET  /api/telemetry/traces      (ordered execution waterfalls by trace_id)
 * - GET  /api/telemetry/events      (recent scrubbed interaction events)
 * - GET  /api/telemetry/export      (NDJSON export for offline analysis / self-evolution)
 */
export async function handleTelemetryRoutes(
  req: Request,
  url: URL,
  deps: ApiRouterDeps
): Promise<Response | null> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  if (!pathname.startsWith("/api/telemetry")) return null;
  if (!deps.telemetry) return errorResponse("Telemetry unavailable", 503);

  if (method === "POST" && pathname === "/api/telemetry/events") {
    const body = await readJsonBody<{ events?: TelemetryEventInput[]; event?: TelemetryEventInput } | TelemetryEventInput>(req);
    let list: TelemetryEventInput[] = [];
    if (body && typeof body === "object" && "events" in body && Array.isArray(body.events)) {
      list = body.events;
    } else if (body && typeof body === "object" && "event" in body && body.event) {
      list = [body.event];
    } else if (body && typeof body === "object" && "eventName" in body && typeof body.eventName === "string") {
      list = [body];
    }
    if (list.length === 0) return errorResponse("Provide `events` array or `eventName`.", 400);
    const result = deps.telemetry.recordEvents(list);
    return jsonResponse({ ok: true, ...result }, 202);
  }

  if (method === "GET" && pathname === "/api/telemetry/summary") {
    const hours = Number(url.searchParams.get("hours") ?? "168");
    const summary = deps.telemetry.getSummary(Number.isFinite(hours) && hours > 0 ? hours : 168);
    return jsonResponse({ summary });
  }

  if (method === "GET" && pathname === "/api/telemetry/traces") {
    const limit = Number(url.searchParams.get("limit") ?? "25");
    const taskKind = (url.searchParams.get("taskKind") ?? undefined) as TelemetryTaskKind | undefined;
    const traces = deps.telemetry.listRecentTraces(Number.isFinite(limit) ? limit : 25, taskKind);
    return jsonResponse({ traces });
  }

  if (method === "GET" && pathname === "/api/telemetry/events") {
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const category = (url.searchParams.get("category") ?? undefined) as TelemetryEventCategory | undefined;
    const surface = url.searchParams.get("surface") ?? undefined;
    const platform = (url.searchParams.get("platform") ?? undefined) as TelemetryPlatform | undefined;
    const eventName = url.searchParams.get("eventName") ?? undefined;
    const events = deps.telemetry.listRecentEvents(Number.isFinite(limit) ? limit : 100, {
      category,
      surface,
      platform,
      eventName,
    });
    return jsonResponse({ events });
  }

  if (method === "GET" && pathname === "/api/telemetry/export") {
    const rawKind = url.searchParams.get("kind") ?? "all";
    const kind = rawKind === "spans" || rawKind === "events" ? rawKind : "all";
    const limit = Number(url.searchParams.get("limit") ?? "2000");
    const ndjson = deps.telemetry.exportJsonl(kind, Number.isFinite(limit) ? limit : 2000);
    return new Response(ndjson, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Content-Disposition": `attachment; filename="personal-agent-telemetry-${kind}.jsonl"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return errorResponse("Telemetry route not found", 404);
}
