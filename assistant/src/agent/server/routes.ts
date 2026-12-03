import { errorResponse } from "./http_helpers.ts";
import { handleCapabilityRoutes } from "./routes_capabilities.ts";
import { type ApiRouterDeps, handleCoreRoutes } from "./routes_core.ts";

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

    return errorResponse(`API route not found: ${req.method.toUpperCase()} ${url.pathname}`, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 404 : 400;
    return errorResponse(message, status);
  }
}
