import type { KernelDatabase } from "../../kernel/db.ts";
import { resolveEffectiveDataClass, toStoredDataClass } from "../../kernel/gateway.ts";
import type { SideEffectLedger, ToolHandler } from "../../kernel/tool_gateway.ts";
import type { DataClass } from "../../types.ts";

export interface RuntimeInspectToolDeps {
  db: KernelDatabase;
  sideEffectLedger: SideEffectLedger;
}

/** Read-only local observability tool letting Companion verify audit/trigger logs, tool executions, approvals, and turn traces. */
export function createRuntimeInspectTools(deps: RuntimeInspectToolDeps): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "runtime_audit_inspect",
        description:
          "只读查询本机运行与调度日志：可查 audit（触发/调度/出站拦截/审批/恢复审计事件）、executions（工具真实执行与报错账本）、approvals（审批单状态）、traces（模型调用轨迹）或 summary（综合概览）。",
        parameters: {
          type: "object",
          properties: {
            section: {
              type: "string",
              enum: ["summary", "audit", "executions", "approvals", "traces"],
              description: "查询维度，默认 summary。",
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 50,
              description: "每类最多返回条数，默认 15。",
            },
            sessionId: {
              type: "string",
              minLength: 3,
              maxLength: 80,
              description: "可选：按会话 ID 过滤执行记录与轨迹。",
            },
          },
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      execute: async (args) => {
        const section = typeof args.section === "string" ? args.section : "summary";
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(Math.max(1, Math.floor(args.limit)), 50) : 15;
        const sessionId = typeof args.sessionId === "string" && args.sessionId.trim() ? args.sessionId.trim() : undefined;

        const classes: DataClass[] = ["personal"];
        const out: Record<string, unknown> = {
          section,
          systemFlags: {
            pauseAllBackground: deps.db.getState("pause_all_background") === "true",
            restorePaused: deps.db.getState("restore_paused") === "true",
            restorePausedReason: deps.db.getState("restore_paused_reason") ?? null,
          },
        };

        if (section === "summary" || section === "audit") {
          const allAudit = deps.db.listAuditEvents(Math.min(limit * 3, 150));
          const filtered = sessionId ? allAudit.filter((e) => !e.sessionId || e.sessionId === sessionId) : allAudit;
          const items = filtered.slice(0, limit);
          for (const item of items) classes.push(item.dataClass);
          out.auditEvents = items.map((e) => ({
            id: e.id,
            eventType: e.eventType,
            actor: e.actor,
            sessionId: e.sessionId,
            dataClass: e.dataClass,
            payload: e.payload,
            createdAt: e.createdAt,
          }));
        }

        if (section === "summary" || section === "executions") {
          const execs = deps.sideEffectLedger.listExecutions(sessionId, limit);
          for (const ex of execs) classes.push(ex.dataClass);
          out.executions = execs.map((e) => ({
            id: e.id,
            sessionId: e.sessionId,
            toolName: e.toolName,
            status: e.status,
            sideEffect: e.sideEffect,
            dataClass: e.dataClass,
            errorText: e.errorText ? e.errorText.slice(0, 300) : null,
            createdAt: e.createdAt,
            updatedAt: e.updatedAt,
          }));
        }

        if (section === "summary" || section === "approvals") {
          const allApps = deps.sideEffectLedger.listApprovals();
          const filtered = sessionId ? allApps.filter((a) => a.sessionId === sessionId) : allApps;
          out.approvals = filtered.slice(0, limit).map((a) => ({
            id: a.id,
            kind: a.kind,
            sessionId: a.sessionId,
            toolExecutionId: a.toolExecutionId,
            title: a.title,
            status: a.status,
            decisionNote: a.decisionNote,
            createdAt: a.createdAt,
            resolvedAt: a.resolvedAt,
          }));
        }

        if (section === "summary" || section === "traces") {
          const traces = deps.db.listTurnTraces(limit, sessionId);
          for (const t of traces) classes.push(t.dataClass);
          out.turnTraces = traces.map((t) => ({
            id: t.id,
            sessionId: t.sessionId,
            messageId: t.messageId,
            roleSlot: t.roleSlot,
            provider: t.provider,
            model: t.model,
            dataClass: t.dataClass,
            outcomeSignal: t.outcomeSignal,
            latencyMs: t.latencyMs,
            createdAt: t.createdAt,
          }));
        }

        return {
          output: out,
          dataClass: toStoredDataClass(resolveEffectiveDataClass(classes)),
        };
      },
    },
  ];
}
