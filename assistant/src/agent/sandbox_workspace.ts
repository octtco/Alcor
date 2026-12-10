import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { validateBotId, type KernelDatabase } from "../kernel/db.ts";
import { sandboxProtectedPaths } from "../kernel/sandbox.ts";
import { DEFAULT_BOT_ID } from "../types.ts";
import type { SandboxDeliveryRecord, SpaceRecord, SpaceSandboxMode } from "../types.ts";
import type { SpaceStore } from "./spaces.ts";

type Strategy = SandboxDeliveryRecord["strategy"];
type CopyMeta = { targetRepoPath: string; strategy: Strategy; baseRef: string };
export interface SandboxContext {
  mode: SpaceSandboxMode | "scratch";
  workDir: string;
  cwd: string;
  allowedWorkDirs: string[];
  readOnlyDirs: string[];
  allowNetwork: boolean;
  boundRepoPath: string | null;
  strategy: Strategy | null;
  baseRef: string | null;
}
export interface SandboxDiff {
  hasChanges: boolean;
  canDeliver: boolean;
  changedFiles: string[];
  diffText: string;
  strategy: Strategy | null;
  baseRef: string | null;
  workDir: string;
  targetRepoPath: string | null;
}

const copyExclusions = new Set([".git", ".sandbox_logs", "node_modules", ".venv", "__pycache__", ".DS_Store"]);
const within = (file: string, root: string) => file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);

function lstat(file: string): fs.Stats | undefined {
  try { return fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function canonicalPath(file: string): string {
  if (lstat(file)) return fs.realpathSync(file);
  return path.join(canonicalPath(path.dirname(file)), path.basename(file));
}

function unsafeFile(file: string): boolean {
  return !file || path.isAbsolute(file) || file.startsWith("..") || /[\\\0]/.test(file) ||
    /^[a-z]:/i.test(file) || file.split("/").some((part) => !part || part === "." || part === ".." ||
      [".git", ".gitmodules"].includes(part.toLowerCase()));
}

function git(args: string[], cwd: string): Buffer {
  // Take neither Git configuration nor GIT_* overrides from the invoking environment.
  return execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
    "-c", "core.quotePath=false", ...args], {
    cwd, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
}

function head(repo: string): string | null {
  try {
    if (git(["rev-parse", "--show-toplevel"], repo).toString().trim() !== repo) return null;
    return git(["rev-parse", "--verify", "HEAD"], repo).toString().trim();
  } catch { return null; }
}

export class SandboxWorkspaceManager {
  readonly sandboxRoot: string;
  private readonly db: KernelDatabase;
  private readonly spaces: SpaceStore;
  private readonly protectedPaths: string[];
  private readonly runningCommands = new Set<string>();

  constructor(opts: { db: KernelDatabase; spaces: SpaceStore; sandboxRoot?: string }) {
    this.db = opts.db;
    this.spaces = opts.spaces;
    this.sandboxRoot = canonicalPath(path.resolve(opts.sandboxRoot ?? path.resolve(this.db.dataDir, "..", "assistant-sandboxes")));
    this.protectedPaths = sandboxProtectedPaths({ productionDataDir: this.db.dataDir,
      repoKernelDir: path.resolve(import.meta.dir, "../kernel"), repoEvalDir: path.resolve(import.meta.dir, "../eval") });
    if (this.protectedPaths.some((dir) => overlaps(this.sandboxRoot, dir)))
      throw new Error("Sandbox root overlaps a protected directory.");
  }

  resolveContext(spaceId: string | null, botId?: string): SandboxContext {
    const space = spaceId === null ? null : this.requireSpace(spaceId);
    if (botId !== undefined) {
      validateBotId(botId);
      this.db.assertActiveBot(botId);
      if (space && space.botId !== botId) throw new Error("Space not found for bot.");
    }
    const boundRepoPath = space?.boundRepoPath ?? null;
    const base = { allowNetwork: Boolean(space?.allowTestNetwork), boundRepoPath, strategy: null, baseRef: null };
    if (!space || !boundRepoPath) {
      const workDir = this.scratch(spaceId ?? (botId && botId !== DEFAULT_BOT_ID ? `bot-${botId}` : "default"));
      return { ...base, mode: "scratch", workDir, cwd: workDir, allowedWorkDirs: [workDir], readOnlyDirs: [] };
    }
    if (space.accessMode === "read_only" || space.sandboxMode === "read_only") {
      this.checkRepo(boundRepoPath, "read_only");
      const workDir = this.scratch(space.id);
      return { ...base, mode: "read_only", workDir, cwd: boundRepoPath, allowedWorkDirs: [workDir], readOnlyDirs: [boundRepoPath] };
    }
    if (space.sandboxMode === "direct_write") {
      this.checkRepo(boundRepoPath, "direct_write");
      return { ...base, mode: "direct_write", workDir: boundRepoPath, cwd: boundRepoPath,
        allowedWorkDirs: [boundRepoPath], readOnlyDirs: [] };
    }
    this.checkRepo(boundRepoPath);
    const { copyRoot, workDir, metaFile } = this.copyPaths(space.id);
    let meta = this.readMeta(metaFile);
    if (!meta || meta.targetRepoPath !== boundRepoPath || !lstat(workDir)?.isDirectory()) {
      this.removeCopy(space.id);
      this.ensureDirectory(this.sandboxRoot, copyRoot);
      try {
        meta = this.initialize(workDir, copyRoot, boundRepoPath);
        fs.writeFileSync(metaFile, JSON.stringify(meta), { flag: "wx", mode: 0o600 });
      } catch (error) {
        this.removeCopy(space.id, meta);
        throw error;
      }
    }
    this.assertDirectory(workDir);
    return { ...base, mode: "isolated_copy", strategy: meta.strategy, baseRef: meta.baseRef,
      workDir, cwd: workDir, allowedWorkDirs: [workDir], readOnlyDirs: [] };
  }

  // Host-side filesystem operations only handle ordinary files in the selected root.
  resolvePath(root: string, name: string, directory = false): string {
    return this.checkPath(root, name, directory, false);
  }

  readFile(root: string, name: string, maxBytes: number): Buffer {
    const file = this.resolvePath(root, name);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected an ordinary, non-hard-linked file.");
      if (stat.size > maxBytes) throw new Error("Sandbox file size limit exceeded.");
      const bytes = Buffer.allocUnsafe(stat.size + 1);
      let size = 0;
      while (size < bytes.length) {
        const count = fs.readSync(fd, bytes, size, bytes.length - size, size);
        if (!count) break;
        size += count;
      }
      if (size > maxBytes) throw new Error("Sandbox file size limit exceeded.");
      return bytes.subarray(0, size);
    } finally { fs.closeSync(fd); }
  }

  writeFile(root: string, name: string, content: Buffer | string, mode?: number): void {
    const file = this.resolvePath(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.resolvePath(root, name);
    const temp = path.join(path.dirname(file), `.sandbox-write-${crypto.randomUUID()}`);
    try {
      fs.writeFileSync(temp, content, { flag: "wx", mode: mode ?? ((lstat(file)?.mode ?? 0o644) & 0o777) });
      this.resolvePath(root, name);
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  async runInWorkspace<T>(root: string, run: () => Promise<T>): Promise<T> {
    this.assertIdle(root);
    this.runningCommands.add(root);
    try { return await run(); }
    finally { this.runningCommands.delete(root); }
  }

  assertIdle(root: string): void {
    if (this.runningCommands.has(root)) throw new Error("A sandbox command is still running in this workspace.");
  }

  computeDiff(spaceId: string): SandboxDiff {
    const ctx = this.resolveContext(spaceId);
    const diff: SandboxDiff = { hasChanges: false, canDeliver: ctx.mode === "isolated_copy", changedFiles: [],
      diffText: "", strategy: ctx.strategy, baseRef: ctx.baseRef, workDir: ctx.workDir, targetRepoPath: ctx.boundRepoPath };
    if (ctx.mode !== "isolated_copy") return diff;
    this.assertIdle(ctx.workDir);
    const { copyRoot } = this.copyPaths(spaceId);
    const args = ["diff", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv", "HEAD"];
    // The worker owns workDir, including its .git. Only the control-plane Git index is trusted here.
    this.stageFiles(copyRoot, ctx.workDir);
    diff.changedFiles = this.indexGit(copyRoot, ctx.workDir, [...args, "--name-only", "-z", "--"]).toString().split("\0").filter(Boolean);
    diff.hasChanges = diff.changedFiles.length > 0;
    if (diff.hasChanges) diff.diffText = this.indexGit(copyRoot, ctx.workDir, [...args, "--binary", "--full-index", "--"]).toString();
    return diff;
  }

  proposeDelivery(spaceId: string, opts: { sessionId?: string | null; summary?: string } = {}): SandboxDeliveryRecord {
    const space = this.requireSpace(spaceId);
    if (opts.sessionId != null && this.db.getSession(opts.sessionId)?.botId !== space.botId)
      throw new Error("Session not found for delivery.");
    const diff = this.computeDiff(spaceId);
    if (!diff.canDeliver || !diff.strategy || !diff.targetRepoPath) throw new Error("Delivery requires an isolated_copy Space with a bound repository.");
    if (!diff.hasChanges) throw new Error("No sandbox changes to deliver.");
    if (opts.summary !== undefined && typeof opts.summary !== "string") throw new Error("Invalid delivery summary.");
    const id = `delivery_${crypto.randomUUID()}`, sessionId = opts.sessionId ?? null;
    this.db.raw.transaction(() => {
      this.db.raw.query(`INSERT INTO sandbox_deliveries (id,space_id,session_id,sandbox_dir,target_repo_path,strategy,
        base_ref,summary,diff_text,changed_files_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, spaceId, sessionId, diff.workDir, diff.targetRepoPath, diff.strategy, diff.baseRef,
          opts.summary?.trim().slice(0, 2_000) ?? "", diff.diffText, JSON.stringify(diff.changedFiles), new Date().toISOString());
      this.audit("proposed", id, spaceId, sessionId);
    })();
    return this.getDelivery(id)!;
  }

  listDeliveries(filter: { spaceId?: string; status?: string; botId?: string } = {}): SandboxDeliveryRecord[] {
    return this.db.raw.query<DeliveryRow, (string | null)[]>(`${deliverySelect}
      ${filter.botId === undefined ? "" : "JOIN spaces sp ON sp.id=d.space_id"}
      WHERE d.space_id=COALESCE(?,d.space_id) AND d.status=COALESCE(?,d.status)
      ${filter.botId === undefined ? "" : "AND sp.bot_id=?"} ORDER BY d.created_at DESC, d.rowid DESC`)
      .all(filter.spaceId ?? null, filter.status ?? null, ...(filter.botId === undefined ? [] : [filter.botId])).map(mapDelivery);
  }

  getDelivery(id: string): SandboxDeliveryRecord | null {
    const row = this.db.raw.query<DeliveryRow, [string]>(`${deliverySelect} WHERE d.id=?`).get(id);
    return row ? mapDelivery(row) : null;
  }

  applyDelivery(id: string): SandboxDeliveryRecord {
    const delivery = this.pending(id);
    const { spaceId, targetRepoPath: target, sandboxDir: source, changedFiles } = delivery;
    this.assertIdle(source);
    this.assertIdle(target);
    let backup: string | null = null;
    const applied: Array<{ file: string; originalMode: number | null }> = [];
    try {
      const space = this.requireSpace(spaceId);
      if (space.boundRepoPath !== target || space.accessMode !== "read_write" || space.sandboxMode !== "isolated_copy")
        throw new Error("Space binding or sandbox mode changed. Propose a new delivery.");
      this.checkRepo(target);
      this.assertDirectory(source);
      for (const file of changedFiles) {
        this.resolveTarget(target, file);
        this.resolvePath(source, file);
      }
      const current = this.computeDiff(spaceId);
      if (current.workDir !== source || current.baseRef !== delivery.baseRef || current.strategy !== delivery.strategy ||
        current.diffText !== delivery.diffText || JSON.stringify(current.changedFiles) !== JSON.stringify(changedFiles))
        throw new Error("Sandbox changes no longer match the proposal. Propose a new delivery.");

      const dataDir = fs.realpathSync(this.db.dataDir);
      backup = this.ensureDirectory(dataDir, path.join(dataDir, "sandbox_apply_backups", id));
      const { copyRoot } = this.copyPaths(spaceId);
      const staged = new Map(this.indexGit(copyRoot, source, ["ls-files", "--stage", "-z"]).toString().split("\0")
        .filter(Boolean).map((entry) => {
          const tab = entry.indexOf("\t");
          const [mode, hash] = entry.slice(0, tab).split(" ");
          return [entry.slice(tab + 1), { mode: mode ?? "", hash: hash! }] as const;
        }));
      for (const file of changedFiles) {
        const entry = staged.get(file);
        if (entry && entry.mode !== "100644" && entry.mode !== "100755") throw new Error(`Unsupported delivery file: ${file}`);
      }
      for (const file of changedFiles) {
        const dest = this.resolveTarget(target, file);
        const original = lstat(dest);
        if (original) {
          const backupFile = this.checkPath(backup, file, false, true);
          fs.mkdirSync(path.dirname(backupFile), { recursive: true });
          fs.copyFileSync(dest, this.checkPath(backup, file, false, true), fs.constants.COPYFILE_EXCL);
        }
      }
      for (const file of changedFiles) {
        const dest = this.resolveTarget(target, file);
        this.resolvePath(source, file);
        const originalMode = lstat(dest)?.mode ?? null;
        const entry = staged.get(file);
        if (entry) {
          const content = this.indexGit(copyRoot, source, ["cat-file", "blob", entry.hash]);
          this.writeFile(target, file, content, Number.parseInt(entry.mode, 8) & 0o777);
        } else if (originalMode !== null) {
          fs.unlinkSync(this.resolveTarget(target, file));
        }
        applied.push({ file, originalMode });
      }
      this.finish(delivery, "applied", backup);
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      for (const { file, originalMode } of applied.reverse()) {
        try {
          const dest = this.resolveTarget(target, file);
          if (originalMode === null) fs.rmSync(dest, { force: true });
          else this.writeFile(target, file, fs.readFileSync(this.checkPath(backup!, file, false, true)), originalMode & 0o777);
        } catch { message += ` Rollback failed for ${file}.`; }
      }
      this.finish(delivery, "failed", backup, message);
      throw new Error(message);
    }
    return this.getDelivery(id)!;
  }

  discardDelivery(id: string, opts: { resetSandbox?: boolean } = {}): SandboxDeliveryRecord {
    const delivery = this.pending(id);
    if (opts.resetSandbox) this.resetSandbox(delivery.spaceId);
    this.finish(delivery, "discarded");
    return this.getDelivery(id)!;
  }

  resetSandbox(spaceId: string): SandboxContext {
    const space = this.requireSpace(spaceId);
    const scratch = path.join(this.sandboxRoot, "scratch", space.id);
    this.assertIdle(scratch);
    this.removeCopy(spaceId);
    this.checkPath(this.sandboxRoot, path.relative(this.sandboxRoot, scratch), true, false);
    fs.rmSync(scratch, { recursive: true, force: true });
    return this.resolveContext(spaceId);
  }

  private requireSpace(id: string): SpaceRecord {
    if (!/^[\w-]+$/.test(id)) throw new Error("Space not found.");
    const space = this.spaces.getSpace(id);
    if (!space) throw new Error("Space not found.");
    return space;
  }

  private pending(id: string): SandboxDeliveryRecord {
    const delivery = this.getDelivery(id);
    if (!delivery) throw new Error("Sandbox delivery not found.");
    if (delivery.status !== "pending") throw new Error("Sandbox delivery is not pending.");
    if (!/^delivery_[\w-]+$/.test(id)) throw new Error("Invalid sandbox delivery ID.");
    return delivery;
  }

  private audit(action: "proposed" | "applied" | "discarded" | "failed", id: string, spaceId: string, sessionId: string | null) {
    this.db.appendAuditEvent({ eventType: `sandbox.delivery_${action}`, actor: action === "proposed" && sessionId ? "agent" : "user",
      sessionId, dataClass: this.requireSpace(spaceId).dataClass, payload: { id, spaceId, botId: this.requireSpace(spaceId).botId } });
  }

  private finish(delivery: SandboxDeliveryRecord, status: "applied" | "discarded" | "failed", backup: string | null = null, error: string | null = null) {
    this.db.raw.transaction(() => {
      this.db.raw.query("UPDATE sandbox_deliveries SET status=?,applied_backup_path=?,error_text=?,resolved_at=? WHERE id=?")
        .run(status, backup, error, new Date().toISOString(), delivery.id);
      this.audit(status, delivery.id, delivery.spaceId, delivery.sessionId);
    })();
  }

  private assertDirectory(dir: string): void {
    if (!lstat(dir)?.isDirectory() || fs.realpathSync(dir) !== dir) throw new Error(`Unsafe or missing sandbox directory: ${dir}`);
  }

  private checkRepo(repo: string, mode: SpaceSandboxMode = "isolated_copy"): void {
    this.assertDirectory(repo);
    if (within(repo, this.sandboxRoot) || (mode !== "isolated_copy" && within(this.sandboxRoot, repo)) ||
      this.protectedPaths.some((dir) => within(repo, dir) || (mode === "read_only" && within(dir, repo))))
      throw new Error("Repository overlaps a protected or sandbox directory.");
  }

  private resolveTarget(root: string, name: string): string {
    const file = this.resolvePath(root, name);
    if (overlaps(file, this.sandboxRoot)) throw new Error(`Delivery touches the sandbox root: ${name}`);
    return file;
  }

  private checkPath(root: string, name: string, directory: boolean, backup: boolean): string {
    if (!backup && this.protectedPaths.some((dir) => within(root, dir)))
      throw new Error("Sandbox access to protected path denied.");
    if (directory && (name === "." || name === "")) {
      this.assertDirectory(root);
      return root;
    }
    if (unsafeFile(name)) throw new Error(`Unsafe sandbox path: ${name}`);
    const parts = name.split("/");
    let file = root;
    if (lstat(root)) this.assertDirectory(root);
    else if (canonicalPath(root) !== root) throw new Error("Unsafe sandbox root.");
    for (const [i, part] of parts.entries()) {
      file = path.join(file, part);
      if (!backup && this.protectedPaths.some((dir) => within(file, dir))) throw new Error("Sandbox access to protected path denied.");
      const stat = lstat(file);
      if (!stat) continue;
      const expectsDir = i < parts.length - 1 || directory;
      if (stat.isSymbolicLink() || (expectsDir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
        !within(fs.realpathSync(file), root)) throw new Error(`Unsafe sandbox path: ${name}`);
    }
    return file;
  }

  private ensureDirectory(root: string, dir: string): string {
    if (root === this.sandboxRoot) {
      if (canonicalPath(root) !== root) throw new Error("Sandbox root changed.");
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      this.assertDirectory(root);
    }
    const relative = path.relative(root, dir);
    this.checkPath(root, relative, true, root !== this.sandboxRoot);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return this.checkPath(root, relative, true, root !== this.sandboxRoot);
  }

  private scratch(id: string): string {
    return this.ensureDirectory(this.sandboxRoot, path.join(this.sandboxRoot, "scratch", id));
  }

  private copyPaths(id: string) {
    const copyRoot = path.join(this.sandboxRoot, "copies", id);
    this.checkPath(this.sandboxRoot, path.relative(this.sandboxRoot, copyRoot), true, false);
    return { copyRoot, workDir: path.join(copyRoot, "work"), metaFile: path.join(copyRoot, "meta.json") };
  }

  private readMeta(file: string): CopyMeta | null {
    const stat = lstat(file);
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe sandbox metadata.");
    return JSON.parse(fs.readFileSync(file, "utf8")) as CopyMeta;
  }

  private indexGit(copyRoot: string, workDir: string, args: string[]): Buffer {
    return git([`--git-dir=${path.join(copyRoot, "index.git")}`, `--work-tree=${workDir}`, ...args], copyRoot);
  }

  private stageFiles(copyRoot: string, workDir: string, baseline = false): void {
    const paths = ["--", ".", ":(exclude,top).sandbox_logs"];
    const run = (args: string[]) => this.indexGit(copyRoot, workDir, args);
    const files = run(["ls-files", "-z", "--cached", "--others", ...(baseline ? [] : ["--exclude-standard"]), ...paths]);
    for (const name of files.toString().split("\0").filter(Boolean)) {
      if (name.endsWith("/")) throw new Error(`Nested Git repository is unsupported in sandbox diffs: ${name}`);
      const parts = name.split("/");
      let file = workDir;
      for (const [i, part] of parts.entries()) {
        file = path.join(file, part);
        const stat = lstat(file);
        if (!stat) break;
        if (i === parts.length - 1) {
          if (!stat.isSymbolicLink() && (!stat.isFile() || stat.nlink !== 1))
            throw new Error(`Unsafe sandbox diff file: ${name}`);
        } else if (!stat.isDirectory()) {
          throw new Error(`Unsafe sandbox diff directory: ${name}`);
        }
      }
    }
    run(["add", ...(baseline ? ["-f"] : []), "-A", ...paths]);
  }

  private copyRepository(source: string, target: string): void {
    const included = (file: string) => !copyExclusions.has(path.basename(file).toLowerCase()) &&
      !within(file, this.sandboxRoot) && !this.protectedPaths.some((dir) => within(file, dir));
    const copy = (file: string, dest: string): void => {
      // A repository can contain the default sandbox root. Skip that subtree before copying.
      if (within(this.sandboxRoot, file)) {
        fs.mkdirSync(dest);
        for (const name of fs.readdirSync(file)) {
          const child = path.join(file, name);
          if (included(child)) copy(child, path.join(dest, name));
        }
        return;
      }
      fs.cpSync(file, dest, { recursive: true, verbatimSymlinks: true, filter: (entry) => {
        if (!included(entry)) return false;
        const stat = fs.lstatSync(entry);
        if (stat.isFile() && stat.nlink !== 1) throw new Error(`Cannot copy hard-linked file: ${entry}`);
        return true;
      } });
    };
    copy(source, target);
  }

  private initialize(workDir: string, copyRoot: string, repo: string): CopyMeta {
    const repoHead = head(repo);
    let strategy: Strategy = "directory_copy";
    if (repoHead) {
      try {
        git(["worktree", "add", "--detach", workDir, repoHead], repo);
        strategy = "git_worktree";
      } catch {
        this.removeWorktree(repo, workDir);
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }
    try {
      if (strategy === "directory_copy") this.copyRepository(repo, workDir);

      const index = path.join(copyRoot, "index.git");
      git(["init", "--bare", "--template=", index], copyRoot);
      fs.mkdirSync(path.join(index, "info"), { recursive: true });
      fs.writeFileSync(path.join(index, "info", "attributes"), "* -text -filter -ident -working-tree-encoding\n");
      const run = (args: string[]) => this.indexGit(copyRoot, workDir, args);
      this.stageFiles(copyRoot, workDir, true);
      run(["-c", "user.name=Sandbox", "-c", "user.email=sandbox@localhost",
        "commit", "--allow-empty", "-m", "sandbox baseline"]);
      const baseline = run(["rev-parse", "HEAD"]).toString().trim();
      if (strategy === "directory_copy") {
        const localGit = path.join(workDir, ".git");
        fs.cpSync(index, localGit, { recursive: true });
        git(["config", "core.bare", "false"], workDir);
        git(["config", "user.name", "Sandbox"], workDir);
        git(["config", "user.email", "sandbox@localhost"], workDir);
      }
      return { targetRepoPath: repo, strategy, baseRef: strategy === "git_worktree" ? repoHead! : baseline };
    } catch (error) {
      if (strategy === "git_worktree") this.removeWorktree(repo, workDir);
      throw error;
    }
  }

  private removeCopy(id: string, knownMeta?: CopyMeta | null): void {
    const { copyRoot, workDir, metaFile } = this.copyPaths(id);
    this.assertIdle(workDir);
    const meta = knownMeta ?? this.readMeta(metaFile);
    if (meta?.strategy === "git_worktree") this.removeWorktree(meta.targetRepoPath, workDir);
    fs.rmSync(copyRoot, { recursive: true, force: true });
  }

  private removeWorktree(repo: string, workDir: string): void {
    // The registered path is the manager's own checkout; the repo may have been moved.
    try { this.checkRepo(repo); git(["worktree", "remove", "--force", workDir], repo); }
    catch { /* Always remove the manager-owned copy below. */ }
  }
}

const deliverySelect = `SELECT d.id,d.space_id AS spaceId,d.session_id AS sessionId,d.sandbox_dir AS sandboxDir,
  d.target_repo_path AS targetRepoPath,d.strategy,d.base_ref AS baseRef,d.summary,d.diff_text AS diffText,
  d.changed_files_json AS changedFilesJson,d.status,d.approval_id AS approvalId,d.applied_backup_path AS appliedBackupPath,
  d.error_text AS errorText,d.created_at AS createdAt,d.resolved_at AS resolvedAt FROM sandbox_deliveries d`;
type DeliveryRow = Omit<SandboxDeliveryRecord, "changedFiles"> & { changedFilesJson: string };
function mapDelivery({ changedFilesJson, ...delivery }: DeliveryRow): SandboxDeliveryRecord {
  return { ...delivery, changedFiles: JSON.parse(changedFilesJson) as string[] };
}
