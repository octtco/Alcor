import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../../kernel/db.ts";
import { SandboxUnavailableError, type SandboxProbeResult, type SandboxRunner } from "../../kernel/sandbox.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";
import type { SandboxWorkspaceManager } from "../sandbox_workspace.ts";
import type { SpaceStore } from "../spaces.ts";

const outputLimit = 24_000;
const maxFileBytes = 500_000;

function intArg(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`Invalid ${name}.`);
  return value;
}

function requiredString(value: unknown, name: string, max = Infinity): string {
  if (typeof value !== "string" || !value.length || value.length > max) throw new Error(`Invalid ${name}.`);
  return value;
}

export class SandboxTools {
  private probing?: Promise<SandboxProbeResult>;
  constructor(private readonly deps: { db: KernelDatabase; spaces: SpaceStore; sandbox: SandboxRunner;
    sandboxWorkspace: SandboxWorkspaceManager }) {}

  private async requireSandbox(): Promise<void> {
    const { sandbox } = this.deps;
    try {
      const probe = sandbox.getProbeResult() ?? await (this.probing ??= sandbox.probe());
      if (probe.passed) return;
      throw new SandboxUnavailableError(probe.reason ?? "Sandbox boundary probes failed.");
    } catch (error) {
      if (error instanceof SandboxUnavailableError) throw error;
      throw new SandboxUnavailableError(error instanceof Error ? error.message : String(error));
    }
  }

  createTools(): ToolHandler[] {
    const { db, spaces, sandbox, sandboxWorkspace: workspace } = this.deps;
    const sessionFor = (sessionId: string) => {
      const session = db.getSession(sessionId);
      if (!session) throw new Error("Session not found.");
      return session;
    };
    const resolveContext = (sessionId: string) => {
      const session = sessionFor(sessionId);
      return workspace.resolveContext(session.spaceId, session.botId);
    };
    const common = { defaultPermission: "auto_allow" as const, egressTarget: "local" as const,
      resultDataClass: "personal" as const };
    return [
      {
        descriptor: { ...common, name: "sandbox_bash", description: "在内核沙箱内运行 bash 命令。", sideEffect: true,
          parameters: { type: "object", additionalProperties: false, required: ["command"], properties: {
            command: { type: "string", minLength: 1, maxLength: 8000 },
            timeout_s: { type: "integer", minimum: 1, maximum: 300 }, cwd: { type: "string" },
          } } },
        execute: async (args, ctx) => {
          const command = requiredString(args.command, "command", 8000);
          const timeout = intArg(args.timeout_s, 60, 1, 300, "timeout_s");
          await this.requireSandbox();
          const sandboxContext = resolveContext(ctx.sessionId);
          const { mode, workDir, allowedWorkDirs, readOnlyDirs, allowNetwork } = sandboxContext;
          const cwd = args.cwd === undefined ? sandboxContext.cwd : workspace.resolvePath(
            sandboxContext.cwd, requiredString(args.cwd, "cwd"), true);
          if (!fs.statSync(cwd).isDirectory()) throw new Error("Sandbox cwd must be a directory.");

          return workspace.runInWorkspace(workDir, async () => {
            const startedAt = Date.now();
            const result = await sandbox.run({ profile: "coding_workspace", command: "/bin/bash", args: ["-lc", command],
              cwd, allowedWorkDirs, readOnlyDirs, allowNetwork, timeoutMs: timeout * 1000, maxOutputBytes: 512_000 });
            const durationMs = Date.now() - startedAt;
            const logFile = `.sandbox_logs/cmd-${startedAt}-${crypto.randomUUID()}.log`;
            const logPath = workspace.resolvePath(workDir, logFile);
            const separator = result.stdout && result.stderr ? "\n" : "";
            workspace.writeFile(workDir, logFile, result.stdout + separator + result.stderr, 0o600);
            const { stdout, stderr } = outputPreview(result.stdout, result.stderr, logPath);
            return { output: { command, exitCode: result.exitCode, timedOut: result.timedOut, durationMs,
              stdout, stderr, logPath, cwd, sandboxMode: mode } };
          });
        },
      },
      {
        descriptor: { ...common, name: "sandbox_read", description: "在沙箱工作区读取带行号的文本。", sideEffect: false,
          parameters: { type: "object", additionalProperties: false, required: ["path"], properties: {
            path: { type: "string" }, startLine: { type: "integer", minimum: 1 }, maxLines: { type: "integer", minimum: 1, maximum: 500 },
          } } },
        execute: async (args, ctx) => {
          const context = resolveContext(ctx.sessionId);
          const name = requiredString(args.path, "path");
          const startLine = intArg(args.startLine, 1, 1, Number.MAX_SAFE_INTEGER, "startLine");
          const maxLines = intArg(args.maxLines, 200, 1, 500, "maxLines");
          let root = context.cwd, relative = name;
          if (path.isAbsolute(name)) {
            root = [...context.readOnlyDirs, ...context.allowedWorkDirs].find((dir) => {
              const candidate = path.relative(dir, name);
              return candidate && !candidate.startsWith("..") && !path.isAbsolute(candidate) && path.join(dir, candidate) === name;
            }) ?? "";
            if (!root) throw new Error("File is outside the sandbox.");
            relative = path.relative(root, name);
          }
          workspace.assertIdle(root);
          const contents = workspace.readFile(root, relative, maxFileBytes).toString("utf8");
          if (contents.includes("\0")) throw new Error("Expected a text file.");
          const lines = contents ? contents.split(/\r?\n/) : [];
          if (contents.endsWith("\n")) lines.pop();
          const slice = lines.slice(startLine - 1, startLine - 1 + maxLines);
          const endLine = Math.min(lines.length, startLine + slice.length - 1);
          return { output: { startLine, endLine, totalLines: lines.length, truncated: endLine < lines.length,
            content: slice.map((line, index) => `${startLine + index}: ${line}`).join("\n") } };
        },
      },
      {
        descriptor: { ...common, name: "sandbox_edit", description: "精确替换单个文本锚点或原子写入文件。", sideEffect: true,
          parameters: { type: "object", additionalProperties: false, required: ["path"], properties: {
            path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" }, content: { type: "string" },
          } } },
        execute: async (args, ctx) => {
          const context = resolveContext(ctx.sessionId);
          if (context.mode === "read_only") throw new Error("Space is read-only.");
          workspace.assertIdle(context.workDir);
          const name = requiredString(args.path, "path");
          let content: string, mode: "patch" | "write";
          if (typeof args.content === "string" && args.oldText === undefined && args.newText === undefined) {
            content = args.content;
            mode = "write";
          } else if (args.content === undefined && typeof args.oldText === "string" && args.oldText && typeof args.newText === "string") {
            const original = workspace.readFile(context.workDir, name, maxFileBytes).toString("utf8");
            const index = original.indexOf(args.oldText);
            if (index < 0 || original.indexOf(args.oldText, index + 1) >= 0)
              throw new Error("Patch anchor must appear exactly once.");
            content = original.slice(0, index) + args.newText + original.slice(index + args.oldText.length);
            mode = "patch";
          } else throw new Error("Provide content or oldText/newText.");
          const bytes = Buffer.byteLength(content);
          if (bytes > maxFileBytes) throw new Error("Write size limit exceeded.");
          workspace.writeFile(context.workDir, name, content);
          return { output: { path: name, bytes, mode } };
        },
      },
      {
        descriptor: { ...common, name: "sandbox_propose_diff", description: "提交沙箱差异，等待宿主侧审核和应用。", sideEffect: false,
          parameters: { type: "object", additionalProperties: false, properties: { summary: { type: "string" } } } },
        execute: async (args, ctx) => {
          const session = sessionFor(ctx.sessionId);
          const id = session.spaceId;
          if (!id || !spaces.getSpace(id, session.botId)) throw new Error("Delivery requires a bound Space.");
          if (args.summary !== undefined && typeof args.summary !== "string") throw new Error("Invalid delivery summary.");
          const delivery = workspace.proposeDelivery(id, { sessionId: ctx.sessionId, summary: args.summary });
          return { output: { deliveryId: delivery.id, changedFiles: delivery.changedFiles, summary: delivery.summary,
            status: delivery.status, diffPreview: delivery.diffText.slice(0, outputLimit) } };
        },
      },
    ];
  }
}

function outputPreview(stdout: string, stderr: string, logPath: string): { stdout: string; stderr: string } {
  const total = stdout.length + stderr.length;
  if (total <= outputLimit) return { stdout, stderr };
  const left = Math.floor((outputLimit - logPath.length - 80) / 2);
  const right = left;
  const marker = `[... ${total - left - right} chars truncated; full log: ${logPath} ...]`;
  if (stdout.length <= left) return { stdout, stderr: stderr.slice(0, left - stdout.length) + marker + stderr.slice(-right) };
  if (stderr.length <= right) return { stdout: stdout.slice(0, left) + marker +
    (stderr.length === right ? "" : stdout.slice(-(right - stderr.length))), stderr };
  return { stdout: stdout.slice(0, left) + marker, stderr: stderr.slice(-right) };
}
