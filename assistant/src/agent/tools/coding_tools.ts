import fs from "node:fs";
import path from "node:path";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { SandboxRunner } from "../../kernel/sandbox.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";
import type { SpaceStore } from "../spaces.ts";

function within(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}
export class CodingTools {
  constructor(private readonly db: KernelDatabase, private readonly spaces: SpaceStore,
    private readonly sandbox: SandboxRunner) {}
  private root(sessionId: string): string {
    const session = this.db.getSession(sessionId);
    if (!session || session.kind !== "work" || JSON.parse(session.taskSpecJson ?? "{}").profile !== "coding")
      throw new Error("Coding tools require a coding Work Session.");
    const repo = session.spaceId ? this.spaces.getSpace(session.spaceId)?.boundRepoPath : null;
    const root = repo ?? path.join(this.db.dataDir, "workspace");
    fs.mkdirSync(root, { recursive: true });
    return fs.realpathSync(root);
  }
  private resolve(sessionId: string, target: string): string {
    const root = this.root(sessionId), candidate = path.resolve(root, target);
    if (!within(candidate, root)) throw new Error("Coding path outside bound root.");
    let ancestor = candidate;
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    const real = path.join(fs.realpathSync(ancestor), path.relative(ancestor, candidate));
    const kernelDir = path.resolve(import.meta.dir, "../../kernel");
    const production = fs.realpathSync(this.db.dataDir);
    if (!within(real, root) || within(real, path.join(production, "identity")) ||
      within(real, kernelDir) || real === path.join(production, "assistant.sqlite") ||
      /assistant\.sqlite(?:-wal|-shm)?$/.test(real))
      throw new Error("Coding access to protected path denied.");
    if (fs.existsSync(real) && fs.statSync(real).isFile() && fs.statSync(real).nlink > 1)
      throw new Error("Hard-linked files are not allowed in Coding tools.");
    return real;
  }
  createTools(): ToolHandler[] {
    const common = { defaultPermission: "auto_allow" as const, egressTarget: "local" as const,
      resultDataClass: "personal" as const };
    return [
      { descriptor: { ...common, name: "coding_list", description: "列出受限项目目录。", sideEffect: false,
        parameters: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false } },
        execute: async (args, ctx) => { const dir = this.resolve(ctx.sessionId, String(args.path ?? "."));
          return { output: fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200).map((e) => ({ name: e.name, directory: e.isDirectory() })) }; } },
      { descriptor: { ...common, name: "coding_read", description: "读取受限项目文件。", sideEffect: false,
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false } },
        execute: async (args, ctx) => { const file = this.resolve(ctx.sessionId, String(args.path));
          if (fs.statSync(file).size > 300_000) throw new Error("File too large.");
          return { output: { content: fs.readFileSync(file, "utf8") } }; } },
      { descriptor: { ...common, name: "coding_write", description: "安全原子写入或应用精确文本补丁。", sideEffect: true,
        parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" },
          oldText: { type: "string" }, newText: { type: "string" } }, required: ["path"], additionalProperties: false } },
        execute: async (args, ctx) => {
          const file = this.resolve(ctx.sessionId, String(args.path));
          let content = args.content;
          if (typeof content !== "string") {
            if (typeof args.oldText !== "string" || !args.oldText || typeof args.newText !== "string")
              throw new Error("content or oldText/newText required.");
            const existing = fs.readFileSync(file, "utf8");
            if (existing.split(args.oldText).length !== 2) throw new Error("Patch anchor must appear exactly once.");
            content = existing.replace(args.oldText, args.newText);
          }
          if (content.length > 300_000) throw new Error("Write size limit exceeded.");
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const temp = `${file}.${crypto.randomUUID()}.tmp`;
          try { fs.writeFileSync(temp, content, { flag: "wx" });
            const fd = fs.openSync(temp, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            // Re-check after directory creation to prevent escaping through a newly introduced symlink.
            this.resolve(ctx.sessionId, String(args.path)); fs.renameSync(temp, file);
          } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
          return { output: { path: String(args.path), bytes: Buffer.byteLength(content) } };
        } },
      { descriptor: { ...common, name: "coding_test", description: "经探针校验的沙箱执行测试命令，不支持 shell 字符串。", sideEffect: true,
        parameters: { type: "object", properties: { command: { type: "string" }, args: { type: "array", items: { type: "string" } },
          cwd: { type: "string" } }, required: ["command"], additionalProperties: false } },
        execute: async (args, ctx) => {
          const root = this.root(ctx.sessionId), cwd = this.resolve(ctx.sessionId, String(args.cwd ?? "."));
          const probe = await this.sandbox.probe();
          if (!probe.passed) throw new Error(`Sandbox unavailable: ${probe.reason ?? "probe failed"}`);
          const result = await this.sandbox.run({ profile: "coding_workspace", command: String(args.command),
            args: Array.isArray(args.args) ? args.args.map(String) : [], cwd, allowedWorkDirs: [root], timeoutMs: 30_000 });
          return { output: result };
        } },
    ];
  }
}
