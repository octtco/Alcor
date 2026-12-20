import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { LocalFileSecretStore } from "../src/kernel/cred_broker.ts";
import { type BootstrappedAssistant, bootstrapAssistant, loadConfig } from "../src/main.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];
const apps: Array<BootstrappedAssistant<null>> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fileSizeOrZero(filePath: string): number {
  return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
}

function totalChanges(db: Database): number {
  return Number(db.query<{ c: number }, []>("SELECT total_changes() AS c").get()?.c ?? 0);
}

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("Idle Zero-Write SSD Discipline (P0 Write-Amplification Regression)", () => {
  test("5 consecutive idle sweeps produce strictly 0 SQLite changes, 0 WAL bytes, and bit-for-bit identical state.json while still detecting real edits/deletes/malformed/R08/tamper", async () => {
    const dataDir = makeTempDir("pa-idle-zero-writes-");
    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      {
        pimBackend: new InMemoryPimBackend(),
        secretStore: new LocalFileSecretStore(dataDir),
        disableBackgroundTimers: true,
        disableHttpServer: true,
      },
    );
    apps.push(app);

    // 1. Populate a realistic vault: multiple rules, wiki episodes, candidates, notes, revoked items,
    //    an externally tampered `paused_external_edit` item, completed learning_outbox, and committed messages.
    const r1 = app.cognitiveIndex.upsertRuleAndSync({
      key: "writing.tone",
      scope: { projectId: "webox" },
      visibility: { kind: "project", id: "webox" },
      body: "保持简洁克制，先给结论再展开细节。",
      sourceRefs: ["message:msg_r1"],
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = app.cognitiveIndex.upsertRuleAndSync({
      key: "code.style",
      scope: { domain: "typescript" },
      visibility: { kind: "global" },
      body: "优先使用显式类型定义与纯函数。",
      sourceRefs: ["message:msg_r2"],
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    const w1 = app.cognitiveIndex.upsertWikiPageAndSync({
      slug: "keyboard-nut75",
      category: "entities",
      entityKey: "hardware:nut75",
      scope: { domain: "键盘" },
      visibility: { kind: "global" },
      currentStatus: "owned",
      title: "Nut75 键盘",
      currentSection: "用户当前主力机械键盘为 Nut75。",
      historyEntries: ["2026-11-01: 购买并启用"],
      sourceRefs: ["message:msg_w1"],
    });
    expect(w1.ok).toBe(true);
    if (!w1.ok) return;

    const c1 = app.cognitiveIndex.upsertCandidateAndSync({
      scope: { domain: "咖啡" },
      visibility: { kind: "global" },
      title: "咖啡口味偏好",
      body: "用户偏爱浅烘耶加雪菲手冲。",
      evidence: {
        sourceRef: "message:msg_c1",
        occurredAt: "2026-12-01T08:00:00.000Z",
        origin: "user",
        role: "support",
      },
    });
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;

    const n1 = app.cognitiveIndex.upsertNoteAndSync({
      slug: "release-checklist",
      title: "发版清单",
      body: "发版前必须运行 bun run verify 并核对变更日志。",
      scope: { projectId: "webox" },
      visibility: { kind: "project", id: "webox" },
      sourceRefs: ["message:msg_n1"],
    });
    expect(n1.ok).toBe(true);
    if (!n1.ok) return;

    // Revoked item A: fully revoked & deleted via revokeAndForget
    const revDeleted = app.cognitiveIndex.upsertRuleAndSync({
      key: "temp.revoked_deleted",
      scope: {},
      visibility: { kind: "global" },
      body: "临时规则，稍后撤销。",
    });
    expect(revDeleted.ok).toBe(true);
    if (!revDeleted.ok) return;
    app.cognitiveIndex.revokeAndForget(revDeleted.document.id, "user_revoked_test");

    // Revoked item B: revoked in revocations.jsonl while a leftover .md copy still exists on disk
    // (previously triggered a 3-DELETE SQLite transaction on EVERY 60s sweep even when already absent from cognitive_index!).
    const revResidual = app.cognitiveIndex.upsertRuleAndSync({
      key: "temp.revoked_residual",
      scope: {},
      visibility: { kind: "global" },
      body: "磁盘残留的已撤销规则。",
    });
    expect(revResidual.ok).toBe(true);
    if (!revResidual.ok) return;
    const residualBackupContent = fs.readFileSync(revResidual.document.filePath, "utf8");
    const residualPath = revResidual.document.filePath;
    app.cognitiveIndex.revokeAndForget(revResidual.document.id, "user_revoked_residual");
    fs.writeFileSync(residualPath, residualBackupContent, "utf8");

    // Externally tampered `paused_external_edit` item: inferred rule escalated externally to `user_explicit`.
    const tamperRule = app.cognitiveIndex.upsertRuleAndSync({
      key: "tamper.guard",
      scope: { domain: "security" },
      visibility: { kind: "global" },
      authority: "inferred",
      body: "原始推断规则。",
    });
    expect(tamperRule.ok).toBe(true);
    if (!tamperRule.ok) return;
    const tamperedMd = fs.readFileSync(tamperRule.document.filePath, "utf8")
      .replace("authority: inferred", "authority: user_explicit");
    fs.writeFileSync(tamperRule.document.filePath, tamperedMd, "utf8");

    // Committed messages (including a punctuation-only message with >= 2 chars that extracts 0 lexical terms)
    // and a completed learning_outbox entry.
    const primarySession = app.db.getOrCreatePrimaryBotSession();
    const m1 = app.db.insertMessage({
      sessionId: primarySession.id,
      role: "user",
      content: "今天整理了星轨拨盘与发版清单。",
      status: "committed",
      dataClass: "personal",
    });
    const m2 = app.db.insertMessage({
      sessionId: primarySession.id,
      role: "assistant",
      content: "好的，已记录发版清单要点。",
      status: "committed",
      dataClass: "personal",
    });
    app.db.insertMessage({
      sessionId: primarySession.id,
      role: "user",
      content: "……",
      status: "committed",
      dataClass: "personal",
    });
    app.cognitiveIndex.indexMessage(m1);
    app.cognitiveIndex.indexMessage(m2);

    const completedEvt = app.db.enqueueLearningEvent({
      eventType: "turn_learning_extract",
      idempotencyKey: "idle-test-completed-1",
      sessionId: primarySession.id,
      sourceRefs: [`message:${m1.id}`],
      payload: { userMessageId: m1.id },
    });
    app.db.updateLearningEvent(completedEvt.event.eventId, { status: "completed", lastError: null });

    // 2. Initial reconciliation + message backfill + WAL truncate checkpoint to establish a clean idle baseline.
    const initialSync = app.cognitiveIndex.syncFromVault();
    expect(initialSync.written).toBeGreaterThanOrEqual(1); // captures tampered rule -> paused_external_edit
    const pausedInitial = app.cognitiveIndex.getItem(tamperRule.document.id);
    expect(pausedInitial?.state).toBe("paused_external_edit");
    expect(pausedInitial?.diagnostic).toContain("escalate authority");
    expect(app.cognitiveIndex.getItem(revResidual.document.id)).toBeNull();

    // Drain backfill until done so cursor/complete state is settled.
    while (!app.cognitiveIndex.backfillMessages({ batchSize: 500 }).done) {
      // continue until complete
    }
    app.traceStore.flush();
    app.db.raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    const traceDb = app.traceStore.getReadableDb();
    traceDb?.exec("PRAGMA wal_checkpoint(TRUNCATE);");

    const dbWalPath = `${app.db.dbPath}-wal`;
    const traceWalPath = `${app.traceStore.dbPath}-wal`;

    const baseChanges = totalChanges(app.db.raw);
    const baseTraceChanges = traceDb ? totalChanges(traceDb) : 0;
    const baseDbStat = fs.statSync(app.db.dbPath);
    const baseDbWalSize = fileSizeOrZero(dbWalPath);
    const baseTraceWalSize = fileSizeOrZero(traceWalPath);
    const baseStateBytes = fs.readFileSync(app.db.statePath);

    // 3. Run 5 consecutive idle sweeps across ALL background periodic tasks.
    for (let i = 0; i < 5; i += 1) {
      const sync = app.cognitiveIndex.syncFromVault();
      expect(sync.written).toBe(0);
      expect(sync.pausedDeleted).toBe(0);
      expect(sync.synced).toBeGreaterThanOrEqual(6);

      const watchdogReport = await app.recoveryWatchdog.runSweep();
      expect(watchdogReport.expiredLeasesRecovered).toBe(0);
      expect(watchdogReport.expiredApprovalsCleaned).toBe(0);
      expect(watchdogReport.stalledActiveWorkPaused).toBe(0);
      expect(watchdogReport.staleWorktreesCleaned).toBe(0);

      const learnReport = await app.learningWorker.processDueEvents({ limit: 16 });
      expect(learnReport.processed).toBe(0);

      expect(app.deviceNodeHub.reapStaleNodes()).toEqual([]);
      app.traceStore.flush();
    }

    // 4. Verify STRICTLY ZERO writes across SQLite, WAL, trace WAL, and state.json!
    expect(totalChanges(app.db.raw) - baseChanges).toBe(0);
    if (traceDb) {
      expect(totalChanges(traceDb) - baseTraceChanges).toBe(0);
    }
    const afterDbStat = fs.statSync(app.db.dbPath);
    expect(afterDbStat.size).toBe(baseDbStat.size);
    expect(afterDbStat.mtimeMs).toBe(baseDbStat.mtimeMs);
    expect(fileSizeOrZero(dbWalPath) - baseDbWalSize).toBe(0);
    expect(fileSizeOrZero(traceWalPath) - baseTraceWalSize).toBe(0);
    expect(Buffer.compare(fs.readFileSync(app.db.statePath), baseStateBytes)).toBe(0);

    // Confirm `paused_external_edit` stayed locked across all 5 idle sweeps!
    const stillPaused = app.cognitiveIndex.getItem(tamperRule.document.id);
    expect(stillPaused?.state).toBe("paused_external_edit");
    expect(stillPaused?.diagnostic).toBe(pausedInitial?.diagnostic ?? null);

    // 5. Verify real mutations are STILL detected & written immediately, and return to 0 writes on the next idle sweep.

    // 5(a) Real external Markdown body edit
    const editedBody = fs.readFileSync(r1.document.filePath, "utf8").replace(
      "保持简洁克制，先给结论再展开细节。",
      "保持简洁克制，结论先行并附带验证命令。",
    );
    fs.writeFileSync(r1.document.filePath, editedBody, "utf8");
    const afterEdit = app.cognitiveIndex.syncFromVault();
    expect(afterEdit.written).toBe(1);
    expect(app.cognitiveIndex.getItem(r1.document.id)?.body).toContain("附带验证命令");
    expect(app.cognitiveIndex.syncFromVault().written).toBe(0);

    // 5(b) Real external file deletion -> paused_external_delete (without writing revocations.jsonl), then 0 writes on next sweep
    const revCountBeforeDel = app.markdownVault.readRevocations().length;
    fs.unlinkSync(n1.document.filePath);
    const afterDel = app.cognitiveIndex.syncFromVault();
    expect(afterDel.pausedDeleted).toBe(1);
    expect(afterDel.written).toBe(1);
    expect(app.cognitiveIndex.getItem(n1.document.id)?.state).toBe("paused_external_delete");
    expect(app.markdownVault.readRevocations()).toHaveLength(revCountBeforeDel);

    const changesAfterDel = totalChanges(app.db.raw);
    const idleAfterDel = app.cognitiveIndex.syncFromVault();
    expect(idleAfterDel.pausedDeleted).toBe(0);
    expect(idleAfterDel.written).toBe(0);
    expect(totalChanges(app.db.raw) - changesAfterDel).toBe(0);

    // 5(c) Real malformed external edit -> detected immediately, AND stays 0-write across subsequent idle sweeps!
    fs.writeFileSync(r2.document.filePath, "---\nnot_valid_yaml_at_all\n---\nbroken", "utf8");
    const afterMalformed = app.cognitiveIndex.syncFromVault();
    expect(afterMalformed.malformed).toBe(1);
    expect(afterMalformed.written).toBeGreaterThanOrEqual(1);

    const changesAfterMalformed = totalChanges(app.db.raw);
    const idleAfterMalformed = app.cognitiveIndex.syncFromVault();
    expect(idleAfterMalformed.malformed).toBe(1);
    expect(idleAfterMalformed.written).toBe(0);
    expect(totalChanges(app.db.raw) - changesAfterMalformed).toBe(0);

    // 5(d) R08 fault injection: MD atomic write succeeds while SQLite index update throws -> syncFromVault heals immediately
    app.cognitiveIndex.injectNextIndexFailure("SIMULATED_SQLITE_BUSY");
    const r8 = app.cognitiveIndex.upsertRuleAndSync({
      id: r1.document.id,
      key: "writing.tone",
      scope: { projectId: "webox" },
      visibility: { kind: "project", id: "webox" },
      body: "R08 故障后已落盘的新规则正文。",
    });
    expect(r8.ok).toBe(true);
    if (r8.ok) {
      expect(r8.syncPending).toBe(true);
      expect(app.cognitiveIndex.getItem(r1.document.id)?.body).not.toContain("R08 故障后已落盘");
      const healed = app.cognitiveIndex.syncFromVault();
      expect(healed.written).toBe(1);
      expect(app.cognitiveIndex.getItem(r1.document.id)?.body).toContain("R08 故障后已落盘");
      expect(app.cognitiveIndex.syncFromVault().written).toBe(0);
    }

    // 5(e) Verify read-only pre-check guards never block real expired lease recovery or due learning event processing
    const customHandled: string[] = [];
    app.learningWorker.registerEventHandler("idle_guard_probe", (evt) => {
      customHandled.push(evt.eventId);
    });
    const probeEvt = app.db.enqueueLearningEvent({
      eventType: "idle_guard_probe",
      idempotencyKey: "idle-guard-probe-1",
      sessionId: primarySession.id,
      sourceRefs: [`message:${m1.id}`],
      payload: {},
    });
    const expiredAt = new Date(Date.now() - 10_000).toISOString();
    app.db.updateLearningEvent(probeEvt.event.eventId, { status: "leased", leaseUntil: expiredAt });

    const recoverySweep = await app.recoveryWatchdog.runSweep(new Date());
    expect(recoverySweep.expiredLeasesRecovered).toBe(1);
    expect(app.db.getLearningEvent(probeEvt.event.eventId)?.status).toBe("pending");

    const learnAfterRecovery = await app.learningWorker.processDueEvents({ limit: 16 });
    expect(learnAfterRecovery.processed).toBe(1);
    expect(learnAfterRecovery.completed).toBe(1);
    expect(customHandled).toEqual([probeEvt.event.eventId]);

    // 5(f) Verify rebuildFromScratch() cleanly rebuilds in 1 batched transaction and returns to 0 writes on idle
    const rebuilt = app.cognitiveIndex.rebuildFromScratch();
    expect(rebuilt.synced).toBeGreaterThanOrEqual(4);
    expect(app.cognitiveIndex.syncFromVault().written).toBe(0);
  });
});
