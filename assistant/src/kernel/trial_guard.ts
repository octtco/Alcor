import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { KernelDatabase } from "./db.ts";

export interface TrialBackup { experimentId: string; files: Record<string, { content: string; hash: string; candidateHash: string }> }
const hash = (value: string) => createHash("sha256").update(value.replace(/\r\n/g, "\n")).digest("hex");
function isCandidateRuntimeFault(error: unknown): boolean {
  return error instanceof Error && !(error instanceof SyntaxError) &&
    !/BudgetExceededError|EgressBlockedError|AbortError/.test(error.name) &&
    !/HTTP \d{3}|fetch|network|timeout|ECONN|ENOTFOUND|rate limit|provider|stream ended|JSON/i.test(error.message);
}
export class TrialGuard {
  private failures = 0;
  private activatedInThisProcess = false;
  public rolledBackNeedsRestart = false;
  constructor(private readonly db: KernelDatabase, private readonly sourceRoot = path.resolve(import.meta.dir, "../..")) {}
  getActiveTrial(): string | null { return this.db.getState("active_code_trial") || null; }
  getTrialStartedAt(): string | null { return this.db.getState("trial_started_at") || null; }
  getTrialExpiresAt(): string | null { return this.db.getState("trial_expires_at") || null; }
  isExpired(now = new Date()): boolean {
    const expires = this.getTrialExpiresAt();
    return Boolean(this.getActiveTrial() && expires && Date.parse(expires) <= now.getTime());
  }
  markBootedWithActiveTrial(): void {
    if (this.getActiveTrial() && !this.activatedInThisProcess && !this.getTrialStartedAt())
      this.db.setState("trial_started_at", new Date().toISOString());
  }
  activate(id: string, maxTrialDays = 7): void {
    if (!/^exp_[a-f0-9-]+$/.test(id) || this.getActiveTrial()) throw new Error("An active code trial already holds the single slot.");
    this.db.raw.transaction(() => {
      this.db.setState("active_code_trial", id);
      this.db.setState("trial_started_at", "");
      this.db.setState("trial_expires_at", new Date(Date.now() + maxTrialDays * 86400_000).toISOString());
    })();
    this.failures = 0; this.activatedInThisProcess = true; this.rolledBackNeedsRestart = false;
  }
  clear(id: string): void {
    if (this.getActiveTrial() !== id) throw new Error("Trial is not active.");
    this.db.raw.transaction(() => {
      this.db.setState("active_code_trial", ""); this.db.setState("trial_started_at", ""); this.db.setState("trial_expires_at", "");
    })();
    this.failures = 0; this.activatedInThisProcess = false;
  }
  rollback(finalDecision: "rolled_back" | "inconclusive_reverted" = "rolled_back"): { rolledBack: boolean; experimentId: string | null } {
    const id = this.getActiveTrial();
    if (!id) return { rolledBack: false, experimentId: null };
    const manifest = JSON.parse(fs.readFileSync(path.join(this.db.dataDir, "lab_archive", `${id}.backup.json`), "utf8")) as TrialBackup;
    if (manifest.experimentId !== id || !Object.keys(manifest.files).length) throw new Error("Trial backup invalid.");
    const files = Object.entries(manifest.files).map(([name, item]) => {
      if (!name.startsWith("src/agent/") || path.posix.normalize(name) !== name || !name.endsWith(".ts") ||
        !/^[a-zA-Z0-9_./-]+$/.test(name) || hash(item.content) !== item.hash) throw new Error("Trial backup integrity mismatch.");
      const target = path.resolve(this.sourceRoot, name), root = path.join(this.sourceRoot, "src", "agent");
      if (!target.startsWith(`${root}${path.sep}`) || !fs.lstatSync(target).isFile() ||
        !fs.realpathSync(target).startsWith(`${fs.realpathSync(root)}${path.sep}`) ||
        fs.lstatSync(target).isSymbolicLink() || fs.lstatSync(target).nlink !== 1 ||
        ![item.candidateHash, item.hash].includes(hash(fs.readFileSync(target, "utf8"))))
        throw new Error("Trial candidate changed; cannot safely roll back.");
      return { target, content: item.content };
    });
    for (const { target, content } of files) {
      const tmp = `${target}.${crypto.randomUUID()}.tmp`;
      try { fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 }); fs.renameSync(tmp, target); }
      finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    }
    this.db.raw.transaction(() => {
      this.db.raw.query("UPDATE evolution_ledger SET decision=?,verdict=CASE WHEN ?='inconclusive_reverted' THEN 'inconclusive' ELSE verdict END,resolved_at=? WHERE id=?")
        .run(finalDecision, finalDecision, new Date().toISOString(), id);
      this.db.setState("active_code_trial", ""); this.db.setState("trial_started_at", ""); this.db.setState("trial_expires_at", "");
      this.db.appendAuditEvent({ eventType: "trial.rolled_back", actor: "kernel", payload: { id } });
    })();
    this.rolledBackNeedsRestart = !this.activatedInThisProcess;
    this.activatedInThisProcess = false; this.failures = 0;
    return { rolledBack: true, experimentId: id };
  }
  recordRuntimeException(error: unknown): void {
    if (!this.getActiveTrial() || this.requiresRestart() || !isCandidateRuntimeFault(error)) return;
    if (++this.failures < 2) return;
    const id = this.getActiveTrial();
    this.rollback();
    this.db.appendAuditEvent({ eventType: "trial.auto_rolled_back_on_crash", actor: "kernel",
      payload: { id, error: error instanceof Error ? error.message : String(error) } });
  }
  recordRuntimeSuccess(): void { this.failures = 0; }
  requiresRestart(): boolean { return Boolean(this.getActiveTrial() && this.activatedInThisProcess); }
  async handleRequest(req: Request, url: URL): Promise<Response | null> {
    if (url.pathname === "/api/kernel/trial-status" && req.method === "GET")
      return Response.json({ activeTrial: this.getActiveTrial(), canRollback: Boolean(this.getActiveTrial()),
        requiresRestart: this.requiresRestart(), rolledBackNeedsRestart: this.rolledBackNeedsRestart,
        trialStartedAt: this.getTrialStartedAt(), expiresAt: this.getTrialExpiresAt() });
    if (url.pathname === "/api/kernel/rollback-trial" && req.method === "POST") {
      try { return Response.json(this.rollback()); }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
    }
    return null;
  }
}
