import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface WorkspaceConfig {
  workspaceDir: string;
  snapshotsDir: string;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxSnapshotBytes?: number;
}

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MiB
const DEFAULT_MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024; // 25 MiB

/**
 * Hardened Workspace Sandbox (v5.4 Section 9.3):
 * - Zero path traversal (`..`, absolute paths, NUL bytes).
 * - Rejects symlinks at EVERY path segment (`lstatSync`) and rejects hardlinks (`nlink > 1`).
 * - Verifies `realpathSync` stays strictly inside `workspaceDir`.
 * - Enforces single-file, total workspace, and snapshot disk quotas.
 * - Takes reversible snapshots before overwrite/delete, and purges all snapshots on privacy delete.
 */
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
    this.maxFileBytes = config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxTotalBytes = config.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    this.maxSnapshotBytes = config.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES;
  }

  /**
   * Resolves a user-supplied relative path safely inside `workspaceDir`,
   * blocking traversal, symlinks in any segment, and hardlinks.
   */
  public resolveSafePath(relativePath: string, options: { allowRoot?: boolean } = {}): string {
    if (typeof relativePath !== "string" || relativePath.includes("\0")) {
      throw new Error("Invalid workspace path.");
    }
    const trimmed = relativePath.trim();
    if (!trimmed || trimmed === ".") {
      if (options.allowRoot) return this.workspaceDir;
      throw new Error("Workspace file path cannot be empty.");
    }
    if (path.isAbsolute(trimmed)) {
      throw new Error("Absolute paths are forbidden in workspace.");
    }

    const normalized = path.normalize(trimmed);
    const segments = normalized.split(path.sep).filter(Boolean);
    if (segments.some((s) => s === ".." || s === ".")) {
      throw new Error("Path traversal ('..') is forbidden in workspace.");
    }

    // Walk every segment with lstat to reject symlinks anywhere in the path
    let current = this.workspaceDir;
    for (const seg of segments) {
      current = path.join(current, seg);
      if (fs.existsSync(current)) {
        const lstat = fs.lstatSync(current);
        if (lstat.isSymbolicLink()) {
          throw new Error(`Symbolic link access is forbidden in workspace: ${seg}`);
        }
        if (lstat.isFile() && lstat.nlink > 1) {
          throw new Error(`Hardlinked file access is forbidden in workspace: ${seg}`);
        }
        const real = fs.realpathSync(current);
        if (real !== this.workspaceDir && !real.startsWith(`${this.workspaceDir}${path.sep}`)) {
          throw new Error("Resolved path escapes authorized workspace root.");
        }
      }
    }

    const candidate = path.resolve(this.workspaceDir, normalized);
    if (candidate !== this.workspaceDir && !candidate.startsWith(`${this.workspaceDir}${path.sep}`)) {
      throw new Error("Target path escapes authorized workspace root.");
    }
    return candidate;
  }

  public listFiles(subDir = "."): Array<{ path: string; sizeBytes: number; updatedAt: string }> {
    const startDir = this.resolveSafePath(subDir, { allowRoot: true });
    if (!fs.existsSync(startDir)) return [];
    const results: Array<{ path: string; sizeBytes: number; updatedAt: string }> = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const lstat = fs.lstatSync(full);
        if (lstat.isSymbolicLink()) continue; // Never traverse symlinks
        if (lstat.isDirectory()) {
          walk(full);
        } else if (lstat.isFile() && lstat.nlink === 1) {
          results.push({
            path: path.relative(this.workspaceDir, full),
            sizeBytes: lstat.size,
            updatedAt: lstat.mtime.toISOString(),
          });
        }
      }
    };
    walk(startDir);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  public readFile(relativePath: string): { path: string; content: string; sizeBytes: number } {
    const full = this.resolveSafePath(relativePath);
    if (!fs.existsSync(full)) {
      throw new Error(`Workspace file not found: ${relativePath}`);
    }
    const lstat = fs.lstatSync(full);
    if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.nlink > 1) {
      throw new Error(`Refusing to read non-regular or linked file: ${relativePath}`);
    }
    if (lstat.size > this.maxFileBytes) {
      throw new Error(`File exceeds maximum readable size (${this.maxFileBytes} bytes).`);
    }
    return {
      path: path.relative(this.workspaceDir, full),
      content: fs.readFileSync(full, "utf8"),
      sizeBytes: lstat.size,
    };
  }

  public writeFile(relativePath: string, content: string): {
    path: string;
    sizeBytes: number;
    snapshotId: string | null;
  } {
    const full = this.resolveSafePath(relativePath);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > this.maxFileBytes) {
      throw new Error(`File size (${bytes} bytes) exceeds workspace per-file limit (${this.maxFileBytes} bytes).`);
    }

    const existingBytes = fs.existsSync(full) ? fs.lstatSync(full).size : 0;
    const totalNow = this.computeDirSize(this.workspaceDir);
    if (totalNow - existingBytes + bytes > this.maxTotalBytes) {
      throw new Error(`Workspace disk quota (${this.maxTotalBytes} bytes) exceeded.`);
    }

    let snapshotId: string | null = null;
    if (fs.existsSync(full)) {
      snapshotId = this.saveSnapshot(path.relative(this.workspaceDir, full), full);
    }

    fs.mkdirSync(path.dirname(full), { recursive: true });
    // Re-verify parent realpath after mkdirSync
    const realParent = fs.realpathSync(path.dirname(full));
    if (realParent !== this.workspaceDir && !realParent.startsWith(`${this.workspaceDir}${path.sep}`)) {
      throw new Error("Parent directory escaped workspace root.");
    }

    const tempPath = `${full}.tmp.${crypto.randomUUID().slice(0, 8)}`;
    fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tempPath, full);

    return {
      path: path.relative(this.workspaceDir, full),
      sizeBytes: bytes,
      snapshotId,
    };
  }

  public deleteFile(
    relativePath: string,
    options: { privacyPurge?: boolean } = {}
  ): { path: string; deleted: boolean; snapshotsPurged: boolean; snapshotId: string | null } {
    const full = this.resolveSafePath(relativePath);
    const rel = path.relative(this.workspaceDir, full);
    if (!fs.existsSync(full)) {
      return { path: rel, deleted: false, snapshotsPurged: false, snapshotId: null };
    }

    let snapshotId: string | null = null;
    if (options.privacyPurge) {
      this.purgeSnapshotsFor(rel);
      fs.unlinkSync(full);
      return { path: rel, deleted: true, snapshotsPurged: true, snapshotId: null };
    }

    snapshotId = this.saveSnapshot(rel, full);
    fs.unlinkSync(full);
    return { path: rel, deleted: true, snapshotsPurged: false, snapshotId };
  }

  public undoLatest(relativePath: string): { path: string; restoredFrom: string } {
    const full = this.resolveSafePath(relativePath);
    const rel = path.relative(this.workspaceDir, full);
    const snapDir = this.snapshotDirFor(rel);
    if (!fs.existsSync(snapDir)) {
      throw new Error(`No reversible snapshot found for: ${rel}`);
    }
    const snaps = fs
      .readdirSync(snapDir)
      .filter((f) => f.endsWith(".snap"))
      .sort()
      .reverse();
    if (snaps.length === 0) {
      throw new Error(`No reversible snapshot found for: ${rel}`);
    }
    const latest = snaps[0]!;
    const snapPath = path.join(snapDir, latest);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.copyFileSync(snapPath, full);
    fs.unlinkSync(snapPath);
    return { path: rel, restoredFrom: latest };
  }

  public listSnapshots(relativePath: string): string[] {
    const full = this.resolveSafePath(relativePath);
    const rel = path.relative(this.workspaceDir, full);
    const snapDir = this.snapshotDirFor(rel);
    if (!fs.existsSync(snapDir)) return [];
    return fs.readdirSync(snapDir).filter((f) => f.endsWith(".snap")).sort().reverse();
  }

  private snapshotDirFor(relPath: string): string {
    const hash = crypto.createHash("sha256").update(relPath).digest("hex").slice(0, 24);
    return path.join(this.snapshotsDir, hash);
  }

  private saveSnapshot(relPath: string, sourceFullPath: string): string {
    const snapDir = this.snapshotDirFor(relPath);
    fs.mkdirSync(snapDir, { recursive: true });
    const snapName = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}.snap`;
    const snapPath = path.join(snapDir, snapName);
    fs.copyFileSync(sourceFullPath, snapPath);
    this.enforceSnapshotQuota();
    return snapName;
  }

  private purgeSnapshotsFor(relPath: string): void {
    const snapDir = this.snapshotDirFor(relPath);
    if (fs.existsSync(snapDir)) {
      fs.rmSync(snapDir, { recursive: true, force: true });
    }
  }

  private enforceSnapshotQuota(): void {
    const allSnaps: Array<{ path: string; size: number; mtimeMs: number }> = [];
    let total = 0;

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const stat = fs.statSync(full);
          total += stat.size;
          allSnaps.push({ path: full, size: stat.size, mtimeMs: stat.mtimeMs });
        }
      }
    };
    walk(this.snapshotsDir);

    if (total <= this.maxSnapshotBytes) return;
    allSnaps.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const snap of allSnaps) {
      if (total <= this.maxSnapshotBytes) break;
      try {
        fs.unlinkSync(snap.path);
        total -= snap.size;
      } catch {
        // ignore
      }
    }
  }

  private computeDirSize(dir: string): number {
    if (!fs.existsSync(dir)) return 0;
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) continue;
      if (lstat.isDirectory()) {
        total += this.computeDirSize(full);
      } else if (lstat.isFile()) {
        total += lstat.size;
      }
    }
    return total;
  }
}

export function createWorkspaceTools(workspace: ReversibleWorkspace): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "workspace_read",
        description: "只读访问助理专属安全工作区（data/assistant/workspace）：action=read 读取文件内容，action=list 列出文件列表（禁止越界与符号链接）。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["read", "list"], description: "操作类型：read（默认）或 list" },
            path: { type: "string", minLength: 1, maxLength: 240, description: "action=read 时的工作区相对文件路径" },
            dir: { type: "string", description: "action=list 时的相对子目录路径，默认根目录 '.'" },
          },
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      async execute(args) {
        const action = typeof args.action === "string"
          ? args.action
          : typeof args.path === "string" && args.path.trim()
            ? "read"
            : "list";
        if (action === "list") {
          const dir = typeof args.dir === "string" ? args.dir : ".";
          return { output: { files: workspace.listFiles(dir) }, dataClass: "personal" };
        }
        if (typeof args.path !== "string" || !args.path.trim()) {
          throw new Error("`path` is required for workspace_read(action=read).");
        }
        const rel = String(args.path);
        const dc = rel.replace(/^\/+/, "").startsWith("private/") ? "restricted" : "personal";
        return { output: workspace.readFile(rel), dataClass: dc };
      },
    },
    {
      descriptor: {
        name: "workspace_write",
        description: "修改助理专属安全工作区（覆写/删除前自动保存可撤销快照）：action=write（默认）写入文件，action=delete 删除（支持 privacyPurge 彻底清除快照），action=undo 从最近快照恢复。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["write", "delete", "undo"], description: "操作类型：write（默认）、delete 或 undo" },
            path: { type: "string", minLength: 1, maxLength: 240, description: "工作区内的相对文件路径" },
            content: { type: "string", description: "action=write 时要写入的 UTF-8 文本内容" },
            privacyPurge: { type: "boolean", description: "action=delete 时是否为隐私彻底删除（同时清除全部快照）" },
          },
          required: ["path"],
          additionalProperties: false,
        },
        defaultPermission: "scoped",
        sideEffect: true,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      async execute(args) {
        const action = typeof args.action === "string" ? args.action : "write";
        const rel = String(args.path);
        const dc = rel.replace(/^\/+/, "").startsWith("private/") ? "restricted" : "personal";
        if (action === "delete") {
          return {
            output: workspace.deleteFile(rel, { privacyPurge: args.privacyPurge === true }),
            dataClass: dc,
          };
        }
        if (action === "undo") {
          return { output: workspace.undoLatest(rel), dataClass: dc };
        }
        if (typeof args.content !== "string") {
          throw new Error("`content` is required for workspace_write(action=write).");
        }
        return { output: workspace.writeFile(rel, args.content), dataClass: dc };
      },
    },
  ];
}
