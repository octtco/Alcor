import type { ManagedSecretName } from "../../kernel/cred_broker.ts";
import type { DocKey } from "../identity.ts";
import type { ModelSettings } from "../model_settings.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import type { ApiRouterDeps } from "./routes_core.ts";

export async function handleMuseRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method.toUpperCase();

  if (path === "/api/identity" && method === "GET") {
    return jsonResponse({ documents: deps.identity.listDocuments() });
  }
  const proposal = /^\/api\/identity\/proposals\/([^/]+)\/(approve|reject)$/.exec(path);
  if (proposal && method === "POST") {
    const revision = deps.identity.resolveProposal(proposal[1]!, proposal[2] === "approve" ? "approved" : "rejected");
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision });
    if (revision.approvalId) deps.runtime.emit({ type: "inbox.updated", approvalId: revision.approvalId });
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
  if (doc && method === "GET") {
    return jsonResponse({
      docKey: doc[1],
      content: deps.identity.read(doc[1]! as DocKey),
      versions: deps.identity.listVersions(doc[1]! as DocKey),
    });
  }
  if (doc && method === "PUT") {
    const body = await readJsonBody<{ content?: string; rationale?: string }>(req);
    const revision = deps.identity.update(doc[1]! as DocKey, String(body.content ?? ""), "user_ui", body.rationale, []);
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision });
    return jsonResponse({ revision });
  }

  if (path === "/api/settings/models" && method === "GET") {
    return jsonResponse({ settings: deps.modelSettings.getSettings() });
  }
  if (path === "/api/settings/models" && method === "PUT") {
    return jsonResponse({ settings: deps.modelSettings.updateSettings(await readJsonBody<ModelSettings>(req)) });
  }
  if (path === "/api/settings/secrets" && method === "POST") {
    const body = await readJsonBody<{ key?: ManagedSecretName; value?: string }>(req);
    if (!body.key || !body.value) return errorResponse("key and value required.");
    return jsonResponse({ secret: deps.modelSettings.setSecret(body.key, body.value) });
  }
  const secret = /^\/api\/settings\/secrets\/([^/]+)$/.exec(path);
  if (secret && method === "DELETE") {
    return jsonResponse({ secret: deps.modelSettings.deleteSecret(secret[1]! as ManagedSecretName) });
  }

  if (path === "/api/chat/main" && method === "GET") {
    const session = deps.db.getOrCreatePrimaryBotSession();
    return jsonResponse({
      session,
      messages: deps.db.listMessages(session.id),
      active: deps.runtime.isSessionActive(session.id),
      activeTurn: deps.runtime.getActiveTurnSnapshot(session.id),
    });
  }

  if (path === "/api/side-chats" && method === "GET") {
    return jsonResponse({ sideChats: deps.sideChats.listSideChats(url.searchParams.get("parentSessionId") ?? undefined) });
  }
  if (path === "/api/side-chats" && method === "POST") {
    const body = await readJsonBody<Parameters<typeof deps.sideChats.createSideChat>[0]>(req);
    return jsonResponse({ sideChat: deps.sideChats.createSideChat(body) }, 201);
  }
  const distill = /^\/api\/side-chats\/([^/]+)\/distill$/.exec(path);
  if (distill && method === "POST") {
    return jsonResponse({ sideChat: await deps.sideChats.distillSideChatAuto(distill[1]!, await readJsonBody(req)) });
  }

  if (path === "/api/traces" && method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? "50");
    return jsonResponse({
      turnTraces: deps.db.listTurnTraces(limit),
      budget: deps.gateway.getBudgetSummary(),
    });
  }

  return null;
}
