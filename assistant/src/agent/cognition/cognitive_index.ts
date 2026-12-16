import type { KernelDatabase } from "../../kernel/db.ts";
import type {
  CognitiveAuthority, CognitiveIndexRecord, CognitiveKind, CognitiveScope, CognitiveState, CognitiveVisibility,
} from "../../types.ts";
import {
  type MarkdownVault, type VaultDocument, type UpsertRuleInput, type VaultWriteResult,
  normalizeScope, normalizeVisibility,
} from "./markdown_vault.ts";

export function extractLexicalTerms(text: string): string[] {
  const lower = text.toLowerCase();
  const terms = new Set<string>();
  for (const m of lower.matchAll(/[a-z0-9_]{2,32}/g)) terms.add(m[0]!);
  for (const run of lower.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const s = run[0]!;
    if (s.length <= 8) terms.add(s);
    for (let i = 0; i <= s.length - 2; i += 1) terms.add(s.slice(i, i + 2));
  }
  return Array.from(terms);
}

type RowObj = Record<string, unknown>;
const str = (v: unknown, fb = "") => (v == null ? fb : String(v));
const opt = (v: unknown) => (v == null ? null : String(v));

function visibilityRank(kind: CognitiveVisibility["kind"]): number {
  return kind === "global" ? 2 : kind === "project" ? 1 : 0;
}

/**
 * One-way rebuildable derived index (SQLite `cognitive_index` + `lexical_terms` + `cognitive_fts`).
 * Strictly synchronized FROM `MarkdownVault` (sole writable SoT) — NEVER writes back to `.md`.
 */
export class CognitiveIndex {
  private failNextUpsertError: string | null = null;

  constructor(
    private readonly db: KernelDatabase,
    public readonly vault: MarkdownVault,
  ) {}

  /** Test fault-injection hook for R08 (MD atomic write succeeds, SQLite index update fails). */
  public injectNextIndexFailure(message: string): void {
    this.failNextUpsertError = message;
  }

  public upsertRuleAndSync(input: UpsertRuleInput): VaultWriteResult & { syncPending?: boolean; syncError?: string } {
    const res = this.vault.upsertRule(input);
    if (!res.ok) return res;
    try {
      this.upsertDocument(res.document, { internalWrite: true });
      return res;
    } catch (err) {
      // T3 / R08: file is durably saved on disk; report "saved, sync pending" without duplicating on restart.
      return {
        ...res,
        syncPending: true,
        syncError: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public revokeAndForget(itemId: string, reason = "user_revoked"): { revoked: boolean } {
    const res = this.vault.revokeAndForget(itemId, reason);
    this.removeItem(itemId);
    return { revoked: res.revoked };
  }

  public upsertDocument(doc: VaultDocument, opts: { internalWrite?: boolean } = {}): CognitiveIndexRecord {
    if (this.failNextUpsertError) {
      const msg = this.failNextUpsertError;
      this.failNextUpsertError = null;
      throw new Error(msg);
    }

    const prev = this.getItem(doc.id);
    let effectiveState: CognitiveState = doc.state;
    let diagnostic = doc.diagnostic;

    // External tamper / privilege-escalation guard (§6.1): external edits cannot silently escalate
    // authority to user_explicit or broaden visibility (e.g. side_chat -> global/project).
    if (!opts.internalWrite && prev && prev.contentHash !== doc.contentHash && effectiveState !== "malformed") {
      const escalatedAuthority = prev.authority !== "user_explicit" && doc.authority === "user_explicit";
      const broadenedVisibility = visibilityRank(doc.visibility.kind) > visibilityRank(prev.visibility.kind)
        || (doc.visibility.kind === prev.visibility.kind && (doc.visibility.id ?? "") !== (prev.visibility.id ?? ""));
      if (escalatedAuthority || broadenedVisibility) {
        effectiveState = "paused_external_edit";
        diagnostic = escalatedAuthority
          ? "External edit attempted to escalate authority to user_explicit; paused pending in-app confirmation."
          : "External edit attempted to broaden visibility boundary; paused pending in-app confirmation.";
      }
    }

    const scope = normalizeScope(doc.scope);
    const vis = normalizeVisibility(doc.visibility);
    const scopeText = Object.entries(scope).map(([k, v]) => `${k}:${v}`).join(" ");
    const terms = effectiveState === "active" || effectiveState === "candidate"
      ? extractLexicalTerms(`${doc.title} ${doc.key ?? ""} ${doc.entityKey ?? ""} ${scopeText} ${doc.body}`)
      : [];

    this.db.raw.transaction(() => {
      this.db.raw.query(
        `INSERT INTO cognitive_index (
          item_id, version, kind, rule_key, entity_key, scope_json, visibility_kind, visibility_id,
          authority, state, current_status, classification, valid_from, valid_to, title, body,
          file_path, content_hash, source_refs_json, supersedes, promoted_to, diagnostic, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_id) DO UPDATE SET
          version=excluded.version, kind=excluded.kind, rule_key=excluded.rule_key, entity_key=excluded.entity_key,
          scope_json=excluded.scope_json, visibility_kind=excluded.visibility_kind, visibility_id=excluded.visibility_id,
          authority=excluded.authority, state=excluded.state, current_status=excluded.current_status,
          classification=excluded.classification, valid_from=excluded.valid_from, valid_to=excluded.valid_to,
          title=excluded.title, body=excluded.body, file_path=excluded.file_path, content_hash=excluded.content_hash,
          source_refs_json=excluded.source_refs_json, supersedes=excluded.supersedes, promoted_to=excluded.promoted_to,
          diagnostic=excluded.diagnostic, updated_at=excluded.updated_at`
      ).run(
        doc.id, doc.version, doc.kind, doc.key, doc.entityKey, JSON.stringify(scope), vis.kind, vis.id ?? "",
        doc.authority, effectiveState, doc.currentStatus, doc.classification, doc.validFrom, doc.validTo,
        doc.title, doc.body, doc.filePath, doc.contentHash, JSON.stringify(doc.sourceRefs), doc.supersedes,
        doc.promotedTo, diagnostic, doc.createdAt, doc.updatedAt,
      );

      this.db.raw.query("DELETE FROM lexical_terms WHERE source_kind = 'cognitive' AND source_id = ?").run(doc.id);
      const insTerm = this.db.raw.query(
        "INSERT OR IGNORE INTO lexical_terms (term, source_kind, source_id, session_id, visibility_kind, visibility_id, created_at) VALUES (?, 'cognitive', ?, '', ?, ?, ?)"
      );
      for (const term of terms) insTerm.run(term, doc.id, vis.kind, vis.id ?? "", doc.updatedAt);

      this.db.raw.query("DELETE FROM cognitive_fts WHERE item_id = ?").run(doc.id);
      if (effectiveState === "active" || effectiveState === "candidate") {
        this.db.raw.query("INSERT INTO cognitive_fts (item_id, title, body, scope_text) VALUES (?, ?, ?, ?)")
          .run(doc.id, doc.title || doc.key || "", doc.body, scopeText);
      }
    })();

    return this.getItem(doc.id)!;
  }

  public removeItem(itemId: string): void {
    this.db.raw.transaction(() => {
      this.db.raw.query("DELETE FROM cognitive_index WHERE item_id = ?").run(itemId);
      this.db.raw.query("DELETE FROM lexical_terms WHERE source_kind = 'cognitive' AND source_id = ?").run(itemId);
      this.db.raw.query("DELETE FROM cognitive_fts WHERE item_id = ?").run(itemId);
    })();
  }

  /**
   * One-way reconciliation from `memory/**\/*.md` into SQLite derived tables.
   * - Heals any prior index write failure on restart without creating duplicates (R08).
   * - Detects external file deletion and pauses delivery WITHOUT writing permanent revocations (§6.1).
   * - Detects malformed external edits and pauses delivery with diagnostics (R07).
   */
  public syncFromVault(): { synced: number; pausedDeleted: number; malformed: number } {
    const docs = this.vault.scanAll();
    const seenIds = new Set<string>();
    let synced = 0, malformed = 0;

    for (const doc of docs) {
      // Never index an item whose id/source is explicitly revoked in revocations.jsonl.
      if (this.vault.isRevoked({ itemId: doc.id, sourceRefs: doc.sourceRefs, contentHash: doc.contentHash })) {
        this.removeItem(doc.id);
        continue;
      }
      seenIds.add(doc.id);
      const saved = this.upsertDocument(doc, { internalWrite: false });
      synced += 1;
      if (saved.state === "malformed") malformed += 1;
    }

    // External deletion != permanent forget (§6.1): pause delivery and clear search terms, NEVER write revocations.jsonl.
    let pausedDeleted = 0;
    const now = new Date().toISOString();
    for (const existing of this.listItems()) {
      if (seenIds.has(existing.itemId)) continue;
      if (this.vault.isRevoked({ itemId: existing.itemId })) {
        this.removeItem(existing.itemId);
        continue;
      }
      if (existing.state !== "paused_external_delete") {
        this.db.raw.transaction(() => {
          this.db.raw.query(
            "UPDATE cognitive_index SET state = 'paused_external_delete', diagnostic = 'Source Markdown file deleted externally; paused without permanent revocation.', updated_at = ? WHERE item_id = ?"
          ).run(now, existing.itemId);
          this.db.raw.query("DELETE FROM lexical_terms WHERE source_kind = 'cognitive' AND source_id = ?").run(existing.itemId);
          this.db.raw.query("DELETE FROM cognitive_fts WHERE item_id = ?").run(existing.itemId);
        })();
        pausedDeleted += 1;
      }
    }

    return { synced, pausedDeleted, malformed };
  }

  /** Drops and rebuilds all derived cognitive index rows solely from disk Markdown files. */
  public rebuildFromScratch(): { synced: number; malformed: number } {
    this.db.raw.transaction(() => {
      this.db.raw.query("DELETE FROM cognitive_index").run();
      this.db.raw.query("DELETE FROM lexical_terms WHERE source_kind = 'cognitive'").run();
      this.db.raw.query("DELETE FROM cognitive_fts").run();
    })();
    const res = this.syncFromVault();
    return { synced: res.synced, malformed: res.malformed };
  }

  public getItem(itemId: string): CognitiveIndexRecord | null {
    const r = this.db.raw.query<RowObj, [string]>("SELECT * FROM cognitive_index WHERE item_id = ?").get(itemId);
    return r ? this.mapRow(r) : null;
  }

  public listItems(filter?: { kind?: CognitiveKind; state?: CognitiveState; visibilityKind?: CognitiveVisibility["kind"] }): CognitiveIndexRecord[] {
    const clauses: string[] = [], args: string[] = [];
    if (filter?.kind) { clauses.push("kind = ?"); args.push(filter.kind); }
    if (filter?.state) { clauses.push("state = ?"); args.push(filter.state); }
    if (filter?.visibilityKind) { clauses.push("visibility_kind = ?"); args.push(filter.visibilityKind); }
    return this.db.raw.query<RowObj, string[]>(
      `SELECT * FROM cognitive_index ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY updated_at DESC, item_id ASC`
    ).all(...args).map((r) => this.mapRow(r));
  }

  public searchByLexicalTerms(query: string, limit = 12): CognitiveIndexRecord[] {
    const terms = extractLexicalTerms(query);
    if (!terms.length) return [];
    const placeholders = terms.map(() => "?").join(", ");
    const rows = this.db.raw.query<RowObj, [...string[], number]>(
      `SELECT ci.*, COUNT(DISTINCT lt.term) AS match_count
       FROM lexical_terms lt
       JOIN cognitive_index ci ON ci.item_id = lt.source_id
       WHERE lt.source_kind = 'cognitive' AND lt.term IN (${placeholders}) AND ci.state = 'active'
       GROUP BY ci.item_id
       ORDER BY match_count DESC, ci.updated_at DESC
       LIMIT ?`
    ).all(...terms, Math.min(Math.max(1, limit), 50));
    return rows.map((r) => this.mapRow(r));
  }

  private mapRow(r: RowObj): CognitiveIndexRecord {
    let scope: CognitiveScope = {};
    try { scope = JSON.parse(str(r.scope_json, "{}")) as CognitiveScope; } catch { scope = {}; }
    let sourceRefs: string[] = [];
    try { const arr = JSON.parse(str(r.source_refs_json, "[]")); if (Array.isArray(arr)) sourceRefs = arr.map(String); } catch { sourceRefs = []; }
    const visKind = str(r.visibility_kind, "global") as CognitiveVisibility["kind"];
    const visId = str(r.visibility_id, "");
    return {
      itemId: str(r.item_id),
      version: Number(r.version ?? 1),
      kind: str(r.kind, "rule") as CognitiveKind,
      ruleKey: opt(r.rule_key),
      entityKey: opt(r.entity_key),
      scope: normalizeScope(scope),
      visibility: visKind === "global" ? { kind: "global" } : { kind: visKind, id: visId },
      authority: str(r.authority, "user_explicit") as CognitiveAuthority,
      state: str(r.state, "active") as CognitiveState,
      currentStatus: opt(r.current_status),
      classification: opt(r.classification),
      validFrom: opt(r.valid_from),
      validTo: opt(r.valid_to),
      title: str(r.title, ""),
      body: str(r.body, ""),
      filePath: str(r.file_path, ""),
      contentHash: str(r.content_hash, ""),
      sourceRefs,
      supersedes: opt(r.supersedes),
      promotedTo: opt(r.promoted_to),
      diagnostic: opt(r.diagnostic),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }
}
