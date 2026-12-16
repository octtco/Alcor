import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface SpillMetadata {
  spillId: string;
  sessionId: string;
  visibilityKind: "global" | "project" | "side_chat";
  visibilityId: string;
  toolName: string;
  totalChars: number;
  totalLines: number;
  createdAt: string;
}

const VALID_SPILL_ID = /^spl_[a-f0-9]{16}$/;

/**
 * V1.3 U01: Session- & visibility-ACL-enforced reader for opaque `tool_spills/<spillId>.txt` handles.
 * Never reveals host absolute paths and never leaks existence across unauthorized sessions/side-chats.
 */
export function createSpillReadTool(db: KernelDatabase): ToolHandler {
  return {
    descriptor: {
      name: "spill_read",
      description: "按偏移量分段读取之前超大工具输出的无损落盘句柄（受会话与可见范围 ACL 校验）。",
      parameters: {
        type: "object",
        properties: {
          spillId: { type: "string", minLength: 8, maxLength: 64 },
          offset: { type: "integer", minimum: 0 },
          maxChars: { type: "integer", minimum: 64, maximum: 16_000 },
        },
        required: ["spillId"],
        additionalProperties: false,
      },
      defaultPermission: "auto_allow",
      sideEffect: false,
      egressTarget: "local",
      resultDataClass: "personal",
    },
    execute: async (args, ctx) => {
      const spillId = String(args.spillId ?? "").trim();
      if (!VALID_SPILL_ID.test(spillId)) {
        throw new Error("Spill handle not found or access denied.");
      }
      const spillDir = path.join(db.dataDir, "tool_spills");
      const metaPath = path.join(spillDir, `${spillId}.meta.json`);
      const textPath = path.join(spillDir, `${spillId}.txt`);
      if (!fs.existsSync(metaPath) || !fs.existsSync(textPath)) {
        throw new Error("Spill handle not found or access denied.");
      }

      let meta: SpillMetadata;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SpillMetadata;
      } catch {
        throw new Error("Spill handle not found or access denied.");
      }

      // Strict session & visibility ACL (U01):
      // - Same session always allowed
      // - Child work session may read parent's non-side-chat spill
      // - Unrelated sessions and side chats are strictly denied with identical opaque error
      const caller = db.getSession(ctx.sessionId);
      const sameSession = meta.sessionId === ctx.sessionId;
      const childWorkOfOwner = caller?.kind === "work" && caller.parentSessionId === meta.sessionId && meta.visibilityKind !== "side_chat";
      if (!sameSession && !childWorkOfOwner) {
        throw new Error("Spill handle not found or access denied.");
      }

      const raw = fs.readFileSync(textPath, "utf8");
      const offset = typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.max(0, Math.trunc(args.offset)) : 0;
      const maxChars = typeof args.maxChars === "number" && Number.isFinite(args.maxChars) ? Math.min(16_000, Math.max(64, Math.trunc(args.maxChars))) : 4_000;
      const slice = raw.slice(offset, offset + maxChars);
      const nextOffset = offset + slice.length;
      return {
        output: {
          spillId,
          toolName: meta.toolName,
          offset,
          returnedChars: slice.length,
          totalChars: raw.length,
          totalLines: meta.totalLines,
          hasMore: nextOffset < raw.length,
          nextOffset: nextOffset < raw.length ? nextOffset : null,
          content: slice,
        },
        dataClass: "personal",
      };
    },
  };
}
