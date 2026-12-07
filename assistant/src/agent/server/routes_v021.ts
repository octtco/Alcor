import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { readWorkspaceImage, saveUploadedImage } from "../image_attachments.ts";
import { assertSafeHostReadFile, MAX_HOST_TEXT_BYTES, readSafeUtf8File } from "../tools/knowledge_tools.ts";
import type { ApiRouterDeps } from "./routes_core.ts";
import { resolveBotId } from "./bot_scope.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";

function importAttachment(workspace: NonNullable<ApiRouterDeps["workspace"]>, filename: string, content: string) {
  const name = filename.replace(/[^\p{L}\p{N}._-]/gu, "").replace(/^\.+/, "");
  const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  let safeName = "";
  for (const char of Array.from(name).slice(0, 80)) {
    // Leave room for the workspace's temporary filename suffix.
    if (Buffer.byteLength(`${stamp}-${safeName}${char}`) > 240) break;
    safeName += char;
  }
  safeName ||= "attachment";
  const file = workspace.writeFile(`inbox_files/${stamp}-${safeName}`, content);
  const fullIncluded = content.length <= 16_000;
  return { workspacePath: file.path, basename: safeName, sizeBytes: file.sizeBytes,
    preview: content.slice(0, 4_000), fullIncluded, content: fullIncluded ? content : undefined };
}

export async function handleV021Routes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const path = url.pathname, method = req.method.toUpperCase();
  if (path === "/api/workspace/import-image" && method === "POST") {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const body = await readJsonBody<{ filename?: unknown; dataBase64?: unknown } | null>(req);
    if (typeof body?.dataBase64 !== "string" || (body.filename !== undefined && typeof body.filename !== "string"))
      return errorResponse("Expected image base64 and an optional filename.", 400);
    const image = saveUploadedImage(deps.workspace.workspaceDir, {
      filename: typeof body.filename === "string" ? body.filename : "image", dataBase64: body.dataBase64,
    });
    deps.db.appendAuditEvent({ eventType: "workspace.user_imported_image", actor: "user", dataClass: "personal",
      payload: { ...image } });
    return jsonResponse({ image, url: "/api/workspace/image?path=" + encodeURIComponent(image.workspacePath) }, 201);
  }
  if (path === "/api/workspace/image" && method === "GET") {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const workspacePath = url.searchParams.get("path");
    if (!workspacePath) return errorResponse("An image path is required.", 400);
    try {
      const { bytes, attachment } = readWorkspaceImage(deps.workspace.workspaceDir, workspacePath, true);
      return new Response(bytes, { headers: { "Content-Type": attachment.mimeType,
        "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? errorResponse("Image not found.", 404)
        : errorResponse("Invalid workspace image path or file.", 400);
    }
  }
  if (method === "POST" && (path === "/api/workspace/import-upload" || path === "/api/workspace/import-local-path")) {
    if (!deps.workspace) return errorResponse("Workspace unavailable.", 503);
    const body = await readJsonBody<{ filename?: unknown; content?: unknown; hostPath?: unknown } | null>(req);
    if (path === "/api/workspace/import-upload") {
      if (typeof body?.filename !== "string" || !body.filename.trim()) return errorResponse("A filename is required.");
      if (typeof body.content !== "string" || body.content.includes("\0") || Buffer.byteLength(body.content) > MAX_HOST_TEXT_BYTES)
        return errorResponse(`Content must be text without NUL bytes and at most ${MAX_HOST_TEXT_BYTES} bytes.`);
      return jsonResponse(importAttachment(deps.workspace, body.filename, body.content), 201);
    }
    if (typeof body?.hostPath !== "string") return errorResponse("A hostPath is required.");
    const hostPath = assertSafeHostReadFile(body.hostPath, { productionDataDir: deps.db.dataDir });
    const { content, sizeBytes, truncated } = readSafeUtf8File(hostPath);
    const attachment = importAttachment(deps.workspace, basename(hostPath), content);
    deps.db.appendAuditEvent({ eventType: "workspace.user_imported_local_file", actor: "user", dataClass: "personal",
      payload: { hostPath, workspacePath: attachment.workspacePath, sizeBytes } });
    return jsonResponse({ ...attachment, hostPath, sizeBytes, truncated }, 201);
  }
  if (path === "/api/events/trigger" || path.startsWith("/api/fast-path/")) {
    const fastPath = deps.fastPath;
    if (!fastPath) return errorResponse("Fast Path unavailable.", 503);
    if (path === "/api/events/trigger" && method === "POST") {
      const { event, deduped } = fastPath.ingestTrigger(await readJsonBody(req));
      return jsonResponse({ event, deduped }, deduped ? 200 : 201);
    }
    if (path === "/api/fast-path/status" && method === "GET") return jsonResponse({ stats: fastPath.getStats() });
    if (path === "/api/fast-path/events" && method === "GET") {
      const limit = url.searchParams.get("limit");
      return jsonResponse({ events: fastPath.listEvents(limit === null ? undefined : Number(limit),
        url.searchParams.get("route") ?? undefined) });
    }
    if (path === "/api/fast-path/rules") {
      if (method === "GET") return jsonResponse({ rules: fastPath.listRules() });
      if (method === "POST") return jsonResponse({ rule: fastPath.createRule(await readJsonBody(req)) }, 201);
    }
    if (path === "/api/fast-path/threads") {
      const scopeBotId = resolveBotId(req, url, deps);
      if (method === "GET") return jsonResponse({ subscriptions: fastPath.listSubscriptions(url.searchParams.get("status") ?? undefined, scopeBotId) });
      if (method === "POST") return jsonResponse({ subscription: fastPath.subscribeThread(await readJsonBody(req), scopeBotId) }, 201);
    }
    const resource = /^\/api\/fast-path\/(rules|threads)\/([^/]+)$/.exec(path);
    if (resource) {
      const id = decodeURIComponent(resource[2]!);
      if (resource[1] === "rules") {
        if (method === "DELETE") return jsonResponse({ deleted: fastPath.deleteRule(id) });
        if (method === "PATCH") {
          const { enabled } = await readJsonBody<{ enabled: boolean }>(req);
          return jsonResponse({ rule: fastPath.toggleRule(id, enabled) });
        }
      } else {
        if (method === "DELETE") return jsonResponse({ deleted: fastPath.deleteSubscription(id) });
        if (method === "PATCH") {
          const { status } = await readJsonBody<{ status: string }>(req);
          return jsonResponse({ subscription: fastPath.updateSubscriptionStatus(id, status) });
        }
      }
    }
  }
  if (path === "/api/sandbox/status" && method === "GET") {
    const settings = deps.autonomy?.getSettings();
    return jsonResponse({ backend: deps.sandbox?.backendKind ?? "seatbelt", availableBackends: ["seatbelt"],
      probe: deps.sandbox?.getProbeResult() ?? null, workerHarnessMode: settings?.workerHarnessMode ?? "balanced_sandbox",
      sandboxMeterEnabled: settings?.sandboxMeterEnabled ?? true });
  }
  const workspace = deps.sandboxWorkspace;
  const botId = () => resolveBotId(req, url, deps);
  if (path === "/api/sandbox/deliveries" && method === "GET") {
    const scope = botId();
    const status = url.searchParams.get("status") ?? undefined;
    if (status !== undefined && !["pending", "applied", "discarded", "failed"].includes(status))
      return errorResponse("Invalid delivery status.");
    return jsonResponse({ deliveries: workspace?.listDeliveries({ botId: scope, status, spaceId: url.searchParams.get("spaceId") ?? undefined }) ?? [] });
  }
  const deliveryRoute = /^\/api\/sandbox\/deliveries\/([^/]+)\/(apply|discard)$/.exec(path);
  if (deliveryRoute && method === "POST") {
    if (!workspace) return errorResponse("Sandbox workspace unavailable.", 503);
    const id = decodeURIComponent(deliveryRoute[1]!);
    const current = workspace.getDelivery(id);
    const scope = botId();
    if (!current || !deps.spaces.getSpace(current.spaceId, scope)) return errorResponse("Sandbox delivery not found.", 404);
    if (current.status !== "pending") return errorResponse("Sandbox delivery is not pending.", 409);
    if (deliveryRoute[2] === "apply") {
      const delivery = workspace.applyDelivery(id);
      const space = deps.spaces.getSpace(delivery.spaceId);
      if (space) deps.runtime.emit({ type: "space.updated", space });
      return jsonResponse({ delivery });
    }
    const body = req.body ? await readJsonBody<{ resetSandbox?: boolean }>(req) : {};
    if (!body || (body.resetSandbox !== undefined && typeof body.resetSandbox !== "boolean"))
      return errorResponse("Invalid resetSandbox flag.");
    return jsonResponse({ delivery: workspace.discardDelivery(id, body) });
  }
  const spaceSandbox = /^\/api\/spaces\/([^/]+)\/sandbox(?:\/(propose|reset))?$/.exec(path);
  if (spaceSandbox) {
    if (!workspace) return errorResponse("Sandbox workspace unavailable.", 503);
    const id = decodeURIComponent(spaceSandbox[1]!);
    const scope = botId();
    if (!deps.spaces.getSpace(id, scope)) return errorResponse("Space not found.", 404);
    const action = spaceSandbox[2];
    if (method === "GET" && action === undefined) {
      const info = workspace.resolveContext(id);
      return jsonResponse({ info, diff: workspace.computeDiff(id), deliveries: workspace.listDeliveries({ botId: scope, spaceId: id }) });
    }
    if (method === "POST" && action === "propose") {
      const body = req.body ? await readJsonBody<{ summary?: string }>(req) : {};
      if (!body || (body.summary !== undefined && typeof body.summary !== "string")) return errorResponse("Invalid delivery summary.");
      return jsonResponse({ delivery: workspace.proposeDelivery(id, body) }, 201);
    }
    if (method === "POST" && action === "reset") return jsonResponse({ info: workspace.resetSandbox(id) });
  }
  if (path === "/api/skills" && method === "GET") {
    const scope = botId();
    return jsonResponse({ skills: deps.skills?.list(scope) ?? [] });
  }
  if (path === "/api/skills" && method === "POST")
    return jsonResponse({ skill: deps.skills!.upsert({ ...await readJsonBody<Parameters<NonNullable<ApiRouterDeps["skills"]>["upsert"]>[0]>(req), botId: botId() }) }, 201);
  const skill = /^\/api\/skills\/([^/]+)$/.exec(path);
  if (skill && method === "GET") return jsonResponse(deps.skills!.read(decodeURIComponent(skill[1]!), botId()));
  if (skill && method === "PATCH") return jsonResponse({ skill: deps.skills!.update(decodeURIComponent(skill[1]!), await readJsonBody(req), botId()) });
  if (path === "/api/wake-events" && method === "GET") {
    const scope = botId();
    return jsonResponse({ wakeEvents: deps.wakeQueue?.list(100, scope) ?? [] });
  }
  if (path === "/api/wake-events" && method === "POST")
    return jsonResponse({ wakeEvent: deps.wakeQueue!.enqueueWakeEvent({ ...await readJsonBody<Parameters<NonNullable<ApiRouterDeps["wakeQueue"]>["enqueueWakeEvent"]>[0]>(req), botId: botId() }) }, 201);
  const wake = /^\/api\/wake-events\/([^/]+)$/.exec(path);
  if (wake && method === "DELETE") return jsonResponse({ cancelled: deps.wakeQueue!.cancel(decodeURIComponent(wake[1]!), botId()) });
  return null;
}
