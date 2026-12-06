import type { ApiRouterDeps } from "./routes_core.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import type { DocKey } from "../identity.ts";
import type { ModelSettings } from "../model_settings.ts";
import type { ManagedSecretName } from "../../kernel/cred_broker.ts";

export async function handleMuseRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const path = url.pathname, method = req.method.toUpperCase();
  if (path === "/api/identity" && method === "GET") return jsonResponse({ documents: deps.identity.listDocuments() });
  const proposal = /^\/api\/identity\/proposals\/([^/]+)\/(approve|reject)$/.exec(path);
  if (proposal && method === "POST") {
    const revision = deps.identity.resolveProposal(proposal[1]!, proposal[2] === "approve" ? "approved" : "rejected");
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision });
    return jsonResponse({ revision });
  }
  const rollback = /^\/api\/identity\/([^/]+)\/rollback$/.exec(path);
  if (rollback && method === "POST") {
    const body = await readJsonBody<{ targetVersion?: number; version?: number }>(req);
    const revision = deps.identity.rollback(rollback[1]! as DocKey, Number(body.targetVersion ?? body.version));
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision });
    return jsonResponse({ revision });
  }
  const doc = /^\/api\/identity\/([^/]+)$/.exec(path);
  if (doc && method === "GET") return jsonResponse({ docKey: doc[1], content: deps.identity.read(doc[1]! as DocKey),
    versions: deps.identity.listVersions(doc[1]! as DocKey) });
  if (doc && method === "PUT") {
    const body = await readJsonBody<{ content?: string; rationale?: string }>(req);
    const revision = deps.identity.update(doc[1]! as DocKey, String(body.content ?? ""), "user_ui", body.rationale);
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision });
    return jsonResponse({ revision });
  }
  if (path === "/api/settings/models" && method === "GET") return jsonResponse({ settings: deps.modelSettings.getSettings() });
  if (path === "/api/settings/autonomy" && method === "GET") return jsonResponse({ settings: deps.autonomy?.getSettings() });
  if (path === "/api/settings/autonomy" && method === "PUT")
    return jsonResponse({ settings: deps.autonomy?.updateSettings(await readJsonBody(req)) });
  if (path === "/api/settings/models" && method === "PUT")
    return jsonResponse({ settings: deps.modelSettings.updateSettings(await readJsonBody<ModelSettings>(req)) });
  if (path === "/api/settings/secrets" && method === "POST") {
    const body = await readJsonBody<{ key?: ManagedSecretName; value?: string }>(req);
    if (!body.key || !body.value) return errorResponse("key and value required.");
    return jsonResponse({ secret: deps.modelSettings.setSecret(body.key, body.value) });
  }
  const secret = /^\/api\/settings\/secrets\/([^/]+)$/.exec(path);
  if (secret && method === "DELETE") return jsonResponse({ secret: deps.modelSettings.deleteSecret(secret[1]! as ManagedSecretName) });
  if (path === "/api/chat/main" && method === "GET") {
    const session = deps.db.getOrCreatePrimaryBotSession();
    return jsonResponse({ session, messages: deps.db.listMessages(session.id),
      active: deps.runtime.isSessionActive(session.id), activeTurn: deps.runtime.getActiveTurnSnapshot(session.id) });
  }
  if (path === "/api/side-chats" && method === "GET")
    return jsonResponse({ sideChats: deps.sideChats.listSideChats(url.searchParams.get("parentSessionId") ?? undefined) });
  if (path === "/api/side-chats" && method === "POST")
    return jsonResponse({ sideChat: deps.sideChats.createSideChat(await readJsonBody(req) as Parameters<typeof deps.sideChats.createSideChat>[0]) }, 201);
  const distill = /^\/api\/side-chats\/([^/]+)\/distill$/.exec(path);
  if (distill && method === "POST") return jsonResponse({ sideChat: deps.sideChats.distillSideChat(distill[1]!,
    await readJsonBody(req) as Parameters<typeof deps.sideChats.distillSideChat>[1]) });
  if (path === "/api/spaces" && method === "GET") {
    const owner = url.searchParams.get("owner") ?? "all";
    if (!["all", "user", "agent"].includes(owner)) return errorResponse("Invalid owner filter.");
    return jsonResponse({ spaces: deps.spaces.listSpaces(owner as "all" | "user" | "agent") });
  }
  if (path === "/api/spaces" && method === "POST") {
    const input = await readJsonBody<Parameters<typeof deps.spaces.createSpace>[0]>(req);
    const space = deps.spaces.createSpace(input);
    deps.runtime.emit({ type: "space.updated", space });
    return jsonResponse({ space }, 201);
  }
  const checklist = /^\/api\/spaces\/([^/]+)\/checklist$/.exec(path);
  if (checklist && method === "POST") {
    const body = await readJsonBody<{ checklist?: unknown }>(req);
    const space = deps.spaces.updateChecklist(checklist[1]!, body.checklist);
    deps.runtime.emit({ type: "space.updated", space });
    return jsonResponse({ space });
  }
  const space = /^\/api\/spaces\/([^/]+)$/.exec(path);
  if (space && method === "GET") return jsonResponse({ detail: deps.spaces.getSpaceDetail(space[1]!) });
  if (space && method === "PATCH") {
    const patch = await readJsonBody<Parameters<typeof deps.spaces.updateSpace>[1]>(req);
    const updated = deps.spaces.updateSpace(space[1]!, patch);
    deps.runtime.emit({ type: "space.updated", space: updated });
    return jsonResponse({ space: updated });
  }
  if (path === "/api/moments" && method === "GET") return jsonResponse({ moments: deps.moments.listMoments() });
  if (path === "/api/moments/wake" && method === "POST") {
    const body = await readJsonBody<{ kind?: "free" | "event" }>(req);
    return jsonResponse({ trace: body.kind === "free" ? await deps.moments.runFreeWake() : deps.moments.runEventDrivenWake() });
  }
  const moment = /^\/api\/moments\/([^/]+)\/(react|side-chat|to-space)$/.exec(path);
  if (moment && method === "POST") {
    const body = await readJsonBody<{ reaction?: "resonated" | "indifferent"; parentSessionId?: string; spaceId?: string }>(req);
    if (moment[2] === "react") return jsonResponse({ moment: deps.moments.react(moment[1]!, body.reaction!) });
    if (moment[2] === "side-chat") return jsonResponse({ sideChat: deps.moments.toSideChat(moment[1]!, body.parentSessionId) });
    return jsonResponse({ detail: deps.moments.toSpace(moment[1]!, body.spaceId) });
  }
  if (path === "/api/traces" && method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? "50");
    return jsonResponse({ turnTraces: deps.db.listTurnTraces(limit), wakeTraces: deps.db.listWakeTraces(limit),
      feedbackEvents: deps.feedback?.list(limit) ?? [],
      auditEvents: deps.db.listAuditEvents(limit), capabilityGaps: deps.memoryStore.listCapabilityGaps(),
      backoff: deps.db.raw.query<{ key: string; value: string }, []>(
        "SELECT key,value FROM system_state WHERE key LIKE 'outreach:%'").all(), budget: deps.gateway.getBudgetSummary() });
  }
  if (path === "/api/system/launchd" && method === "GET")
    return jsonResponse({ status: deps.launchd.status(), preview: deps.launchd.previewPlist() });
  if (path === "/api/system/launchd/install" && method === "POST") return jsonResponse({ status: deps.launchd.install() });
  if (path === "/api/system/launchd/uninstall" && method === "POST") return jsonResponse({ status: deps.launchd.uninstall() });
  return null;
}
