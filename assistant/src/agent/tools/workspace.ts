import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface WorkspaceConfig {
  workspaceDir: string; snapshotsDir: string;
  maxFileBytes?: number; maxTotalBytes?: number; maxSnapshotBytes?: number;
}

/** Hardened workspace sandbox: blocks traversal, symlinks (every segment), hardlinks, enforces quotas & reversible snapshots. */
export class ReversibleWorkspace {
  public readonly workspaceDir: string;
  public readonly snapshotsDir: string;
  private readonly maxFileBytes: number;
  private readonly maxTotalBytes: number;
  private readonly maxSnapshotBytes: number;

  constructor(config: WorkspaceConfig) {
    fs.mkdirSync(config.workspaceDir, { recursive: true });
    fs.mkdirSync(config.snapshotsDir, { recursive: true });
    this.workspaceDir = fs.realpathSync(config.workspaceDir);
    this.snapshotsDir = fs.realpathSync(config.snapshotsDir);
    this.maxFileBytes = config.maxFileBytes ?? 2 * 1024 * 1024;
    this.maxTotalBytes = config.maxTotalBytes ?? 50 * 1024 * 1024;
    this.maxSnapshotBytes = config.maxSnapshotBytes ?? 25 * 1024 * 1024;
  }

  public resolveSafePath(relativePath: string, options: { allowRoot?: boolean } = {}): string {
    if (typeof relativePath !== "string" || relativePath.includes("\0")) throw new Error("Invalid workspace path.");
    const trimmed = relativePath.trim();
    if (!trimmed || trimmed === ".") {
      if (options.allowRoot) return this.workspaceDir;
      throw new Error("Workspace file path cannot be empty.");
    }
    if (path.isAbsolute(trimmed)) throw new Error("Absolute paths are forbidden in workspace.");
    const normalized = path.normalize(trimmed);
    const segments = normalized.split(path.sep).filter(Boolean);
    if (segments.some((s) => s === ".." || s === ".")) throw new Error("Path traversal ('..') is forbidden in workspace.");

    // Walk every existing segment with lstat to reject symlinks and hardlinks anywhere in the path.
    let current = this.workspaceDir;
    for (const seg of segments) {
      current = path.join(current, seg);
      if (fs.existsSync(current)) {
        const st = fs.lstatSync(current);
        if (st.isSymbolicLink()) throw new Error(`Symbolic link access is forbidden in workspace: ${seg}`);
        if (st.isFile() && st.nlink > 1) throw new Error(`Hardlinked file access is forbidden in workspace: ${seg}`);
        const real = fs.realpathSync(current);
        if (real !== this.workspaceDir && !real.startsWith(`${this.workspaceDir}${path.sep}`)) throw new Error("Resolved path escapes authorized workspace root.");
      }
    }
    const candidate = path.resolve(this.workspaceDir, normalized);
    if (candidate !== this.workspaceDir && !candidate.startsWith(`${this.workspaceDir}${path.sep}`)) throw new Error("Target path escapes authorized workspace root.");
    return candidate;
  }

  public listFiles(subDir = "."): Array<{ path: string; sizeBytes: number; updatedAt: string }> {
    const startDir = this.resolveSafePath(subDir, { allowRoot: true });
    if (!fs.existsSync(startDir)) return [];
    const results: Array<{ path: string; sizeBytes: number; updatedAt: string }> = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) walk(full);
        else if (st.isFile() && st.nlink === 1) results.push({ path: path.relative(this.workspaceDir, full), sizeBytes: st.size, updatedAt: st.mtime.toISOString() });
      }
    };
    walk(startDir);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  public readFile(relativePath: string): { path: string; content: string; sizeBytes: number } {
    const full = this.resolveSafePath(relativePath);
    if (!fs.existsSync(full)) throw new Error(`Workspace file not found: ${relativePath}`);
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1) throw new Error(`Refusing to read non-regular or linked file: ${relativePath}`);
    if (st.size > this.maxFileBytes) throw new Error(`File exceeds maximum readable size (${this.maxFileBytes} bytes).`);
    return { path: path.relative(this.workspaceDir, full), content: fs.readFileSync(full, "utf8"), sizeBytes: st.size };
  }

  public writeFile(relativePath: string, content: string): { path: string; sizeBytes: number; snapshotId: string | null } {
    const full = this.resolveSafePath(relativePath);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > this.maxFileBytes) throw new Error(`File size (${bytes} bytes) exceeds workspace per-file limit (${this.maxFileBytes} bytes).`);
    const existingBytes = fs.existsSync(full) ? fs.lstatSync(full).size : 0;
    if (this.computeDirSize(this.workspaceDir) - existingBytes + bytes > this.maxTotalBytes) throw new Error(`Workspace disk quota (${this.maxTotalBytes} bytes) exceeded.`);

    const rel = path.relative(this.workspaceDir, full);
    const snapshotId = fs.existsSync(full) ? this.saveSnapshot(rel, full) : null;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const realParent = fs.realpathSync(path.dirname(full));
    if (realParent !== this.workspaceDir && !realParent.startsWith(`${this.workspaceDir}${path.sep}`)) throw new Error("Parent directory escaped workspace root.");
    const tmp = `${full}.tmp.${crypto.randomUUID().slice(0, 8)}`;
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, full);
    return { path: rel, sizeBytes: bytes, snapshotId };
  }

  public deleteFile(relativePath: string, options: { privacyPurge?: boolean } = {}) {
    const full = this.resolveSafePath(relativePath), rel = path.relative(this.workspaceDir, full);
    if (!fs.existsSync(full)) return { path: rel, deleted: false, snapshotsPurged: false, snapshotId: null as string | null };
    if (options.privacyPurge) {
      const snapDir = this.snapshotDirFor(rel);
      if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true });
      fs.unlinkSync(full);
      return { path: rel, deleted: true, snapshotsPurged: true, snapshotId: null as string | null };
    }
    const snapshotId = this.saveSnapshot(rel, full);
    fs.unlinkSync(full);
    return { path: rel, deleted: true, snapshotsPurged: false, snapshotId };
  }

  public undoLatest(relativePath: string): { path: string; restoredFrom: string } {
    const full = this.resolveSafePath(relativePath), rel = path.relative(this.workspaceDir, full);
    const snapDir = this.snapshotDirFor(rel);
    const snaps = fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter((f) => f.endsWith(".snap")).sort().reverse() : [];
    if (!snaps.length) throw new Error(`No reversible snapshot found for: ${rel}`);
    const latest = snaps[0]!, snapPath = path.join(snapDir, latest);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.copyFileSync(snapPath, full);
    fs.unlinkSync(snapPath);
    return { path: rel, restoredFrom: latest };
  }

  public listSnapshots(relativePath: string): string[] {
    const snapDir = this.snapshotDirFor(path.relative(this.workspaceDir, this.resolveSafePath(relativePath)));
    return fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter((f) => f.endsWith(".snap")).sort().reverse() : [];
  }

  private snapshotDirFor(relPath: string): string {
    return path.join(this.snapshotsDir, crypto.createHash("sha256").update(relPath).digest("hex").slice(0, 24));
  }

  private saveSnapshot(relPath: string, sourceFullPath: string): string {
    const snapDir = this.snapshotDirFor(relPath);
    fs.mkdirSync(snapDir, { recursive: true });
    const snapName = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}.snap`;
    fs.copyFileSync(sourceFullPath, path.join(snapDir, snapName));
    this.enforceSnapshotQuota();
    return snapName;
  }

  private enforceSnapshotQuota(): void {
    const snaps: Array<{ path: string; size: number; mtimeMs: number }> = [];
    let total = 0;
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) { const st = fs.statSync(full); total += st.size; snaps.push({ path: full, size: st.size, mtimeMs: st.mtimeMs }); }
      }
    };
    walk(this.snapshotsDir);
    if (total <= this.maxSnapshotBytes) return;
    for (const s of snaps.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= this.maxSnapshotBytes) break;
      try { fs.unlinkSync(s.path); total -= s.size; } catch { /* already deleted */ }
    }
  }

  private computeDirSize(dir: string): number {
    if (!fs.existsSync(dir)) return 0;
    let total = 0;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name), st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      total += st.isDirectory() ? this.computeDirSize(full) : st.isFile() ? st.size : 0;
    }
    return total;
  }
}

export function createWorkspaceTools(workspace: ReversibleWorkspace): ToolHandler[] {
  const dcOf = (rel: string) => (rel.replace(/^\/+/, "").startsWith("private/") ? ("restricted" as const) : ("personal" as const));
  return [
    {
      descriptor: {
        name: "workspace_read",
        description: "只读访问助理专属安全工作区：action=read 读取文件，action=list 列出文件列表（禁止越界与符号链接）。",
        parameters: { type: "object", properties: { action: { type: "string", enum: ["read", "list"] }, path: { type: "string", minLength: 1, maxLength: 240 }, dir: { type: "string" } }, additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "personal",
      },
      async execute(args) {
        const action = typeof args.action === "string" ? args.action : (typeof args.path === "string" && args.path.trim() ? "read" : "list");
        if (action === "list") return { output: { files: workspace.listFiles(typeof args.dir === "string" ? args.dir : ".") }, dataClass: "personal" };
        if (typeof args.path !== "string" || !args.path.trim()) throw new Error("`path` is required for workspace_read(action=read).");
        return { output: workspace.readFile(args.path), dataClass: dcOf(args.path) };
      },
    },
    {
      descriptor: {
        name: "workspace_write",
        description: "修改助理安全工作区（覆写/删除前自动保存可撤销快照）：action=write 写入，delete 删除（支持 privacyPurge），undo 恢复。",
        parameters: { type: "object", properties: { action: { type: "string", enum: ["write", "delete", "undo"] }, path: { type: "string", minLength: 1, maxLength: 240 }, content: { type: "string" }, privacyPurge: { type: "boolean" } }, required: ["path"], additionalProperties: false },
        defaultPermission: "scoped", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute(args) {
        const action = typeof args.action === "string" ? args.action : "write", rel = String(args.path), dataClass = dcOf(rel);
        if (action === "delete") return { output: workspace.deleteFile(rel, { privacyPurge: args.privacyPurge === true }), dataClass };
        if (action === "undo") return { output: workspace.undoLatest(rel), dataClass };
        if (typeof args.content !== "string") throw new Error("`content` is required for workspace_write(action=write).");
        return { output: workspace.writeFile(rel, args.content), dataClass };
      },
    },
  ];
}
