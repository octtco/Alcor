import fs from "node:fs";
import path from "node:path";
import os from "node:os";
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
  private space(sessionId: string) {
    const session = this.db.getSession(sessionId);
    if (!session || session.kind === "work" && JSON.parse(session.taskSpecJson ?? "{}").profile !== "coding")
      throw new Error("Coding tools require a coding Work Session or bot conversation.");
    return session.spaceId ? this.spaces.getSpace(session.spaceId, session.botId) : session.kind === "bot"
      ? this.spaces.listSpaces("all", session.botId).find((space) => space.status === "active" && space.boundRepoPath) : null;
  }
  private root(sessionId: string): string {
    const repo = this.space(sessionId)?.boundRepoPath;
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
    const evalDir = path.resolve(import.meta.dir, "../../eval");
    const production = fs.realpathSync(this.db.dataDir);
    if (!within(real, root) || within(real, path.join(production, "identity")) ||
      [kernelDir, evalDir, ...["lab_archive", "day0_baseline", "skills", "backups"]
        .map((name) => path.join(production, name))].some((protectedDir) => within(real, protectedDir)) ||
      real === path.join(production, "assistant.sqlite") ||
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
      { descriptor: { ...common, name: "coding_grep", description: "在受限项目目录内按字面量或正则检索文本行。", sideEffect: false,
        parameters: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 },
          path: { type: "string" }, regex: { type: "boolean" } }, required: ["query"], additionalProperties: false } },
        execute: async (args, ctx) => {
          const root = this.root(ctx.sessionId), target = this.resolve(ctx.sessionId, String(args.path ?? "."));
          const query = String(args.query);
          if (query.length > 200) throw new Error("Search term too long.");
          if (args.regex === true && (query.length > 80 || /\(\?|\\[1-9]|[+*}][+*{]/.test(query)))
            throw new Error("Unsafe regex pattern.");
          const matcher = args.regex === true ? new RegExp(query, "u") : null;
          const matches: Array<{ path: string; line: number; text: string }> = [];
          let scanned = 0;
          const visit = (file: string, depth: number): void => {
            if (matches.length >= 200 || scanned >= 1000 || depth > 12) return;
            this.resolve(ctx.sessionId, path.relative(root, file));
            const stat = fs.lstatSync(file);
            if (stat.isSymbolicLink()) throw new Error("Symlink search denied.");
            if (stat.isDirectory()) { for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name), depth + 1); return; }
            if (!stat.isFile() || stat.size > 300_000) return;
            scanned++;
            const content = fs.readFileSync(file, "utf8");
            if (content.includes("\0")) return;
            content.split(/\r?\n/).forEach((text, i) => {
              if (matches.length < 200 && (matcher ? matcher.test(text) : text.includes(query)))
                matches.push({ path: path.relative(root, file), line: i + 1, text: text.slice(0, 500) });
            });
          };
          visit(target, 0);
          return { output: { matches, scanned } };
        } },
      { descriptor: { ...common, name: "coding_write", description: "安全原子写入或应用精确文本补丁。", sideEffect: true,
        parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" },
          oldText: { type: "string" }, newText: { type: "string" } }, required: ["path"], additionalProperties: false } },
        execute: async (args, ctx) => {
          if (this.db.getSession(ctx.sessionId)?.kind !== "work") throw new Error("Coding writes require a coding Work Session.");
          const space = this.space(ctx.sessionId);
          if (space?.accessMode === "read_only" || space?.sandboxMode === "read_only") throw new Error("Space is read-only.");
          const file = this.resolve(ctx.sessionId, String(args.path));
          let content: string;
          if (typeof args.content === "string") {
            content = args.content;
          } else {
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
          if (this.db.getSession(ctx.sessionId)?.kind !== "work") throw new Error("Coding tests require a coding Work Session.");
          const space = this.space(ctx.sessionId);
          if (space?.accessMode === "read_only" || space?.sandboxMode === "read_only") throw new Error("Space is read-only.");
          const root = this.root(ctx.sessionId), cwd = this.resolve(ctx.sessionId, String(args.cwd ?? "."));
          const probe = await this.sandbox.probe();
          if (!probe.passed) throw new Error(`Sandbox unavailable: ${probe.reason ?? "probe failed"}`);
          const production = fs.realpathSync(this.db.dataDir);
          if (root === production) throw new Error("Coding test root cannot include production data.");
          const isolated = within(root, production);
          const tempDir = isolated ? fs.mkdtempSync(path.join(os.tmpdir(), "pa-worktest-")) : null;
          try {
            if (tempDir) fs.cpSync(root, tempDir, { recursive: true });
            return { output: await this.sandbox.run({ profile: "coding_workspace", command: String(args.command),
              args: Array.isArray(args.args) ? args.args.map(String) : [],
              cwd: tempDir ? path.join(tempDir, path.relative(root, cwd)) : cwd,
              allowedWorkDirs: [tempDir ?? root], timeoutMs: 30_000,
              allowNetwork: Boolean(space?.allowTestNetwork) }) };
          } finally { if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true }); }
        } },
    ];
  }
}
