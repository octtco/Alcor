import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

interface HostReadOptions {
  productionDataDir: string;
  homeDir?: string;
}

export const MAX_HOST_TEXT_BYTES = 512_000;
const SKIP_NAMES = new Set([".git", "node_modules", ".venv"]);
const MAX_SEARCH_FILES = 800;
const MAX_SEARCH_MATCHES = 50;
const MAX_DIRECTORY_ENTRIES = 8_000;

function within(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function protectedKey(value: string): string {
  return process.platform === "darwin" ? value.normalize("NFD").toLowerCase() : value;
}

function canonicalProtectedPath(value: string): string {
  try {
    return fs.realpathSync(value);
  } catch {
    const parent = path.dirname(value);
    return parent === value ? value : path.join(canonicalProtectedPath(parent), path.basename(value));
  }
}

function hostReadPolicy({ productionDataDir, homeDir = os.homedir() }: HostReadOptions) {
  const home = path.resolve(homeDir);
  const protectedLocations = [
    productionDataDir, path.resolve(import.meta.dir, "../../../../data/assistant"),
    path.resolve(import.meta.dir, "../../kernel"), path.resolve(import.meta.dir, "../../eval"),
    ...[".ssh", ".aws", ".gnupg", "Library/Keychains", ".kube", ".netrc"].map((name) => path.join(home, name)),
    "/etc", "/private/etc", "/System", "/private/var/db",
  ].map((entry) => path.resolve(entry));
  const blocked = [...protectedLocations, ...protectedLocations.map(canonicalProtectedPath), "/var"].map(protectedKey);
  const homeKeys = [home, canonicalProtectedPath(home)].map(protectedKey);

  return {
    isBlocked(candidate: string, includeAncestors = false): boolean {
      const key = protectedKey(candidate);
      return blocked.some((entry) => within(key, entry) || (includeAncestors && within(entry, key)));
    },
    isBroadRoot(candidate: string): boolean {
      return candidate === path.parse(candidate).root || homeKeys.includes(protectedKey(candidate));
    },
  };
}

function absolutePath(rawPath: string): string {
  if (typeof rawPath !== "string" || !path.isAbsolute(rawPath) || rawPath.includes("\0"))
    throw new Error("An absolute local path without NUL bytes is required.");
  if (rawPath.split(path.sep).includes("..")) throw new Error("Parent path traversal is not allowed.");
  return path.resolve(rawPath);
}

function statWithoutSymlinks(filename: string): fs.Stats {
  const root = path.parse(filename).root;
  let current = root;
  let stat = fs.lstatSync(root);
  for (const segment of filename.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error("Symbolic links are not allowed.");
  }
  return stat;
}

function requireRegularFile(stat: fs.Stats): void {
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("A regular file without hard links is required.");
}

export function validateKnowledgeDirs(value: unknown, opts: HostReadOptions): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("readOnlyKnowledgeDirs must be an array of at most 20 paths.");
  const policy = hostReadPolicy(opts);
  const canonical = Array.from(value, (entry: unknown) => {
    if (typeof entry !== "string" || !entry.trim() || !path.isAbsolute(entry) || entry.includes("\0"))
      throw new Error("Each read-only knowledge directory must be a non-empty absolute path.");
    const resolved = fs.realpathSync(entry);
    if (policy.isBroadRoot(resolved) || policy.isBlocked(path.resolve(entry), true) || policy.isBlocked(resolved, true))
      throw new Error("Read-only knowledge directory overlaps a protected path.");
    if (!fs.statSync(resolved).isDirectory()) throw new Error("Read-only knowledge path must be an existing directory.");
    return resolved;
  });
  return [...new Set(canonical)];
}

function safeHostFile(rawPath: string, policy: ReturnType<typeof hostReadPolicy>): string {
  const filename = absolutePath(rawPath);
  if (policy.isBlocked(filename)) throw new Error("Host path is protected.");
  requireRegularFile(statWithoutSymlinks(filename));
  const canonical = fs.realpathSync(filename);
  if (policy.isBlocked(canonical)) throw new Error("Host path is protected.");
  return canonical;
}

export function assertSafeHostReadFile(rawPath: string, opts: HostReadOptions): string {
  return safeHostFile(rawPath, hostReadPolicy(opts));
}

export function readSafeUtf8File(filePath: string, maxBytes = MAX_HOST_TEXT_BYTES, truncate = false): {
  content: string; sizeBytes: number; truncated: boolean;
} {
  const filename = absolutePath(filePath);
  const expected = statWithoutSymlinks(filename);
  requireRegularFile(expected);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    const current = statWithoutSymlinks(filename);
    requireRegularFile(opened);
    requireRegularFile(current);
    if ([expected, current].some(({ dev, ino }) => dev !== opened.dev || ino !== opened.ino))
      throw new Error("File changed during open.");
    if (!truncate && opened.size > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes.`);
    const buffer = Buffer.alloc(Math.min(opened.size, maxBytes) + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const count = fs.readSync(fd, buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (count === 0) break;
      bytesRead += count;
    }
    const sizeBytes = fs.fstatSync(fd).size;
    if (!truncate && sizeBytes > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes.`);
    const truncated = sizeBytes > maxBytes || bytesRead > maxBytes;
    if (!truncate && truncated) throw new Error(`File exceeds ${maxBytes} bytes.`);
    const data = buffer.subarray(0, Math.min(bytesRead, maxBytes));
    if (data.includes(0)) throw new Error("Binary files containing NUL bytes are not supported.");
    try {
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data, { stream: truncated });
      return { content, sizeBytes, truncated };
    } catch {
      throw new Error("File must contain valid UTF-8 text.");
    }
  } finally {
    fs.closeSync(fd);
  }
}

function textLines(content: string): string[] {
  return content ? content.replace(/\r?\n$/, "").split(/\r?\n/) : [];
}

function safeDirectory(rawPath: string, policy: ReturnType<typeof hostReadPolicy>): string {
  const filename = absolutePath(rawPath);
  if (policy.isBlocked(filename)) throw new Error("Host path is protected.");
  if (!statWithoutSymlinks(filename).isDirectory()) throw new Error("A knowledge directory is required.");
  const canonical = fs.realpathSync(filename);
  if (policy.isBlocked(canonical)) throw new Error("Host path is protected.");
  return canonical;
}

function* directoryEntries(directory: string, budget: { remaining: number }) {
  const dir = fs.opendirSync(directory);
  try {
    while (budget.remaining > 0) {
      const entry = dir.readSync();
      if (!entry) break;
      budget.remaining -= 1;
      if (!SKIP_NAMES.has(entry.name) && (entry.isDirectory() || entry.isFile())) yield entry;
    }
  } finally {
    dir.closeSync();
  }
}

function searchDirectories(directories: string[], query: string, policy: ReturnType<typeof hostReadPolicy>) {
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const visitedDirs = new Set<string>();
  const pendingDirs = [...directories].reverse();
  const budget = { remaining: MAX_DIRECTORY_ENTRIES };
  let files = 0;
  while (pendingDirs.length && files < MAX_SEARCH_FILES && budget.remaining > 0) {
    const directory = pendingDirs.pop()!;
    try {
      const canonical = safeDirectory(directory, policy);
      if (visitedDirs.has(canonical)) continue;
      visitedDirs.add(canonical);
      for (const entry of directoryEntries(canonical, budget)) {
        const candidate = path.join(canonical, entry.name);
        if (entry.isDirectory()) {
          if (!policy.isBlocked(candidate)) pendingDirs.push(candidate);
          continue;
        }
        files += 1;
        try {
          const filename = safeHostFile(candidate, policy);
          const lines = textLines(readSafeUtf8File(filename).content);
          const nameMatches = entry.name.toLowerCase().includes(query);
          let foundLine = false;
          for (const [index, line] of lines.entries()) {
            if (!line.toLowerCase().includes(query)) continue;
            foundLine = true;
            matches.push({ path: filename, line: index + 1, text: line.slice(0, 300) });
            if (matches.length >= MAX_SEARCH_MATCHES) return matches;
          }
          if (!foundLine && nameMatches) {
            matches.push({ path: filename, line: 1, text: (lines[0] ?? "").slice(0, 300) });
            if (matches.length >= MAX_SEARCH_MATCHES) return matches;
          }
        } catch { /* Skip unreadable, protected or non-text files. */ }
        if (files >= MAX_SEARCH_FILES) return matches;
      }
    } catch { /* Skip inaccessible directories. */ }
  }
  return matches;
}

export function createKnowledgeReadTool(opts: { getAuthorizedDirs: (sessionId: string) => string[]; productionDataDir: string }): ToolHandler {
  return {
    descriptor: {
      name: "knowledge_read",
      description: "只读浏览、搜索或读取用户显式授权的只读知识库目录（及已绑定 Space 目录）中的文本文件，不可写入或访问未授权目录。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["roots", "list", "search", "read"] },
          path: { type: "string", description: "相对于授权目录的路径，或授权目录内的绝对路径" },
          query: { type: "string", minLength: 1, maxLength: 200 },
          startLine: { type: "integer", minimum: 1 },
          maxLines: { type: "integer", minimum: 1, maximum: 400 },
        },
        required: ["action"],
        additionalProperties: false,
      },
      defaultPermission: "auto_allow",
      sideEffect: false,
      egressTarget: "local",
      resultDataClass: "personal",
    },
    async execute(args, ctx) {
      const policy = hostReadPolicy(opts);
      const roots = [...new Set(opts.getAuthorizedDirs(ctx.sessionId).flatMap((root) => {
        try {
          const canonical = safeDirectory(root, policy);
          return policy.isBroadRoot(canonical) ? [] : [canonical];
        } catch { return []; }
      }))];
      if (args.action === "roots") {
        return { output: roots.length ? { roots } : { roots, message: "用户尚未配置只读知识库目录。" } };
      }
      if (!roots.length) throw new Error("用户尚未配置只读知识库目录。");
      const rawPath = typeof args.path === "string" ? args.path : "";
      if (args.action === "read" && !rawPath.trim()) throw new Error("A file path is required for read.");
      if (rawPath.includes("\0") || rawPath.split(path.sep).includes(".."))
        throw new Error("Invalid knowledge path: NUL bytes and parent traversal are not allowed.");

      const candidates = path.isAbsolute(rawPath) ? [path.resolve(rawPath)] : roots.map((root) => path.resolve(root, rawPath));
      if (candidates.some((candidate) => !roots.some((root) => within(candidate, root))))
        throw new Error("Path is outside the authorized knowledge directories.");
      const resolveTarget = (file: boolean) => {
        const errors: unknown[] = [];
        for (const candidate of candidates) {
          try {
            const canonical = file ? safeHostFile(candidate, policy) : safeDirectory(candidate, policy);
            if (!roots.some((root) => within(canonical, root) && (!file || canonical !== root)))
              throw new Error("Path is outside the authorized knowledge directories.");
            return canonical;
          } catch (error) {
            errors.push(error);
          }
        }
        throw errors.find((error) => (error as NodeJS.ErrnoException).code !== "ENOENT") ?? errors[0];
      };

      if (args.action === "list") {
        const directory = resolveTarget(false);
        const entries: Array<{ name: string; path: string; type: "directory" | "file" }> = [];
        for (const entry of directoryEntries(directory, { remaining: MAX_DIRECTORY_ENTRIES })) {
          const candidate = path.join(directory, entry.name);
          if (policy.isBlocked(candidate)) continue;
          entries.push({ name: entry.name, path: candidate, type: entry.isDirectory() ? "directory" : "file" });
          if (entries.length >= 200) break;
        }
        return { output: { path: directory, entries } };
      }
      if (args.action === "search") {
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        if (!query) throw new Error("A non-empty query is required for search.");
        return { output: { matches: searchDirectories(rawPath ? [resolveTarget(false)] : roots, query, policy) } };
      }
      const filename = resolveTarget(true);
      const lines = textLines(readSafeUtf8File(filename).content);
      const startLine = typeof args.startLine === "number" ? args.startLine : 1;
      const maxLines = typeof args.maxLines === "number" ? args.maxLines : 200;
      const endLine = Math.min(lines.length, startLine + maxLines - 1);
      const content = lines.slice(startLine - 1, endLine).map((line, index) => `${startLine + index}: ${line}`).join("\n");
      return { output: { path: filename, startLine, endLine, totalLines: lines.length, truncated: endLine < lines.length, content } };
    },
  };
}

export function createHostReadFileTool(opts: { productionDataDir: string }): ToolHandler {
  return {
    descriptor: {
      name: "host_read_file",
      description: "向用户发起一次性提权审批，只读获取授权目录之外的单个本地文本文件（须用户在对话提权卡片或待拍板中批准后才执行）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", minLength: 2, maxLength: 600 },
          reason: { type: "string", maxLength: 300 },
          maxChars: { type: "integer", minimum: 500, maximum: 64_000 },
        },
        required: ["path"],
        additionalProperties: false,
      },
      defaultPermission: "single_approval",
      forbidAutoAllow: true,
      sideEffect: false,
      egressTarget: "local",
      resultDataClass: "restricted",
      nonSandboxWarning: "单次宿主机文件只读提权：将只读加载该绝对路径的文本内容（审批绑定完整路径哈希；~/.ssh、钥匙串与生产库始终硬拦截）。",
    },
    async execute(args) {
      const canonical = assertSafeHostReadFile(String(args.path), opts);
      const file = readSafeUtf8File(canonical, MAX_HOST_TEXT_BYTES, true);
      const maxChars = typeof args.maxChars === "number" ? args.maxChars : 24_000;
      return {
        output: { path: canonical, basename: path.basename(canonical), sizeBytes: file.sizeBytes,
          truncated: file.truncated || file.content.length > maxChars, content: file.content.slice(0, maxChars) },
        dataClass: "restricted",
      };
    },
  };
}
