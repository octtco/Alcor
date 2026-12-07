import type { PermissionMode, StoredDataClass } from "../../types.ts";
import { EgressBlockedError } from "../../kernel/gateway.ts";
import type { MemoryKind } from "../memory.ts";
import type { McpTrustLevel } from "../tools/mcp_client.ts";
import { resolveBotId } from "./bot_scope.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import type { ApiRouterDeps } from "./routes_core.ts";

function parseDataClass(value: unknown): StoredDataClass {
  return value === "public" || value === "restricted" ? value : "personal";
}

/**
 * Handles Slice 02–05 capability endpoints:
 * Inbox approvals, Work Sessions & Artifacts, Tool policies, MCP servers, Memories/Open Loops, and Routines.
 */
export async function handleCapabilityRoutes(
  req: Request,
  url: URL,
  deps: ApiRouterDeps
): Promise<Response | null> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  const botId = () => resolveBotId(req, url, deps);
  const requireApproval = (id: string, scope: string) => {
    const approval = deps.toolGateway.ledger.getApproval(id);
    if (!approval || deps.db.getSession(approval.sessionId)?.botId !== scope) throw new Error("Approval not found.");
    return approval;
  };
  const requireWork = (id: string) => {
    const session = deps.db.getSession(id);
    if (session?.kind !== "work" || session.botId !== botId()) throw new Error("Work session not found.");
  };

  // --- Inbox Approvals (Slice 02) ---
  if (method === "GET" && pathname === "/api/inbox") {
    const status = url.searchParams.get("status");
    const validStatus =
      status === "pending" || status === "approved" || status === "rejected" || status === "resolved"
        ? status
        : undefined;
    return jsonResponse({
      approvals: deps.toolGateway.ledger.listApprovals(validStatus, botId()),
      unknownExecutions: deps.toolGateway.ledger.listUnknownExecutions(botId()),
    });
  }

  const approveMatch = /^\/api\/inbox\/([^/]+)\/approve$/.exec(pathname);
  if (method === "POST" && approveMatch) {
    const id = decodeURIComponent(approveMatch[1]!);
    const body = await readJsonBody<{ note?: string; continueInChat?: boolean } | null>(req).catch(() => null) ?? {};
    const scope = botId();
    const pending = requireApproval(id, scope);
    if (pending?.details?.docKey)
      return errorResponse("Identity proposals must be approved via /api/identity/proposals/:id/approve", 400);
    if (pending?.kind === "confirmation" && !pending.toolExecutionId) {
      const approval = deps.toolGateway.ledger.resolveApproval(id, "approved", body.note);
      deps.runtime.emit({ type: "inbox.updated", approvalId: id, botId: scope });
      return jsonResponse({ approval });
    }
    const outcome = await deps.toolGateway.approveAndExecute(id, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id, botId: scope });
    if (body.continueInChat === true) {
      const targetSession = deps.db.getSession(outcome.execution.sessionId);
      const { toolName, dataClass, status, errorText } = outcome.execution;
      if (targetSession?.kind === "bot" && status === "completed") {
        const continuationPrompt = `[系统通知：用户已在对话提权卡片中批准并执行了 ${toolName}]\n执行结果：\n${outcome.outputText.slice(0, 24_000)}\n\n请基于上述已批准获取的内容，直接继续完成用户刚才的请求。`;
        try {
          const handle = deps.runtime.sendMessage({ sessionId: targetSession.id, content: continuationPrompt, dataClass,
            allowRestrictedModelEgress: deps.gateway.getChannelDataScope("companion") === "full_trust" });
          void handle.completion.catch(() => undefined);
          return jsonResponse({ outcome, continuedSessionId: targetSession.id, continuedMessageId: handle.userMessage.id });
        } catch (error) {
          if (!(error instanceof EgressBlockedError)) throw error;
          return jsonResponse({ outcome, continuationError: error.message });
        }
      }
      if (targetSession?.kind === "work") {
        const workBody = status === "completed"
          ? outcome.outputText
          : status === "unknown"
            ? `执行状态不确定（unknown）：${errorText ?? "外部操作超时或中断，请不要盲目重试，先向用户说明状态并等待核实。"}`
            : `执行失败（${status}）：${errorText ?? outcome.outputText.slice(0, 2000)}\n\n请基于该失败结果调整计划或如实汇报。`;
        const resumed = deps.workSessions.deliverApprovedToolOutput(targetSession.id, toolName, workBody);
        return jsonResponse({ outcome, continuedSessionId: targetSession.id, resumedWork: resumed.resumed });
      }
    }
    return jsonResponse({ outcome });
  }

  const rejectMatch = /^\/api\/inbox\/([^/]+)\/reject$/.exec(pathname);
  if (method === "POST" && rejectMatch) {
    const id = decodeURIComponent(rejectMatch[1]!);
    const body = await readJsonBody<{ note?: string }>(req).catch(() => ({ note: undefined }));
    const scope = botId();
    requireApproval(id, scope);
    const approval = deps.toolGateway.rejectApproval(id, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id, botId: scope });
    return jsonResponse({ approval });
  }

  const resolveUnknownMatch = /^\/api\/inbox\/([^/]+)\/resolve-unknown$/.exec(pathname);
  if (method === "POST" && resolveUnknownMatch) {
    const id = decodeURIComponent(resolveUnknownMatch[1]!);
    const body = await readJsonBody<{ outcome?: "completed" | "failed"; note?: string }>(req);
    if (body.outcome !== "completed" && body.outcome !== "failed") {
      return errorResponse("`outcome` must be 'completed' or 'failed'.", 400);
    }
    const scope = botId();
    requireApproval(id, scope);
    const res = deps.toolGateway.resolveUnknownManually(id, body.outcome, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id, botId: scope });
    return jsonResponse(res);
  }

  // --- Work Sessions & Artifacts (Slice 03) ---
  if (method === "GET" && pathname === "/api/work") {
    const scope = botId();
    const sessions = deps.db.listSessions("work", { botId: scope });
    const artifacts = deps.workSessions.listArtifacts(undefined, scope);
    return jsonResponse({ sessions, artifacts });
  }

  if (method === "POST" && pathname === "/api/work/spawn") {
    const body = await readJsonBody<{
      parentSessionId?: string;
      title?: string;
      goal?: string;
      dataClass?: string;
      profile?: "general" | "coding";
      spaceId?: string;
    }>(req);
    if (!body.title?.trim() || !body.goal?.trim()) {
      return errorResponse("`title` and `goal` are required.", 400);
    }
    const { workSession, completion } = deps.workSessions.spawnWorkSession({
      botId: botId(),
      parentSessionId: body.parentSessionId ?? null,
      title: body.title,
      goal: body.goal,
      dataClass: parseDataClass(body.dataClass),
      profile: body.profile,
      spaceId: body.spaceId,
    });
    if (url.searchParams.get("sync") === "true") {
      await completion;
      return jsonResponse({ detail: deps.workSessions.getWorkSessionDetail(workSession.id) }, 201);
    }
    completion.catch(() => undefined);
    return jsonResponse({ workSession }, 202);
  }

  const workDetailMatch = /^\/api\/work\/([^/]+)$/.exec(pathname);
  if (method === "GET" && workDetailMatch) {
    const id = decodeURIComponent(workDetailMatch[1]!);
    requireWork(id);
    return jsonResponse({ detail: deps.workSessions.getWorkSessionDetail(id) });
  }

  const workCtrlMatch = /^\/api\/work\/([^/]+)\/control$/.exec(pathname);
  if (method === "POST" && workCtrlMatch) {
    const id = decodeURIComponent(workCtrlMatch[1]!);
    const body = await readJsonBody<{ action?: string; note?: string }>(req);
    if (
      body.action !== "update" &&
      body.action !== "pause" &&
      body.action !== "cancel" &&
      body.action !== "resume"
    ) {
      return errorResponse("`action` must be update | pause | cancel | resume.", 400);
    }
    requireWork(id);
    const result = deps.workSessions.controlWorkSession(id, body.action, body.note);
    return jsonResponse({ result });
  }

  if (method === "GET" && pathname === "/api/artifacts") {
    const sessionId = url.searchParams.get("sessionId") ?? undefined;
    return jsonResponse({ artifacts: deps.workSessions.listArtifacts(sessionId, botId()) });
  }

  // --- Tool Policies (Slice 02) ---
  if (method === "GET" && pathname === "/api/tools") {
    return jsonResponse({
      tools: deps.toolGateway.listDescriptors(true),
      rules: deps.toolGateway.policy.listRules(),
    });
  }

  const toolPolicyMatch = /^\/api\/tools\/([^/]+)\/policy$/.exec(pathname);
  if (method === "PUT" && toolPolicyMatch) {
    const name = decodeURIComponent(toolPolicyMatch[1]!);
    const descriptor = deps.toolGateway.getDescriptor(name);
    if (!descriptor) return errorResponse(`Tool not found: ${name}`, 404);
    const body = await readJsonBody<{ mode?: PermissionMode; enabled?: boolean }>(req);
    const mode = body.mode ?? descriptor.defaultPermission;
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
    const rule = deps.toolGateway.policy.setRule(descriptor, { mode, enabled });
    return jsonResponse({ rule, tools: deps.toolGateway.listDescriptors(true) });
  }

  // --- Two-Tier MCP Servers (Slice 03) ---
  if (method === "GET" && pathname === "/api/mcp") {
    return jsonResponse({ servers: deps.mcpManager.listServers() });
  }

  if (method === "POST" && pathname === "/api/mcp") {
    const body = await readJsonBody<{
      name?: string;
      command?: string;
      args?: string[];
      envKeys?: string[];
      trustLevel?: McpTrustLevel;
      hostPermissionsNote?: string;
    }>(req);
    const server = deps.mcpManager.registerServer({
      name: String(body.name ?? ""),
      command: String(body.command ?? ""),
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      envKeys: Array.isArray(body.envKeys) ? body.envKeys.map(String) : [],
      trustLevel: body.trustLevel === "audited_local" ? "audited_local" : "untrusted_third_party",
      hostPermissionsNote: body.hostPermissionsNote,
    });
    return jsonResponse({ server, servers: deps.mcpManager.listServers() }, 201);
  }

  const mcpEnableMatch = /^\/api\/mcp\/([^/]+)\/enable$/.exec(pathname);
  if (method === "POST" && mcpEnableMatch) {
    const id = decodeURIComponent(mcpEnableMatch[1]!);
    const res = await deps.mcpManager.enableServer(id);
    return jsonResponse({ ...res, servers: deps.mcpManager.listServers() });
  }

  const mcpDisableMatch = /^\/api\/mcp\/([^/]+)\/disable$/.exec(pathname);
  if (method === "POST" && mcpDisableMatch) {
    const id = decodeURIComponent(mcpDisableMatch[1]!);
    const server = deps.mcpManager.disableServer(id);
    return jsonResponse({ server, servers: deps.mcpManager.listServers() });
  }

  const mcpDeleteMatch = /^\/api\/mcp\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && mcpDeleteMatch) {
    const id = decodeURIComponent(mcpDeleteMatch[1]!);
    deps.mcpManager.deleteServer(id);
    return jsonResponse({ ok: true, servers: deps.mcpManager.listServers() });
  }

  // --- Bidirectional Growth: Memories, Corrections & Open Loops (Slice 04) ---
  if (method === "GET" && pathname === "/api/memories") {
    const scope = botId();
    const q = url.searchParams.get("q");
    const kind = url.searchParams.get("kind") as MemoryKind | null;
    const memories = q
      ? deps.memoryStore.searchMemories(q, { botId: scope, kinds: kind ? [kind] : undefined, maxDataClass: "restricted", limit: 30 })
      : deps.memoryStore.listMemories({ botId: scope, kind: kind ?? undefined, status: "active" });
    return jsonResponse({
      memories,
      corrections: deps.memoryStore.listCorrections(scope),
    });
  }

  if (method === "POST" && pathname === "/api/memories") {
    const body = await readJsonBody<{
      kind?: MemoryKind;
      content?: string;
      scope?: string;
      confirmation?: "inferred" | "confirmed";
      dataClass?: string;
    }>(req);
    const res = deps.memoryStore.addMemory({
      botId: botId(),
      kind: body.kind ?? "preference",
      content: String(body.content ?? ""),
      scope: body.scope ?? null,
      confirmation: body.confirmation ?? "confirmed",
      dataClass: parseDataClass(body.dataClass),
    });
    return jsonResponse(res, res.memory ? 201 : 200);
  }

  const memCorrectMatch = /^\/api\/memories\/([^/]+)\/correct$/.exec(pathname);
  if (method === "POST" && memCorrectMatch) {
    const id = decodeURIComponent(memCorrectMatch[1]!);
    const body = await readJsonBody<{ correctedTruth?: string }>(req).catch(() => ({ correctedTruth: undefined }));
    const res = deps.memoryStore.correctMemory(id, { correctedTruth: body.correctedTruth }, botId());
    return jsonResponse(res);
  }

  const memPurgeMatch = /^\/api\/memories\/([^/]+)\/privacy-purge$/.exec(pathname);
  if (method === "DELETE" && memPurgeMatch) {
    const id = decodeURIComponent(memPurgeMatch[1]!);
    return jsonResponse(deps.memoryStore.privacyPurgeMemory(id, botId()));
  }

  const memFeedbackMatch = /^\/api\/memories\/([^/]+)\/feedback$/.exec(pathname);
  if (method === "POST" && memFeedbackMatch) {
    const id = decodeURIComponent(memFeedbackMatch[1]!);
    const body = await readJsonBody<{ outcome?: "helpful" | "unhelpful"; counterExample?: string }>(req);
    if (body.outcome !== "helpful" && body.outcome !== "unhelpful") {
      return errorResponse("`outcome` must be 'helpful' or 'unhelpful'.", 400);
    }
    return jsonResponse({ memory: deps.memoryStore.recordLessonOutcome(id, body.outcome, body.counterExample, botId()) });
  }

  if (method === "GET" && pathname === "/api/open-loops") {
    return jsonResponse({ loops: deps.memoryStore.listOpenLoops(undefined, botId()) });
  }

  if (method === "POST" && pathname === "/api/open-loops") {
    const body = await readJsonBody<{ title?: string; details?: string; dueAt?: string }>(req);
    if (!body.title?.trim()) return errorResponse("`title` is required.", 400);
    const loop = deps.memoryStore.addOpenLoop({
      botId: botId(),
      title: body.title,
      details: body.details,
      dueAt: body.dueAt ?? null,
      confirmation: "confirmed",
    });
    return jsonResponse({ loop }, 201);
  }

  const loopPatchMatch = /^\/api\/open-loops\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && loopPatchMatch) {
    const id = decodeURIComponent(loopPatchMatch[1]!);
    const body = await readJsonBody<{ status?: "open" | "done" | "dismissed" }>(req);
    if (body.status !== "open" && body.status !== "done" && body.status !== "dismissed") {
      return errorResponse("`status` must be open | done | dismissed.", 400);
    }
    return jsonResponse({ loop: deps.memoryStore.updateOpenLoopStatus(id, body.status, botId()) });
  }

  // --- Proactive Routines (Slice 05) ---
  if (method === "GET" && pathname === "/api/routines") {
    return jsonResponse({
      pauseAllBackground: deps.routines.isGlobalBackgroundPaused(),
      routines: deps.routines.listRoutines(),
      runs: deps.routines.listRuns(30),
    });
  }

  const routineToggleMatch = /^\/api\/routines\/([^/]+)\/toggle$/.exec(pathname);
  if (method === "POST" && routineToggleMatch) {
    const id = decodeURIComponent(routineToggleMatch[1]!);
    const body = await readJsonBody<{ enabled?: boolean }>(req);
    const routine = deps.routines.toggleRoutine(id, Boolean(body.enabled));
    return jsonResponse({ routine, routines: deps.routines.listRoutines() });
  }

  const routineRunMatch = /^\/api\/routines\/([^/]+)\/run-now$/.exec(pathname);
  if (method === "POST" && routineRunMatch) {
    const id = decodeURIComponent(routineRunMatch[1]!);
    const run = await deps.routines.runNow(id);
    return jsonResponse({ run, runs: deps.routines.listRuns(30) });
  }

  return null;
}
