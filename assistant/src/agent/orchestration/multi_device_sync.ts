import fs from "node:fs";
import path from "node:path";
import { compareHlc, type KernelDatabase } from "../../kernel/db.ts";
import type {
  LocalDeviceIdentity, SyncConflictRecord, SyncCursor, SyncDeltaBundle, SyncMarkdownDocumentPayload, SyncMergeReport,
} from "../../types.ts";
import type { CognitiveIndex } from "../cognition/cognitive_index.ts";
import type { SyncTransportAdapter } from "../extensions/types.ts";

/**
 * Reserved L3 Multi-Device Offline-First Bidirectional Sync Coordinator.
 *
 * Enforces the SYNC_DOMAIN_POLICY boundary:
 * - Exports & merges ONLY syncable logical assets (`memory/**\/*.md`, `revocations.jsonl` G-Set, `sessions`, `messages`).
 * - NEVER syncs raw SQLite WAL binaries, derived indexes (`cognitive_index`/`lexical_terms`), live execution locks
 *   (`approvals_executions`/`work_attempts`), budget reservations, `tool_spills/`, or Keychain secrets.
 * - Uses Hybrid Logical Clocks (HLC), causal `baseHash` fast-forward, non-destructive `.conflict.<device>.<hash>.md`
 *   forks, G-Set tombstones-first merging (R11), and idempotent message append (`id` + `clientMutationId`).
 */
export class MultiDeviceSyncService {
  constructor(
    private readonly db: KernelDatabase,
    private readonly cognitiveIndex: CognitiveIndex,
    private readonly transportAdapter?: SyncTransportAdapter,
  ) {}

  public getLocalIdentity(): LocalDeviceIdentity {
    return this.db.getLocalDeviceIdentity();
  }

  public getTransportName(): string | null {
    return this.transportAdapter?.name ?? null;
  }

  public listPeerCursors(): SyncCursor[] {
    return this.db.listSyncCursors();
  }

  /**
   * Exports a portable, transport-agnostic delta bundle of all syncable assets newer than `sinceClock`.
   * Derived indexes and device-local runtime state are excluded by construction.
   */
  public exportDelta(sinceClock?: string | null): SyncDeltaBundle {
    this.db.flushSyncClock();
    const originDevice = this.db.getLocalDeviceIdentity();
    const highWaterClock = this.db.getLatestSyncClock() ?? this.db.tickSyncClock(Date.now(), true);
    const vault = this.cognitiveIndex.vault;

    const revocations = vault.readRevocations().filter((t) => {
      if (!sinceClock) return true;
      return !t.syncClock || compareHlc(t.syncClock, sinceClock) > 0;
    });

    const documents: SyncMarkdownDocumentPayload[] = [];
    for (const doc of vault.scanAll()) {
      if (doc.state === "malformed") continue;
      if (sinceClock && doc.syncClock && compareHlc(doc.syncClock, sinceClock) <= 0) continue;
      const relPath = path.relative(vault.memoryDir, doc.filePath).split(path.sep).join("/");
      const rawMarkdown = fs.readFileSync(doc.filePath, "utf8");
      documents.push({
        id: doc.id,
        relPath,
        rawMarkdown,
        contentHash: doc.contentHash,
        baseHash: doc.baseHash ?? null,
        originDeviceId: doc.originDeviceId ?? originDevice.deviceId,
        syncClock: doc.syncClock ?? null,
        updatedAt: doc.updatedAt,
      });
    }

    const sessions = this.db.listSessionsForSync();
    const messages = this.db.listMessagesForSync(sinceClock);

    return {
      schemaVersion: 1,
      originDevice,
      sinceClock: sinceClock ?? null,
      highWaterClock,
      exportedAt: new Date().toISOString(),
      revocations,
      documents,
      sessions,
      messages,
    };
  }

  /**
   * Applies a remote device's delta bundle into this local offline node:
   * 1) Advances local HLC past remote `highWaterClock`.
   * 2) Merges `revocations.jsonl` G-Set FIRST & scrubs locally revoked `.md` files (R11 cross-device guarantee).
   * 3) Merges remote 1C `.md` docs using `baseHash` fast-forward or non-destructive conflict fork.
   * 4) Rebuilds local derived `cognitive_index` + `cognitive_fts` + `lexical_terms` from disk.
   * 5) Idempotently imports remote sessions & messages (unifying primary chat & deduplicating retries) and indexes them.
   */
  public applyRemoteDelta(bundle: SyncDeltaBundle): SyncMergeReport {
    const localIdentity = this.db.getLocalDeviceIdentity();
    const sourceDeviceId = bundle.originDevice.deviceId;
    if (sourceDeviceId === localIdentity.deviceId) {
      const clock = this.db.getLatestSyncClock() ?? this.db.tickSyncClock(Date.now(), true);
      return {
        sourceDeviceId,
        mergedHighWaterClock: clock,
        tombstonesMerged: 0,
        revokedDocsScrubbed: 0,
        docsImported: 0,
        docsFastForwarded: 0,
        docsLocalAhead: 0,
        docsUnchanged: 0,
        docsSkippedRevoked: 0,
        docConflicts: [],
        sessionsImported: 0,
        messagesImported: 0,
        messagesSkippedDuplicate: 0,
        rebuiltIndexCount: 0,
      };
    }

    const mergedHighWaterClock = this.db.observeRemoteSyncClock(bundle.highWaterClock);
    const vault = this.cognitiveIndex.vault;

    // 1. Tombstones G-Set union ALWAYS runs before remote document imports (R11).
    const tombRes = vault.mergeRemoteTombstones(bundle.revocations);

    // 2. Causal Markdown merge (never silently overwrites concurrent offline edits).
    let docsImported = 0;
    let docsFastForwarded = 0;
    let docsLocalAhead = 0;
    let docsUnchanged = 0;
    let docsSkippedRevoked = 0;
    const docConflicts: SyncConflictRecord[] = [];

    for (const remoteDoc of bundle.documents) {
      const outcome = vault.mergeRemoteDocument(remoteDoc);
      if (outcome.status === "imported") docsImported += 1;
      else if (outcome.status === "fast_forward") docsFastForwarded += 1;
      else if (outcome.status === "local_ahead") docsLocalAhead += 1;
      else if (outcome.status === "unchanged") docsUnchanged += 1;
      else if (outcome.status === "skipped_revoked") docsSkippedRevoked += 1;
      else if (outcome.status === "conflict_fork") {
        docConflicts.push({
          itemId: remoteDoc.id,
          relPath: remoteDoc.relPath,
          conflictPath: outcome.conflictPath,
          localHash: outcome.localHash,
          remoteHash: outcome.remoteHash,
          remoteDeviceId: outcome.remoteDeviceId,
          reason: outcome.reason,
        });
      }
    }

    // 3. One-way rebuild of local derived cognitive index from merged Markdown files.
    const indexSync = this.cognitiveIndex.syncFromVault();

    // 4. Idempotent session & message merge (unify remote primary session onto local primary session).
    const localPrimary = this.db.getOrCreatePrimaryBotSession();
    const sessionIdMap = new Map<string, string>();
    let sessionsImported = 0;

    // First map primary sessions so side-chat parentSessionId resolves to localPrimary.id!
    for (const remoteSess of bundle.sessions) {
      if (remoteSess.dataClass === "restricted") continue;
      if (remoteSess.isPrimary) {
        sessionIdMap.set(remoteSess.id, localPrimary.id);
      }
    }
    for (const remoteSess of bundle.sessions) {
      if (remoteSess.dataClass === "restricted" || remoteSess.isPrimary) continue;
      const rawParent = remoteSess.sideChat?.parentSessionId ?? remoteSess.parentSessionId ?? null;
      const mappedParent = rawParent ? (sessionIdMap.get(rawParent) ?? rawParent) : null;
      const res = this.db.importRemoteSessionIfMissing(remoteSess, mappedParent);
      sessionIdMap.set(remoteSess.id, res.session.id);
      if (res.imported) sessionsImported += 1;
    }

    let messagesImported = 0;
    let messagesSkippedDuplicate = 0;
    for (const remoteMsg of bundle.messages) {
      // R09 / V05: Defensively refuse restricted remote messages even if sent by an older peer!
      if (remoteMsg.dataClass === "restricted") continue;
      const targetSessionId = sessionIdMap.get(remoteMsg.sessionId) ?? remoteMsg.sessionId;
      if (!this.db.getSession(targetSessionId)) continue;
      const res = this.db.importRemoteMessageIdempotent(remoteMsg, targetSessionId);
      if (res.imported) {
        messagesImported += 1;
        // R09: Only index committed/interrupted, non-superseded, non-restricted messages!
        if (
          (res.message.status === "committed" || res.message.status === "interrupted")
          && res.message.metadata.superseded !== true
          && res.message.dataClass !== "restricted"
        ) {
          this.cognitiveIndex.indexMessage(res.message);
        }
      } else {
        messagesSkippedDuplicate += 1;
      }
    }

    // 5. Persist peer cursor in state.json (zero extra SQLite tables).
    this.db.setSyncCursor({
      peerDeviceId: sourceDeviceId,
      lastSyncedClock: bundle.highWaterClock,
      updatedAt: new Date().toISOString(),
    });

    this.db.appendAuditEvent({
      eventType: "sync.delta_applied",
      actor: "system",
      dataClass: "public",
      payload: {
        sourceDeviceId,
        tombstonesMerged: tombRes.merged,
        revokedDocsScrubbed: tombRes.scrubbedFiles,
        docsImported,
        docsFastForwarded,
        docsLocalAhead,
        docConflictCount: docConflicts.length,
        sessionsImported,
        messagesImported,
        messagesSkippedDuplicate,
      },
    });

    return {
      sourceDeviceId,
      mergedHighWaterClock,
      tombstonesMerged: tombRes.merged,
      revokedDocsScrubbed: tombRes.scrubbedFiles,
      docsImported,
      docsFastForwarded,
      docsLocalAhead,
      docsUnchanged,
      docsSkippedRevoked,
      docConflicts,
      sessionsImported,
      messagesImported,
      messagesSkippedDuplicate,
      rebuiltIndexCount: indexSync.synced,
    };
  }

  /** Reserved adapter-driven round-trip sync hook for Phase 2/3 iCloud/Git/Tailscale P2P transports. */
  public async syncWithPeer(peerDeviceId: string, adapter = this.transportAdapter): Promise<{
    pushed: boolean;
    mergeReport: SyncMergeReport | null;
  }> {
    if (!adapter) throw new Error("No SyncTransportAdapter configured on this Mori node.");
    const cursor = this.db.getSyncCursor(peerDeviceId) ?? {
      peerDeviceId,
      lastSyncedClock: null,
      updatedAt: new Date(0).toISOString(),
    };
    const localDelta = this.exportDelta(cursor.lastSyncedClock);
    const pushRes = await adapter.pushDelta(localDelta);
    const remoteDelta = await adapter.pullDelta(cursor);
    const mergeReport = remoteDelta ? this.applyRemoteDelta(remoteDelta) : null;
    if (mergeReport && adapter.onMergeCompleted) await adapter.onMergeCompleted(mergeReport);
    return { pushed: pushRes.accepted, mergeReport };
  }
}
