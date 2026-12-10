import { EgressBlockedError } from "../../kernel/gateway.ts";
import type { PermissionMode, StoredDataClass } from "../../types.ts";
import type { MemoryKind } from "../memory.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import type { ApiRouterDeps } from "./routes_core.ts";

function parseDataClass(value: unknown): StoredDataClass {
  return value === "public" || value === "restricted" ? value : "personal";
}

export async function handleCapabilityRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  const requireApproval = (id: string) => {
    const approval = deps.toolGateway.ledger.getApproval(id);
    if (!approval) throw new Error("Approval not found.");
    return approval;
  };
  const requireWork = (id: string) => {
    const session = deps.db.getSession(id);
    if (session?.kind !== "work") throw new Error("Work session not found.");
  };

  // --- Inbox Approvals ---
  if (method === "GET" && pathname === "/api/inbox") {
    const status = url.searchParams.get("status");
    const validStatus =
      status === "pending" || status === "approved" || status === "rejected" || status === "resolved"
        ? status
        : undefined;
    return jsonResponse({
      approvals: deps.toolGateway.ledger.listApprovals(validStatus),
      unknownExecutions: deps.toolGateway.ledger.listUnknownExecutions(),
    });
  }

  const approveMatch = /^\/api\/inbox\/([^/]+)\/approve$/.exec(pathname);
  if (method === "POST" && approveMatch) {
    const id = decodeURIComponent(approveMatch[1]!);
    const body = await readJsonBody<{ note?: string; continueInChat?: boolean } | null>(req).catch(() => null) ?? {};
    const pending = requireApproval(id);
    if (pending.details?.docKey) {
      return errorResponse("Identity proposals must be approved via /api/identity/proposals/:id/approve", 400);
    }
    if (pending.kind === "confirmation" && !pending.toolExecutionId) {
      const approval = deps.toolGateway.ledger.resolveApproval(id, "approved", body.note);
      deps.runtime.emit({ type: "inbox.updated", approvalId: id });
      return jsonResponse({ approval });
    }
    const outcome = await deps.toolGateway.approveAndExecute(id, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id });
    if (body.continueInChat === true) {
      const targetSession = deps.db.getSession(outcome.execution.sessionId);
      const { toolName, dataClass, status, errorText } = outcome.execution;
      if (targetSession?.kind === "bot" && status === "completed") {
        const continuationPrompt = `[系统通知：用户已在对话提权卡片中批准并执行了 ${toolName}]\n执行结果：\n${outcome.outputText.slice(0, 24_000)}\n\n请基于上述已批准获取的内容，直接继续完成用户刚才的请求。`;
        try {
          const handle = deps.runtime.sendMessage({
            sessionId: targetSession.id,
            content: continuationPrompt,
            dataClass,
            allowRestrictedModelEgress: deps.gateway.getChannelDataScope("companion") === "full_trust",
          });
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
    requireApproval(id);
    const approval = deps.toolGateway.rejectApproval(id, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id });
    return jsonResponse({ approval });
  }

  const resolveUnknownMatch = /^\/api\/inbox\/([^/]+)\/resolve-unknown$/.exec(pathname);
  if (method === "POST" && resolveUnknownMatch) {
    const id = decodeURIComponent(resolveUnknownMatch[1]!);
    const body = await readJsonBody<{ outcome?: "completed" | "failed"; note?: string }>(req);
    if (body.outcome !== "completed" && body.outcome !== "failed") {
      return errorResponse("`outcome` must be 'completed' or 'failed'.", 400);
    }
    requireApproval(id);
    const res = deps.toolGateway.resolveUnknownManually(id, body.outcome, body.note);
    deps.runtime.emit({ type: "inbox.updated", approvalId: id });
    return jsonResponse(res);
  }

  // --- Work Sessions ---
  if (method === "GET" && pathname === "/api/work") {
    return jsonResponse({
      sessions: deps.db.listSessions("work"),
      artifacts: deps.workSessions.listArtifacts(),
    });
  }

  if (method === "POST" && pathname === "/api/work/spawn") {
    const body = await readJsonBody<{
      parentSessionId?: string;
      title?: string;
      goal?: string;
      dataClass?: string;
    }>(req);
    if (!body.title?.trim() || !body.goal?.trim()) {
      return errorResponse("`title` and `goal` are required.", 400);
    }
    const { workSession, completion } = deps.workSessions.spawnWorkSession({
      parentSessionId: body.parentSessionId ?? null,
      title: body.title,
      goal: body.goal,
      dataClass: parseDataClass(body.dataClass),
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
    if (body.action !== "update" && body.action !== "pause" && body.action !== "cancel" && body.action !== "resume") {
      return errorResponse("`action` must be update | pause | cancel | resume.", 400);
    }
    requireWork(id);
    return jsonResponse({ result: deps.workSessions.controlWorkSession(id, body.action, body.note) });
  }

  if (method === "GET" && pathname === "/api/artifacts") {
    const sessionId = url.searchParams.get("sessionId") ?? undefined;
    return jsonResponse({ artifacts: deps.workSessions.listArtifacts(sessionId) });
  }

  // --- Tool Policies ---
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

  // --- Memories ---
  if (method === "GET" && pathname === "/api/memories") {
    const q = url.searchParams.get("q");
    const kind = url.searchParams.get("kind") as MemoryKind | null;
    const memories = q
      ? deps.memoryStore.searchMemories(q, { kinds: kind ? [kind] : undefined, maxDataClass: "restricted", limit: 30 })
      : deps.memoryStore.listMemories({ kind: kind ?? undefined, status: "active" });
    return jsonResponse({
      memories,
      corrections: deps.memoryStore.listCorrections(),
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
    return jsonResponse(deps.memoryStore.correctMemory(id, { correctedTruth: body.correctedTruth }));
  }

  const memPurgeMatch = /^\/api\/memories\/([^/]+)\/privacy-purge$/.exec(pathname);
  if (method === "DELETE" && memPurgeMatch) {
    const id = decodeURIComponent(memPurgeMatch[1]!);
    return jsonResponse(deps.memoryStore.privacyPurgeMemory(id));
  }

  return null;
}
