import type { ApiRouterDeps } from "./routes_core.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import { resolveBotId } from "./bot_scope.ts";
import { DEFAULT_BOT_ID, type BotRecord } from "../../types.ts";
import type { DocKey } from "../identity.ts";
import type { ModelSettings } from "../model_settings.ts";
import type { ManagedSecretName } from "../../kernel/cred_broker.ts";

function enrichBot(deps: ApiRouterDeps, bot: BotRecord) {
  const count = (table: "memories" | "spaces", filter = "") => deps.db.raw
    .query<{ count: number }, [string]>(`SELECT COUNT(*) AS count FROM ${table} WHERE bot_id=? ${filter}`)
    .get(bot.id)!.count;
  return {
    ...bot,
    primarySessionId: deps.db.getOrCreatePrimaryBotSession(bot.id).id,
    pendingApprovalsCount: deps.toolGateway.ledger.listApprovals("pending", bot.id).length,
    memoriesCount: count("memories", "AND status='active'"),
    spacesCount: count("spaces"),
  };
}

export async function handleMuseRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const path = url.pathname, method = req.method.toUpperCase();
  const botId = () => resolveBotId(req, url, deps);
  if (path === "/api/bots" && method === "GET")
    return jsonResponse({ bots: deps.db.listBots().map((bot) => enrichBot(deps, bot)) });
  if (path === "/api/bots" && method === "POST") {
    const { name, bio, colorKey } = await readJsonBody<{ name: string; bio?: string; colorKey?: string }>(req);
    const bot = deps.db.raw.transaction(() => {
      const created = deps.db.createBot({ name, bio, colorKey });
      deps.identity.listDocuments(created.id);
      return created;
    })();
    const primarySession = deps.db.getOrCreatePrimaryBotSession(bot.id);
    deps.runtime.emit({ type: "bot.updated", bot });
    return jsonResponse({ bot: enrichBot(deps, bot), primarySession }, 201);
  }
  const botRoute = /^\/api\/bots\/([^/]+)$/.exec(path);
  if (botRoute && method === "PATCH") {
    const id = decodeURIComponent(botRoute[1]!);
    const { name, bio, colorKey } = await readJsonBody<{ name?: string; bio?: string; colorKey?: string }>(req);
    const bot = deps.db.updateBot(id, {
      ...(name === undefined ? {} : { name }), ...(bio === undefined ? {} : { bio }), ...(colorKey === undefined ? {} : { colorKey }),
    });
    deps.runtime.emit({ type: "bot.updated", bot });
    return jsonResponse({ bot: enrichBot(deps, bot) });
  }
  if (botRoute && method === "DELETE") {
    const bot = deps.db.archiveBot(decodeURIComponent(botRoute[1]!));
    for (const session of deps.db.listSessions(undefined, { botId: bot.id })) deps.runtime.abortSession(session.id);
    deps.runtime.emit({ type: "bot.updated", bot });
    return jsonResponse({ bot });
  }
  if (path === "/api/identity" && method === "GET") return jsonResponse({ documents: deps.identity.listDocuments(botId()) });
  const proposal = /^\/api\/identity\/proposals\/([^/]+)\/(approve|reject)$/.exec(path);
  if (proposal && method === "POST") {
    const revision = deps.identity.resolveProposal(proposal[1]!, proposal[2] === "approve" ? "approved" : "rejected", botId());
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision, botId: revision.botId });
    if (revision.approvalId) deps.runtime.emit({ type: "inbox.updated", approvalId: revision.approvalId, botId: revision.botId });
    return jsonResponse({ revision });
  }
  const rollback = /^\/api\/identity\/([^/]+)\/rollback$/.exec(path);
  if (rollback && method === "POST") {
    const body = await readJsonBody<{ targetVersion?: number; version?: number }>(req);
    const revision = deps.identity.rollback(rollback[1]! as DocKey, Number(body.targetVersion ?? body.version), botId());
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision, botId: revision.botId });
    return jsonResponse({ revision });
  }
  const doc = /^\/api\/identity\/([^/]+)$/.exec(path);
  if (doc && method === "GET") return jsonResponse({ docKey: doc[1], content: deps.identity.read(doc[1]! as DocKey, botId()),
    versions: deps.identity.listVersions(doc[1]! as DocKey, botId()) });
  if (doc && method === "PUT") {
    const body = await readJsonBody<{ content?: string; rationale?: string }>(req);
    const revision = deps.identity.update(doc[1]! as DocKey, String(body.content ?? ""), "user_ui", body.rationale, [], botId());
    deps.runtime.emit({ type: "identity.updated", docKey: revision.docKey, revision, botId: revision.botId });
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
    const session = deps.db.getOrCreatePrimaryBotSession(botId());
    return jsonResponse({ session, messages: deps.db.listMessages(session.id),
      active: deps.runtime.isSessionActive(session.id), activeTurn: deps.runtime.getActiveTurnSnapshot(session.id) });
  }
  if (path === "/api/side-chats" && method === "GET")
    return jsonResponse({ sideChats: deps.sideChats.listSideChats(url.searchParams.get("parentSessionId") ?? undefined, botId()) });
  if (path === "/api/side-chats" && method === "POST")
    return jsonResponse({ sideChat: deps.sideChats.createSideChat({ ...await readJsonBody<Parameters<typeof deps.sideChats.createSideChat>[0]>(req), botId: botId() }) }, 201);
  const distill = /^\/api\/side-chats\/([^/]+)\/distill$/.exec(path);
  if (distill && method === "POST") return jsonResponse({ sideChat: await deps.sideChats.distillSideChatAuto(distill[1]!,
    await readJsonBody(req), botId()) });
  if (path === "/api/spaces" && method === "GET") {
    const owner = url.searchParams.get("owner") ?? "all";
    if (!["all", "user", "agent"].includes(owner)) return errorResponse("Invalid owner filter.");
    return jsonResponse({ spaces: deps.spaces.listSpaces(owner as "all" | "user" | "agent", botId()) });
  }
  if (path === "/api/spaces" && method === "POST") {
    const input = await readJsonBody<Parameters<typeof deps.spaces.createSpace>[0]>(req);
    const space = deps.spaces.createSpace({ ...input, botId: botId() });
    deps.runtime.emit({ type: "space.updated", space });
    return jsonResponse({ space }, 201);
  }
  const checklist = /^\/api\/spaces\/([^/]+)\/checklist$/.exec(path);
  if (checklist && method === "POST") {
    const body = await readJsonBody<{ checklist?: unknown }>(req);
    const space = deps.spaces.updateChecklist(checklist[1]!, body.checklist, botId());
    deps.runtime.emit({ type: "space.updated", space });
    return jsonResponse({ space });
  }
  const space = /^\/api\/spaces\/([^/]+)$/.exec(path);
  if (space && method === "GET") return jsonResponse({ detail: deps.spaces.getSpaceDetail(space[1]!, botId()) });
  if (space && method === "PATCH") {
    const patch = await readJsonBody<Parameters<typeof deps.spaces.updateSpace>[1]>(req);
    const updated = deps.spaces.updateSpace(space[1]!, patch, botId());
    deps.runtime.emit({ type: "space.updated", space: updated });
    return jsonResponse({ space: updated });
  }
  if (path === "/api/moments" && method === "GET") return jsonResponse({ moments: deps.moments.listMoments(50, botId()) });
  if (path === "/api/moments/wake" && method === "POST") {
    const body = await readJsonBody<{ kind?: "free" | "event" }>(req);
    return jsonResponse({ trace: body.kind === "free" ? await deps.moments.runFreeWake(undefined, undefined, botId()) : await deps.moments.runEventDrivenWake(undefined, botId()) });
  }
  const moment = /^\/api\/moments\/([^/]+)\/(react|side-chat|to-space)$/.exec(path);
  if (moment && method === "POST") {
    const body = await readJsonBody<{ reaction?: "resonated" | "indifferent"; parentSessionId?: string; spaceId?: string }>(req);
    if (moment[2] === "react") return jsonResponse({ moment: deps.moments.react(moment[1]!, body.reaction!, botId()) });
    if (moment[2] === "side-chat") return jsonResponse({ sideChat: deps.moments.toSideChat(moment[1]!, body.parentSessionId, botId()) });
    return jsonResponse({ detail: deps.moments.toSpace(moment[1]!, body.spaceId, botId()) });
  }
  if (path === "/api/traces" && method === "GET") {
    const scope = botId();
    const limit = Number(url.searchParams.get("limit") ?? "50");
    return jsonResponse({ turnTraces: deps.db.listTurnTraces(limit, undefined, scope), wakeTraces: deps.db.listWakeTraces(limit, scope),
      feedbackEvents: deps.feedback?.list(limit, scope) ?? [],
      auditEvents: deps.db.listAuditEvents(limit, scope), capabilityGaps: deps.memoryStore.listCapabilityGaps(scope),
      backoff: deps.db.raw.query<{ key: string; value: string }, [string]>(
        "SELECT key,value FROM system_state WHERE substr(key, 1, length(?1)) = ?1")
        .all(scope === DEFAULT_BOT_ID ? "outreach:" : `bot:${scope}:outreach:`), budget: deps.gateway.getBudgetSummary() });
  }
  if (path === "/api/system/launchd" && method === "GET")
    return jsonResponse({ status: deps.launchd.status(), preview: deps.launchd.previewPlist() });
  if (path === "/api/system/launchd/install" && method === "POST") return jsonResponse({ status: deps.launchd.install() });
  if (path === "/api/system/launchd/uninstall" && method === "POST") return jsonResponse({ status: deps.launchd.uninstall() });
  return null;
}
