import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { KernelDatabase } from "./db.ts";

export interface TrialBackup { experimentId: string; files: Record<string, { content: string; hash: string; candidateHash: string }> }
const hash = (value: string) => createHash("sha256").update(value.replace(/\r\n/g, "\n")).digest("hex");
export class TrialGuard {
  private failures = 0;
  private activatedInThisProcess = false;
  constructor(private readonly db: KernelDatabase, private readonly sourceRoot = path.resolve(import.meta.dir, "../..")) {}
  getActiveTrial(): string | null { return this.db.getState("active_code_trial") || null; }
  activate(id: string): void {
    if (!/^exp_[a-f0-9-]+$/.test(id) || this.getActiveTrial()) throw new Error("An active code trial already holds the single slot.");
    this.db.setState("active_code_trial", id); this.failures = 0; this.activatedInThisProcess = true;
  }
  clear(id: string): void {
    if (this.getActiveTrial() !== id) throw new Error("Trial is not active.");
    this.db.setState("active_code_trial", ""); this.failures = 0; this.activatedInThisProcess = false;
  }
  rollback(): { rolledBack: boolean; experimentId: string | null } {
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
      this.db.raw.query("UPDATE evolution_ledger SET decision='rolled_back',resolved_at=? WHERE id=?").run(new Date().toISOString(), id);
      this.clear(id);
      this.db.appendAuditEvent({ eventType: "trial.rolled_back", actor: "kernel", payload: { id } });
    })();
    return { rolledBack: true, experimentId: id };
  }
  recordRuntimeException(error: unknown): void {
    if (!this.getActiveTrial()) return;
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
        requiresRestart: this.requiresRestart() });
    if (url.pathname === "/api/kernel/rollback-trial" && req.method === "POST") {
      try { return Response.json(this.rollback()); }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
    }
    return null;
  }
}
