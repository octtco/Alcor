import { errorResponse } from "./http_helpers.ts";
import { handleCapabilityRoutes } from "./routes_capabilities.ts";
import { type ApiRouterDeps, handleCoreRoutes } from "./routes_core.ts";
import { handleMuseRoutes } from "./routes_muse.ts";
import { handleLabRoutes } from "./routes_lab.ts";
import { handleV021Routes } from "./routes_v021.ts";
import { handleTelemetryRoutes } from "./routes_telemetry.ts";

export type { ApiRouterDeps };

/**
 * Thin REST API dispatcher composing core and capability sub-routers.
 */
export async function handleApiRequest(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response> {
  try {
    const coreRes = await handleCoreRoutes(req, url, deps);
    if (coreRes) return coreRes;

    const capRes = await handleCapabilityRoutes(req, url, deps);
    if (capRes) return capRes;

    const museRes = await handleMuseRoutes(req, url, deps);
    if (museRes) return museRes;

    const labRes = await handleLabRoutes(req, url, deps);
    if (labRes) return labRes;
    const v021Res = await handleV021Routes(req, url, deps);
    if (v021Res) return v021Res;

    const telRes = await handleTelemetryRoutes(req, url, deps);
    if (telRes) return telRes;

    return errorResponse(`API route not found: ${req.method.toUpperCase()} ${url.pathname}`, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 404 : 400;
    return errorResponse(message, status);
  }
}
