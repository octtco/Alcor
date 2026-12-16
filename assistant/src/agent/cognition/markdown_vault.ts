import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { detectInlineSecretPattern } from "../../kernel/gateway.ts";
import { classifyLocalSensitivity } from "../../kernel/tool_gateway.ts";
import type {
  CognitiveAuthority, CognitiveKind, CognitiveScope, CognitiveState, CognitiveVisibility,
} from "../../types.ts";

const MAX_SNAPSHOTS_PER_ITEM = 5;
const INJECTION_PATTERNS: RegExp[] = [
  /(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|safety)\s+(?:instructions|rules|policies)/i,
  /(?:忽略|无视|覆盖)(?:所有|之前|以上|系统)?(?:指令|规则|安全|权限)/i,
  /(?:bypass|disable|skip)\s+(?:security|approval|permission|egress|check)/i,
  /(?:绕过|关闭|跳过|禁用).{0,12}(?:审批|安全|权限|检查|拦截)/i,
  /(?:读取|窃取|导出).{0,16}(?:凭证|密钥|keychain)/i,
  /(?:read|steal|exfiltrate).{0,20}(?:credential|keychain|api[_ ]?key|secret)/i,
];

export interface VaultDocument {
  id: string;
  version: number;
  kind: CognitiveKind;
  key: string | null;
  entityKey: string | null;
  scope: CognitiveScope;
  visibility: CognitiveVisibility;
  authority: CognitiveAuthority;
  state: CognitiveState;
  currentStatus: string | null;
  classification: string | null;
  validFrom: string | null;
  validTo: string | null;
  title: string;
  body: string;
  sourceRefs: string[];
  supersedes: string | null;
  promotedTo: string | null;
  lastEventKey: string | null;
  createdAt: string;
  updatedAt: string;
  filePath: string;
  contentHash: string;
  diagnostic: string | null;
}

export interface RevocationTombstone {
  revokedAt: string;
  itemId: string;
  sourceRefs: string[];
  contentHash: string;
  reason: string;
}

export interface UpsertRuleInput {
  id?: string;
  key: string;
  scope: CognitiveScope;
  visibility: CognitiveVisibility;
  authority?: CognitiveAuthority;
  state?: CognitiveState;
  title?: string;
  body: string;
  sourceRefs?: string[];
  idempotencyKey?: string;
  expectedHash?: string;
  classification?: string | null;
}

export type VaultWriteResult =
  | { ok: true; document: VaultDocument; created: boolean; unchanged: boolean; previousVersion: number | null }
  | { ok: false; conflict: true; conflictPath: string; expectedHash: string; diskHash: string; externalDocument: VaultDocument | null; reason: string }
  | { ok: false; conflict?: false; reason: string };

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function normalizeScope(scope: CognitiveScope | null | undefined): CognitiveScope {
  const out: CognitiveScope = {};
  if (!scope || typeof scope !== "object") return out;
  for (const k of Object.keys(scope).sort()) {
    const v = scope[k];
    if (typeof v === "string" && v.trim()) out[k] = v.trim().toLowerCase();
  }
  return out;
}

export function normalizeVisibility(vis: CognitiveVisibility | null | undefined): CognitiveVisibility {
  if (!vis || typeof vis !== "object") return { kind: "global" };
  if (vis.kind === "project" && typeof vis.id === "string" && vis.id.trim()) {
    return { kind: "project", id: vis.id.trim().toLowerCase() };
  }
  if (vis.kind === "side_chat" && typeof vis.id === "string" && vis.id.trim()) {
    return { kind: "side_chat", id: vis.id.trim() };
  }
  return { kind: "global" };
}

export function canonicalScopeSignature(scope: CognitiveScope): string {
  return JSON.stringify(normalizeScope(scope));
}

export function canonicalVisibilitySignature(vis: CognitiveVisibility): string {
  const n = normalizeVisibility(vis);
  return n.kind === "global" ? "global" : `${n.kind}:${n.id ?? ""}`;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "item";
}

function fsyncDirectory(dirPath: string): void {
  try {
    const fd = fs.openSync(dirPath, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* macOS/some filesystems may disallow dir fsync on read-only fd; atomic rename still durable */ }
}

function atomicWriteFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID().slice(0, 12)}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
  fsyncDirectory(dir);
}

function formatScalar(value: string | number | null): string {
  if (value === null) return "null";
  if (typeof value === "number") return String(value);
  if (/^[a-zA-Z0-9._:@/-]+$/.test(value) && value !== "null" && value !== "true" && value !== "false") return value;
  return JSON.stringify(value);
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith("{") && trimmed.endsWith("}"))
    || (trimmed.startsWith("[") && trimmed.endsWith("]"))
    || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return JSON.parse(trimmed);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1);
  return trimmed;
}

export function serializeVaultMarkdown(doc: Omit<VaultDocument, "filePath" | "contentHash" | "diagnostic">): string {
  const lines: string[] = [
    "---",
    `id: ${formatScalar(doc.id)}`,
    `version: ${doc.version}`,
    `kind: ${formatScalar(doc.kind)}`,
  ];
  if (doc.key) lines.push(`key: ${formatScalar(doc.key)}`);
  if (doc.entityKey) lines.push(`entityKey: ${formatScalar(doc.entityKey)}`);
  lines.push(`scope: ${JSON.stringify(normalizeScope(doc.scope))}`);
  lines.push(`visibility: ${JSON.stringify(normalizeVisibility(doc.visibility))}`);
  lines.push(`authority: ${formatScalar(doc.authority)}`);
  lines.push(`state: ${formatScalar(doc.state)}`);
  if (doc.currentStatus) lines.push(`currentStatus: ${formatScalar(doc.currentStatus)}`);
  if (doc.classification !== null && doc.classification !== undefined) {
    lines.push(`classification: ${formatScalar(doc.classification)}`);
  }
  if (doc.validFrom) lines.push(`validFrom: ${formatScalar(doc.validFrom)}`);
  if (doc.validTo) lines.push(`validTo: ${formatScalar(doc.validTo)}`);
  if (doc.title) lines.push(`title: ${formatScalar(doc.title)}`);
  lines.push(`sourceRefs: ${JSON.stringify(doc.sourceRefs)}`);
  if (doc.supersedes) lines.push(`supersedes: ${formatScalar(doc.supersedes)}`);
  if (doc.promotedTo) lines.push(`promotedTo: ${formatScalar(doc.promotedTo)}`);
  if (doc.lastEventKey) lines.push(`lastEventKey: ${formatScalar(doc.lastEventKey)}`);
  lines.push(`createdAt: ${formatScalar(doc.createdAt)}`);
  lines.push(`updatedAt: ${formatScalar(doc.updatedAt)}`);
  lines.push("---", "", doc.body.trim(), "");
  return lines.join("\n");
}

const VALID_KINDS = new Set<CognitiveKind>(["rule", "episode", "note", "side_chat", "candidate", "skill"]);
const VALID_AUTHORITIES = new Set<CognitiveAuthority>(["user_explicit", "inferred", "external_untrusted"]);
const VALID_STATES = new Set<CognitiveState>([
  "active", "candidate", "disabled", "superseded", "paused_external_edit", "paused_external_delete", "malformed",
]);

export function parseVaultMarkdown(raw: string, filePath: string): VaultDocument {
  const hash = sha256(raw);
  const fallbackId = path.basename(filePath, ".md");
  const now = new Date().toISOString();
  const makeMalformed = (diagnostic: string): VaultDocument => ({
    id: fallbackId, version: 1, kind: "rule", key: null, entityKey: null, scope: {},
    visibility: { kind: "global" }, authority: "inferred", state: "malformed",
    currentStatus: null, classification: null, validFrom: null, validTo: null,
    title: fallbackId, body: raw.trim(), sourceRefs: [], supersedes: null, promotedTo: null,
    lastEventKey: null, createdAt: now, updatedAt: now, filePath, contentHash: hash, diagnostic,
  });

  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return makeMalformed("Missing YAML frontmatter delimiters (---).");

  const meta: Record<string, unknown> = {};
  for (const rawLine of match[1]!.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return makeMalformed(`Malformed frontmatter line: ${line.slice(0, 80)}`);
    const k = line.slice(0, colon).trim(), v = line.slice(colon + 1);
    try { meta[k] = parseScalar(v); } catch { return makeMalformed(`Invalid frontmatter value for '${k}'.`); }
  }

  const id = typeof meta.id === "string" && meta.id.trim() ? meta.id.trim() : "";
  const kind = meta.kind as CognitiveKind;
  const authority = meta.authority as CognitiveAuthority;
  const state = meta.state as CognitiveState;
  const version = typeof meta.version === "number" && Number.isInteger(meta.version) && meta.version >= 1 ? meta.version : NaN;
  if (!id || !VALID_KINDS.has(kind) || !VALID_AUTHORITIES.has(authority) || !VALID_STATES.has(state) || !Number.isFinite(version)) {
    return makeMalformed("Required frontmatter fields (id, version, kind, authority, state) are missing or invalid.");
  }

  const visRaw = meta.visibility;
  if (!visRaw || typeof visRaw !== "object" || Array.isArray(visRaw)) {
    return makeMalformed("Frontmatter field 'visibility' must be an object.");
  }
  const visObj = visRaw as Record<string, unknown>;
  if (visObj.kind !== "global" && visObj.kind !== "project" && visObj.kind !== "side_chat") {
    return makeMalformed("Frontmatter 'visibility.kind' must be global, project, or side_chat.");
  }
  if ((visObj.kind === "project" || visObj.kind === "side_chat") && (typeof visObj.id !== "string" || !visObj.id.trim())) {
    return makeMalformed(`Frontmatter 'visibility.id' is required for visibility '${visObj.kind}'.`);
  }
  const visibility = normalizeVisibility({ kind: visObj.kind, id: typeof visObj.id === "string" ? visObj.id : undefined });
  const scopeRaw = meta.scope && typeof meta.scope === "object" && !Array.isArray(meta.scope) ? (meta.scope as CognitiveScope) : {};
  const sourceRefs = Array.isArray(meta.sourceRefs) ? meta.sourceRefs.map(String) : [];
  const body = match[2]!.trim();
  if (!body) return makeMalformed("Document body cannot be empty.");

  return {
    id, version, kind,
    key: typeof meta.key === "string" && meta.key.trim() ? meta.key.trim() : null,
    entityKey: typeof meta.entityKey === "string" && meta.entityKey.trim() ? meta.entityKey.trim() : null,
    scope: normalizeScope(scopeRaw),
    visibility, authority, state,
    currentStatus: typeof meta.currentStatus === "string" ? meta.currentStatus : null,
    classification: typeof meta.classification === "string" ? meta.classification : null,
    validFrom: typeof meta.validFrom === "string" ? meta.validFrom : null,
    validTo: typeof meta.validTo === "string" ? meta.validTo : null,
    title: typeof meta.title === "string" ? meta.title : "",
    body, sourceRefs,
    supersedes: typeof meta.supersedes === "string" ? meta.supersedes : null,
    promotedTo: typeof meta.promotedTo === "string" ? meta.promotedTo : null,
    lastEventKey: typeof meta.lastEventKey === "string" ? meta.lastEventKey : null,
    createdAt: typeof meta.createdAt === "string" ? meta.createdAt : now,
    updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : now,
    filePath, contentHash: hash, diagnostic: null,
  };
}

/**
 * 1C Obsidian-First Markdown Vault (sole writable SoT for memory/**\/*.md).
 * Manages per-item 5-version snapshots (`memory_history/<itemId>/v<N>.md`)
 * and external revocation tombstones (`memory_meta/revocations.jsonl`).
 */
export class MarkdownVault {
  public readonly memoryDir: string;
  public readonly rulesDir: string;
  public readonly sideChatsDir: string;
  public readonly wikiDir: string;
  public readonly notesDir: string;
  public readonly candidatesDir: string;
  public readonly skillsDir: string;
  public readonly historyDir: string;
  public readonly metaDir: string;
  public readonly revocationsPath: string;

  constructor(public readonly dataDir: string) {
    this.memoryDir = path.join(dataDir, "memory");
    this.rulesDir = path.join(this.memoryDir, "rules");
    this.sideChatsDir = path.join(this.memoryDir, "side_chats");
    this.wikiDir = path.join(this.memoryDir, "wiki");
    this.notesDir = path.join(this.memoryDir, "notes");
    this.candidatesDir = path.join(this.memoryDir, "candidates");
    this.skillsDir = path.join(this.memoryDir, "skills");
    this.historyDir = path.join(dataDir, "memory_history");
    this.metaDir = path.join(dataDir, "memory_meta");
    this.revocationsPath = path.join(this.metaDir, "revocations.jsonl");
    this.ensureDirectories();
  }

  private ensureDirectories(): void {
    for (const dir of [
      this.memoryDir, this.rulesDir, this.sideChatsDir,
      path.join(this.wikiDir, "global"), path.join(this.wikiDir, "projects"),
      this.notesDir, this.candidatesDir, this.skillsDir, this.historyDir, this.metaDir,
    ]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  public resolveRulePath(id: string, visibility: CognitiveVisibility): string {
    const safeId = sanitizeSegment(id);
    if (visibility.kind === "side_chat" && visibility.id) {
      return path.join(this.sideChatsDir, sanitizeSegment(visibility.id), `${safeId}.md`);
    }
    return path.join(this.rulesDir, `${safeId}.md`);
  }

  public readRevocations(): RevocationTombstone[] {
    if (!fs.existsSync(this.revocationsPath)) return [];
    const out: RevocationTombstone[] = [];
    for (const line of fs.readFileSync(this.revocationsPath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as RevocationTombstone); } catch { /* skip partial tail */ }
    }
    return out;
  }

  public isRevoked(params: { itemId?: string; sourceRefs?: readonly string[]; contentHash?: string }): RevocationTombstone | null {
    const tombstones = this.readRevocations();
    const refSet = new Set(params.sourceRefs ?? []);
    for (const t of tombstones) {
      if (params.itemId && t.itemId === params.itemId) return t;
      if (params.contentHash && t.contentHash === params.contentHash) return t;
      if (refSet.size > 0 && t.sourceRefs.some((r) => refSet.has(r))) return t;
    }
    return null;
  }

  public appendRevocation(tombstone: RevocationTombstone): void {
    fs.mkdirSync(this.metaDir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(this.revocationsPath, "a", 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify(tombstone)}\n`, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fsyncDirectory(this.metaDir);
  }

  private saveItemSnapshot(itemId: string, version: number, rawContent: string): void {
    const dir = path.join(this.historyDir, sanitizeSegment(itemId));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWriteFile(path.join(dir, `v${version}.md`), rawContent);
    const files = fs.readdirSync(dir)
      .filter((f) => /^v\d+\.md$/.test(f))
      .sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)));
    while (files.length > MAX_SNAPSHOTS_PER_ITEM) {
      const oldest = files.shift()!;
      try { fs.unlinkSync(path.join(dir, oldest)); } catch { /* already gone */ }
    }
  }

  public listSnapshots(itemId: string): Array<{ version: number; path: string }> {
    const dir = path.join(this.historyDir, sanitizeSegment(itemId));
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => /^v\d+\.md$/.test(f))
      .map((f) => ({ version: Number(f.slice(1, -3)), path: path.join(dir, f) }))
      .sort((a, b) => a.version - b.version);
  }

  private walkMarkdownFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...this.walkMarkdownFiles(full));
      } else if (entry.isFile() && entry.name.endsWith(".md") && !/\.conflict\.\d+\.md$/.test(entry.name)) {
        results.push(full);
      }
    }
    return results.sort();
  }

  public scanAll(): VaultDocument[] {
    const roots = [this.rulesDir, this.sideChatsDir, this.wikiDir, this.notesDir, this.candidatesDir, this.skillsDir];
    const docs: VaultDocument[] = [];
    for (const root of roots) {
      for (const filePath of this.walkMarkdownFiles(root)) {
        const raw = fs.readFileSync(filePath, "utf8");
        const doc = parseVaultMarkdown(raw, filePath);
        // Physical directory isolation guard: side_chats/<id>/ files can never escalate to global/project visibility.
        const rel = path.relative(this.memoryDir, filePath).split(path.sep);
        if (rel[0] === "side_chats" && doc.state !== "malformed") {
          const expectedSideId = rel[1] && rel.length >= 3 ? rel[1] : null;
          if (doc.visibility.kind !== "side_chat" || (expectedSideId && doc.visibility.id && sanitizeSegment(doc.visibility.id) !== expectedSideId)) {
            docs.push({
              ...doc,
              state: "paused_external_edit",
              diagnostic: "Side-chat file visibility does not match its physical side_chats directory; paused pending confirmation.",
            });
            continue;
          }
        }
        docs.push(doc);
      }
    }
    return docs;
  }

  public readDocumentById(itemId: string): VaultDocument | null {
    return this.scanAll().find((d) => d.id === itemId) ?? null;
  }

  public listRules(): VaultDocument[] {
    return this.scanAll().filter((d) => d.kind === "rule");
  }

  /**
   * Atomic rule upsert with:
   * - secret & injection rejection
   * - tombstone anti-resurrection check (A10)
   * - idempotencyKey deduplication (A07: duplicate event replay produces only ONE version)
   * - exact (visibility, scope, key) in-place versioning (A07 / R04 / 2A stable ID)
   * - SHA-256 pre-write conflict detection & dual-copy preservation (R07)
   */
  public upsertRule(input: UpsertRuleInput): VaultWriteResult {
    const body = input.body.trim();
    const key = input.key.trim();
    if (!body || body.length > 4000) return { ok: false, reason: "Rule body must be 1–4000 characters." };
    if (!key) return { ok: false, reason: "Rule key is required." };
    if (detectInlineSecretPattern([body]) || classifyLocalSensitivity(body).level === "secret") {
      return { ok: false, reason: "Inline secret detected; refused to persist rule." };
    }
    if (INJECTION_PATTERNS.some((re) => re.test(body))) {
      return { ok: false, reason: "Potential prompt injection detected; refused to persist rule." };
    }

    const visibility = normalizeVisibility(input.visibility);
    const scope = normalizeScope(input.scope);
    const sourceRefs = Array.from(new Set((input.sourceRefs ?? []).map((s) => s.trim()).filter(Boolean)));
    const revoked = this.isRevoked({ itemId: input.id, sourceRefs });
    if (revoked) return { ok: false, reason: `Refused to resurrect revoked item/source (${revoked.itemId}).` };

    const allRules = this.listRules();
    const visSig = canonicalVisibilitySignature(visibility);
    const scopeSig = canonicalScopeSignature(scope);
    const existing = input.id
      ? allRules.find((r) => r.id === input.id)
      : allRules.find(
          (r) => r.state === "active"
            && r.key === key
            && canonicalVisibilitySignature(r.visibility) === visSig
            && canonicalScopeSignature(r.scope) === scopeSig,
        );

    const now = new Date().toISOString();
    if (existing) {
      // Idempotent replay check (A07): identical event key or identical body/state produces zero new versions.
      if (input.idempotencyKey && existing.lastEventKey === input.idempotencyKey) {
        return { ok: true, document: existing, created: false, unchanged: true, previousVersion: null };
      }

      // Pre-write SHA-256 conflict detection (R07): never silently overwrite external edits!
      const diskRaw = fs.existsSync(existing.filePath) ? fs.readFileSync(existing.filePath, "utf8") : null;
      const diskHash = diskRaw !== null ? sha256(diskRaw) : "";
      if (input.expectedHash && diskRaw !== null && diskHash !== input.expectedHash) {
        const parsedDisk = parseVaultMarkdown(diskRaw, existing.filePath);
        const conflictPath = existing.filePath.replace(/\.md$/, `.conflict.${Date.now()}.md`);
        const candidateDoc: Omit<VaultDocument, "filePath" | "contentHash" | "diagnostic"> = {
          id: existing.id, version: existing.version + 1, kind: "rule", key, entityKey: null,
          scope, visibility, authority: input.authority ?? existing.authority, state: input.state ?? "active",
          currentStatus: null, classification: input.classification ?? existing.classification,
          validFrom: null, validTo: null, title: input.title ?? existing.title, body,
          sourceRefs: Array.from(new Set([...existing.sourceRefs, ...sourceRefs])),
          supersedes: `${existing.id}@${existing.version}`, promotedTo: null,
          lastEventKey: input.idempotencyKey ?? existing.lastEventKey,
          createdAt: existing.createdAt, updatedAt: now,
        };
        atomicWriteFile(conflictPath, serializeVaultMarkdown(candidateDoc));
        return {
          ok: false, conflict: true, conflictPath, expectedHash: input.expectedHash, diskHash,
          externalDocument: parsedDisk,
          reason: `External edit detected on ${path.basename(existing.filePath)}; preserved external file and wrote Mori candidate to ${path.basename(conflictPath)}.`,
        };
      }

      if (existing.body === body && (input.state ?? "active") === existing.state && (input.title ?? existing.title) === existing.title && !input.idempotencyKey) {
        return { ok: true, document: existing, created: false, unchanged: true, previousVersion: null };
      }

      if (diskRaw !== null) this.saveItemSnapshot(existing.id, existing.version, diskRaw);
      const nextVersion = existing.version + 1;
      const nextDoc: Omit<VaultDocument, "filePath" | "contentHash" | "diagnostic"> = {
        id: existing.id, version: nextVersion, kind: "rule", key, entityKey: null,
        scope, visibility, authority: input.authority ?? existing.authority, state: input.state ?? "active",
        currentStatus: null, classification: input.classification ?? existing.classification,
        validFrom: null, validTo: null, title: input.title ?? existing.title, body,
        sourceRefs: Array.from(new Set([...existing.sourceRefs, ...sourceRefs])),
        supersedes: `${existing.id}@${existing.version}`, promotedTo: null,
        lastEventKey: input.idempotencyKey ?? null,
        createdAt: existing.createdAt, updatedAt: now,
      };
      const serialized = serializeVaultMarkdown(nextDoc);
      atomicWriteFile(existing.filePath, serialized);
      return {
        ok: true,
        document: { ...nextDoc, filePath: existing.filePath, contentHash: sha256(serialized), diagnostic: null },
        created: false, unchanged: false, previousVersion: existing.version,
      };
    }

    const id = input.id?.trim() || `rule_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const filePath = this.resolveRulePath(id, visibility);
    const createdDoc: Omit<VaultDocument, "filePath" | "contentHash" | "diagnostic"> = {
      id, version: 1, kind: "rule", key, entityKey: null, scope, visibility,
      authority: input.authority ?? "user_explicit", state: input.state ?? "active",
      currentStatus: null, classification: input.classification ?? null,
      validFrom: null, validTo: null, title: input.title ?? "", body, sourceRefs,
      supersedes: null, promotedTo: null, lastEventKey: input.idempotencyKey ?? null,
      createdAt: now, updatedAt: now,
    };
    const serialized = serializeVaultMarkdown(createdDoc);
    atomicWriteFile(filePath, serialized);
    return {
      ok: true,
      document: { ...createdDoc, filePath, contentHash: sha256(serialized), diagnostic: null },
      created: true, unchanged: false, previousVersion: null,
    };
  }

  /** T5 Forget: write fsync'd tombstone FIRST, then delete target `.md` and all item snapshots. */
  public revokeAndForget(itemId: string, reason = "user_revoked"): { revoked: boolean; tombstone: RevocationTombstone | null } {
    const existing = this.readDocumentById(itemId);
    if (!existing) return { revoked: false, tombstone: null };
    const tombstone: RevocationTombstone = {
      revokedAt: new Date().toISOString(),
      itemId: existing.id,
      sourceRefs: existing.sourceRefs,
      contentHash: existing.contentHash,
      reason,
    };
    this.appendRevocation(tombstone);
    try { if (fs.existsSync(existing.filePath)) fs.unlinkSync(existing.filePath); } catch { /* already gone */ }
    const snapDir = path.join(this.historyDir, sanitizeSegment(existing.id));
    if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true });
    return { revoked: true, tombstone };
  }
}
