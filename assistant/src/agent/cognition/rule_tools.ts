import { randomUUID } from "node:crypto";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";
import type { CognitiveScope, CognitiveVisibility } from "../../types.ts";
import type { CognitiveIndex } from "./cognitive_index.ts";

export function createRuleTools(
  db: KernelDatabase,
  cognitiveIndex: CognitiveIndex,
  onRevokeItem?: (itemId: string, reason: string) => unknown,
): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "rule_write",
        description: "同步写入用户明确确认的长期约定到 Markdown 真源（memory/rules 或未共享旁聊隔离目录）。仅在用户明确提出长期规则时调用，不要把单次临时要求写成长期规则。",
        parameters: {
          type: "object",
          properties: {
            key: { type: "string", minLength: 1, maxLength: 120 },
            body: { type: "string", minLength: 1, maxLength: 2000 },
            projectId: { type: "string", maxLength: 80 },
            taskKind: { type: "string", maxLength: 80 },
            domain: { type: "string", maxLength: 80 },
            visibilityKind: { type: "string", enum: ["global", "project", "side_chat"] },
            idempotencyKey: { type: "string", maxLength: 120 },
          },
          required: ["key", "body"],
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: true,
        cognitionWrite: true,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      execute: async (args, ctx) => {
        const session = db.getSession(ctx.sessionId);
        const isSideChat = session?.channel === "web_sidechat";
        const projectId = typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim().toLowerCase() : undefined;
        const taskKind = typeof args.taskKind === "string" && args.taskKind.trim() ? args.taskKind.trim().toLowerCase() : undefined;
        const domain = typeof args.domain === "string" && args.domain.trim() ? args.domain.trim().toLowerCase() : undefined;

        const scope: CognitiveScope = {
          ...(projectId ? { projectId } : {}),
          ...(taskKind ? { taskKind } : {}),
          ...(domain ? { domain } : {}),
        };

        let visibility: CognitiveVisibility;
        if (isSideChat) {
          // Hard boundary (A09 / R04): rules written inside a side chat stay physically isolated in that side_chat.
          visibility = { kind: "side_chat", id: ctx.sessionId };
        } else if (args.visibilityKind === "global") {
          visibility = { kind: "global" };
        } else if (projectId) {
          visibility = { kind: "project", id: projectId };
        } else {
          visibility = { kind: "global" };
        }

        const sourceRef = ctx.messageId
          ? `message:${ctx.messageId}`
          : `rule_call:${ctx.sessionId}:${randomUUID().replace(/-/g, "").slice(0, 10)}`;
        const res = cognitiveIndex.upsertRuleAndSync({
          key: String(args.key),
          body: String(args.body),
          scope,
          visibility,
          authority: "user_explicit",
          sourceRefs: [sourceRef],
          idempotencyKey: typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
        });
        if (!res.ok) throw new Error(res.reason);
        return {
          output: {
            ruleId: res.document.id,
            version: res.document.version,
            key: res.document.key,
            scope: res.document.scope,
            visibility: res.document.visibility,
            contentHash: res.document.contentHash,
            unchanged: res.unchanged,
            syncPending: res.syncPending === true,
          },
          dataClass: "personal",
        };
      },
    },
    {
      descriptor: {
        name: "rule_revoke",
        description: "撤销并彻底遗忘一条已存在的长期约定（写入撤销墓碑并移除文件与索引）。",
        parameters: {
          type: "object",
          properties: {
            ruleId: { type: "string", minLength: 1, maxLength: 120 },
            reason: { type: "string", maxLength: 200 },
          },
          required: ["ruleId"],
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: true,
        cognitionWrite: true,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      execute: async (args) => {
        const ruleId = String(args.ruleId);
        const reason = typeof args.reason === "string" ? args.reason : "user_revoked";
        if (onRevokeItem) {
          const report = onRevokeItem(ruleId, reason);
          return { output: { revoked: true, report }, dataClass: "personal" };
        }
        const res = cognitiveIndex.revokeAndForget(ruleId, reason);
        return { output: res, dataClass: "personal" };
      },
    },
  ];
}
