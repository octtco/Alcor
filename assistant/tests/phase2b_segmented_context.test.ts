import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONTEXT_SEGMENTS_STATE_PREFIX,
  CONTEXT_WORKING_STATE_PREFIX,
  formatWorkingStateBlock,
  SegmentedContextError,
  SegmentedContextStore,
} from "../src/agent/core/segmented_context.ts";
import { createSegmentedContextTools } from "../src/agent/tools/context_tools.ts";
import { CredentialBroker, LocalFileSecretStore } from "../src/kernel/cred_broker.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { KernelToolGateway, PermissionPolicyStore, SideEffectLedger } from "../src/kernel/tool_gateway.ts";
import type { MessageRecord, StoredDataClass } from "../src/types.ts";

const assistantDir = path.resolve(import.meta.dir, "..");
const migrationsDir = path.join(assistantDir, "migrations");

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
});

function createHarness(options?: { revokedMessageIds?: Set<string>; fixedNow?: Date }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcor-p2b-segctx-"));
  tempDirs.push(dataDir);

  const secretStore = new LocalFileSecretStore(dataDir);
  const credBroker = new CredentialBroker({ ASSISTANT_DISABLE_KEYCHAIN: "1" }, { store: secretStore, dataDir });
  expect(credBroker.getStoreKind()).toBe("local_file");

  const db = new KernelDatabase({ dataDir, migrationsDir });
  const revoked = options?.revokedMessageIds ?? new Set<string>();
  const store = new SegmentedContextStore({
    db,
    isMessageRevoked: (id) => revoked.has(id),
    now: options?.fixedNow ? () => options.fixedNow! : undefined,
  });

  const policy = new PermissionPolicyStore(db);
  const ledger = new SideEffectLedger(db);
  const toolGateway = new KernelToolGateway(db, policy, ledger);
  for (const tool of createSegmentedContextTools(store)) {
    toolGateway.registerTool(tool);
  }

  return { dataDir, db, store, revoked, toolGateway, credBroker };
}

function seedTurns(
  db: KernelDatabase,
  sessionId: string,
  turns: Array<{
    role: "user" | "assistant" | "system";
    content: string;
    dataClass?: StoredDataClass;
    status?: MessageRecord["status"];
    metadata?: Record<string, unknown>;
  }>,
): MessageRecord[] {
  const inserted: MessageRecord[] = [];
  for (const t of turns) {
    inserted.push(
      db.insertMessage({
        sessionId,
        role: t.role,
        content: t.content,
        dataClass: t.dataClass ?? "personal",
        status: t.status ?? "committed",
        metadata: t.metadata ?? {},
      }),
    );
  }
  return inserted;
}

describe("Phase 2B — SegmentedContextStore & Context Tools", () => {
  test("persists strictly in state.json with exact 12 runtime SoT SQLite tables and never mutates raw messages", () => {
    const { db, store } = createHarness({ fixedNow: new Date("2026-12-20T12:00:00.000Z") });
    try {
      const session = db.createSession({ kind: "bot", title: "Segmented Test", isPrimary: true });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Let's plan the database migration carefully with detailed checklist items and edge cases." },
        { role: "assistant", content: "Sure! Here is the full migration plan covering tables, indices, WAL safety, and rollback steps." },
        { role: "user", content: "Also confirm we keep exactly 12 runtime SoT tables and zero third-party deps." },
        { role: "assistant", content: "Confirmed: exact 12 SoT tables plus 2 derived index tables, zero third-party runtime imports." },
        { role: "user", content: "Great, now let's implement the segmented context module." },
      ]);
      const rawSnapshotBefore = JSON.stringify(db.listMessages(session.id, { includeSuperseded: true }));

      const res = store.compressRanges(session.id, [
        {
          startRef: "M00001", // case-insensitive short ref
          endRef: msgs[3]!.id, // raw msg_... ID mixed with short ref
          topic: "Migration & architecture constraints",
          state: ["Migration plan reviewed", "12 SoT tables constraint confirmed"],
          decisions: ["Persist segments in state.json"],
          constraints: ["Zero third-party runtime imports"],
          refs: ["assistant/src/kernel/db.ts"],
        },
      ]);

      expect(res.blocks).toHaveLength(1);
      expect(res.supersededBlockIds).toEqual([]);
      expect(res.estimatedTokensSaved).toBeGreaterThanOrEqual(0);

      const block = res.blocks[0]!;
      expect(block.blockId).toBe("b00001");
      expect(block.sessionId).toBe(session.id);
      expect(block.startRef).toBe("m00001");
      expect(block.endRef).toBe("m00004");
      expect(block.startMessageId).toBe(msgs[0]!.id);
      expect(block.endMessageId).toBe(msgs[3]!.id);
      expect(block.coveredMessageIds).toEqual(msgs.slice(0, 4).map((m) => m.id));
      expect(block.archivedUserRefs).toEqual(["m00001", "m00003"]);
      expect(block.dataClass).toBe("personal");
      expect(block.active).toBe(true);

      // Fixed structured summary format & strictly NO Next Steps
      expect(block.renderedSummary).toContain('<compressed_segment id="b00001" range="m00001..m00004" topic="Migration &amp; architecture constraints">');
      expect(block.renderedSummary).toContain("## State");
      expect(block.renderedSummary).toContain("## Decisions");
      expect(block.renderedSummary).toContain("## Constraints");
      expect(block.renderedSummary).toContain("## Refs");
      expect(block.renderedSummary).toContain("Archived user refs: m00001, m00003 | Messages: 4");
      expect(block.renderedSummary).toContain("</compressed_segment>");
      expect(block.renderedSummary.toLowerCase()).not.toContain("next steps");

      // Raw messages table completely untouched
      const rawSnapshotAfter = JSON.stringify(db.listMessages(session.id, { includeSuperseded: true }));
      expect(rawSnapshotAfter).toBe(rawSnapshotBefore);

      // State persisted under context_segments_v1:<sessionId>
      const stateVal = db.getState(`${CONTEXT_SEGMENTS_STATE_PREFIX}${session.id}`);
      expect(stateVal).not.toBeNull();
      expect(stateVal).toContain("b00001");

      // SQLite table set unchanged
      expect(db.getTableNames()).toEqual([
        "approvals_executions",
        "budget_ledger",
        "cognitive_index",
        "delivery_feedback",
        "learning_outbox",
        "lexical_terms",
        "messages",
        "object_links",
        "object_registry",
        "rail_user_prefs",
        "sessions",
        "side_chats",
        "turn_traces",
        "work_attempts",
      ]);
    } finally {
      db.close();
    }
  });

  test("enforces all-or-nothing validation: input bounds, inline secrets, protected tail, overlapping ranges", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "Validation Test" });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Turn 1 user" },
        { role: "assistant", content: "Turn 1 assistant" },
        { role: "user", content: "Turn 2 user" },
        { role: "assistant", content: "Turn 2 assistant" },
        { role: "user", content: "Turn 3 latest user message" },
        { role: "assistant", content: "Turn 3 in-flight reply", status: "streaming" },
      ]);

      // Empty ranges or >8 ranges
      expect(() => store.compressRanges(session.id, [])).toThrow(SegmentedContextError);
      const nineRanges = Array.from({ length: 9 }, () => ({
        startRef: "m00001",
        endRef: "m00001",
        topic: "t",
        state: ["s"],
      }));
      expect(() => store.compressRanges(session.id, nineRanges)).toThrow(SegmentedContextError);

      // Empty topic / >160 topic / empty state
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: "   ", state: ["ok"] }]),
      ).toThrow(/topic/);
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: "a".repeat(161), state: ["ok"] }]),
      ).toThrow(/topic/);
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: "Valid", state: ["   "] }]),
      ).toThrow(/state/);

      // Reversed range
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00003", endRef: "m00001", topic: "Reversed", state: ["bad"] }]),
      ).toThrow(/<=/);

      // Inline secrets rejected across topic/state/decisions/constraints/refs
      const secretKey = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: `Key ${secretKey}`, state: ["ok"] }]),
      ).toThrow(/secret/i);
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: "Ok", state: ["ok"], refs: ["-----BEGIN PRIVATE KEY-----"] }]),
      ).toThrow(/secret/i);

      // Protected tail: latest committed user message (m00005) and message after it (m00006)
      let tailErr: unknown;
      try {
        store.compressRanges(session.id, [{ startRef: "m00003", endRef: "m00005", topic: "Too far", state: ["nope"] }]);
      } catch (err) {
        tailErr = err;
      }
      expect(tailErr).toBeInstanceOf(SegmentedContextError);
      expect((tailErr as SegmentedContextError).code).toBe("PROTECTED_TAIL");

      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00005", endRef: "m00006", topic: "Tail", state: ["nope"] }]),
      ).toThrow(/protected/i);

      // Explicit protectedTailMessageIds guard
      expect(() =>
        store.compressRanges(
          session.id,
          [{ startRef: "m00001", endRef: "m00004", topic: "Explicit protected", state: ["nope"] }],
          { protectedTailMessageIds: [msgs[3]!.id] },
        ),
      ).toThrow(/protected/i);

      // Overlapping ranges in the same call
      expect(() =>
        store.compressRanges(session.id, [
          { startRef: "m00001", endRef: "m00003", topic: "First", state: ["a"] },
          { startRef: "m00003", endRef: "m00004", topic: "Overlap", state: ["b"] },
        ]),
      ).toThrow(/overlap/i);

      // All-or-nothing atomicity: valid range #1 + invalid range #2 (secret) persists ZERO blocks
      expect(() =>
        store.compressRanges(session.id, [
          { startRef: "m00001", endRef: "m00002", topic: "Valid first", state: ["a"] },
          { startRef: "m00003", endRef: "m00004", topic: "Bad second", state: [`leaked ${secretKey}`] },
        ]),
      ).toThrow(/secret/i);
      expect(store.listBlocks(session.id)).toEqual([]);
      expect(db.getState(`${CONTEXT_SEGMENTS_STATE_PREFIX}${session.id}`)).toBeNull();
    } finally {
      db.close();
    }
  });

  test("protects assistant/tool-trace boundaries and enforces fixed-point containment on partial block overlap", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "Boundary Test" });
      seedTurns(db, session.id, [
        { role: "user", content: "Run file check" }, // m00001
        {
          role: "assistant",
          content: "Checked file A",
          metadata: {
            toolTrace: [{ callId: "c1", toolName: "fs_read", argsPreview: "a.ts", status: "completed", outputPreview: "ok" }],
          },
        }, // m00002 (toolTrace linked to m00001)
        { role: "assistant", content: "Follow-up summary for file A" }, // m00003 (consecutive assistant)
        { role: "user", content: "Now discuss deployment" }, // m00004
        { role: "assistant", content: "Deployment notes" }, // m00005
        { role: "user", content: "Also discuss monitoring" }, // m00006
        { role: "assistant", content: "Monitoring notes" }, // m00007
        { role: "user", content: "Latest question" }, // m00008 (protected)
      ]);

      // Splitting m00002..m00003 away from linked user m00001 -> rejected with suggested m00001..m00003
      let splitErr: SegmentedContextError | null = null;
      try {
        store.compressRanges(session.id, [{ startRef: "m00002", endRef: "m00003", topic: "Split start", state: ["s"] }]);
      } catch (err) {
        splitErr = err as SegmentedContextError;
      }
      expect(splitErr).toBeInstanceOf(SegmentedContextError);
      expect(splitErr?.code).toBe("TURN_BOUNDARY_SPLIT");
      expect(splitErr?.suggestedStartRef).toBe("m00001");
      expect(splitErr?.suggestedEndRef).toBe("m00003");

      // Splitting between consecutive assistants m00001..m00002 -> rejected with suggested m00001..m00003
      let splitEndErr: SegmentedContextError | null = null;
      try {
        store.compressRanges(session.id, [{ startRef: "m00001", endRef: "m00002", topic: "Split end", state: ["s"] }]);
      } catch (err) {
        splitEndErr = err as SegmentedContextError;
      }
      expect(splitEndErr?.code).toBe("TURN_BOUNDARY_SPLIT");
      expect(splitEndErr?.suggestedStartRef).toBe("m00001");
      expect(splitEndErr?.suggestedEndRef).toBe("m00003");

      // Compressing two clean non-overlapping segments in one call
      const firstBatch = store.compressRanges(session.id, [
        { startRef: "m00004", endRef: "m00005", topic: "Deployment", state: ["Deployed v1"] },
        { startRef: "m00001", endRef: "m00003", topic: "File check", state: ["File A verified"] },
      ]);
      expect(firstBatch.blocks.map((b) => [b.blockId, b.startRef, b.endRef])).toEqual([
        ["b00001", "m00001", "m00003"],
        ["b00002", "m00004", "m00005"],
      ]);

      // Partial overlap spanning across BOTH b00001 (m1..m3) and b00002 (m4..m5) + m6:
      // asking m00002..m00006 MUST compute deterministic fixed-point m00001..m00006!
      let partialErr: SegmentedContextError | null = null;
      try {
        store.compressRanges(session.id, [{ startRef: "m00002", endRef: "m00006", topic: "Merge partial", state: ["merged"] }]);
      } catch (err) {
        partialErr = err as SegmentedContextError;
      }
      expect(partialErr?.code).toBe("PARTIAL_BLOCK_OVERLAP");
      expect(partialErr?.suggestedStartRef).toBe("m00001");
      expect(partialErr?.suggestedEndRef).toBe("m00006");

      // Re-trying with the full covering range m00001..m00007 supersedes both prior blocks cleanly
      const merged = store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00007", topic: "Full history", state: ["File A, deployment & monitoring done"] },
      ]);
      expect(merged.blocks).toHaveLength(1);
      expect(merged.blocks[0]!.blockId).toBe("b00003");
      expect(merged.blocks[0]!.supersedesBlockIds).toEqual(["b00001", "b00002"]);
      expect(merged.supersededBlockIds).toEqual(["b00001", "b00002"]);

      const active = store.listBlocks(session.id);
      expect(active.map((b) => b.blockId)).toEqual(["b00003"]);
      const all = store.listBlocks(session.id, { includeInactive: true });
      expect(all.filter((b) => !b.active).map((b) => b.blockId)).toEqual(["b00001", "b00002"]);
    } finally {
      db.close();
    }
  });

  test("enforces V05 restricted guard and never downgrades block dataClass", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "V05 Public-Base Test", dataClass: "public" });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Public greeting", dataClass: "public" }, // m00001
        { role: "assistant", content: "Public reply", dataClass: "public" }, // m00002
        { role: "user", content: "Restricted tax info", dataClass: "restricted" }, // m00003
        { role: "assistant", content: "Handled tax info", dataClass: "personal" }, // m00004
        { role: "user", content: "Tool check", dataClass: "personal" }, // m00005
        {
          role: "assistant",
          content: "Done",
          dataClass: "personal",
          metadata: { toolTrace: [{ callId: "c1", toolName: "vault", argsPreview: "{}", status: "completed", dataClass: "restricted" }] },
        }, // m00006 (restricted toolTrace)
        { role: "user", content: "Latest public turn", dataClass: "public" }, // m00007
      ]);

      // Public-only range in a public session stays public
      const pubRes = store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00002", topic: "Greeting", state: ["Greeted"] },
      ]);
      expect(pubRes.blocks[0]!.dataClass).toBe("public");

      // Restricted message blocked without allowRestricted
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00003", endRef: "m00004", topic: "Tax", state: ["Filed"] }]),
      ).toThrow(/restricted/i);

      // Assistant with restricted toolTrace also blocked without allowRestricted
      expect(() =>
        store.compressRanges(session.id, [{ startRef: "m00005", endRef: "m00006", topic: "Vault", state: ["Read"] }]),
      ).toThrow(/restricted/i);

      // Allowed with allowRestricted=true -> propagates restricted (never downgrades!)
      const restRes = store.compressRanges(
        session.id,
        [{ startRef: "m00003", endRef: "m00004", topic: "Tax", state: ["Filed"] }],
        { allowRestricted: true },
      );
      expect(restRes.blocks[0]!.dataClass).toBe("restricted");

      // projectMessages hides restricted block when allowRestricted=false, includes when true
      const projNoRest = store.projectMessages(session.id, msgs, { allowRestricted: false });
      expect(projNoRest.activeBlocks.map((b) => b.blockId)).toEqual(["b00001"]);
      expect(projNoRest.projectedMessages.some((m) => m.id === "seg_b00002")).toBe(false);

      const projWithRest = store.projectMessages(session.id, msgs, { allowRestricted: true });
      expect(projWithRest.activeBlocks.map((b) => b.blockId)).toEqual(["b00001", "b00002"]);
      const seg2 = projWithRest.projectedMessages.find((m) => m.id === "seg_b00002");
      expect(seg2?.dataClass).toBe("restricted");

      // getOutline and readRange exclude restricted unless allowRestricted=true
      const outlinePublic = store.getOutline(session.id, { allowRestricted: false });
      expect(outlinePublic.entries.some((e) => e.dataClass === "restricted")).toBe(false);
      expect(outlinePublic.entries.some((e) => e.blockId === "b00002")).toBe(false);

      const outlineFull = store.getOutline(session.id, { allowRestricted: true });
      expect(outlineFull.entries.some((e) => e.blockId === "b00002" && e.dataClass === "restricted")).toBe(true);

      const readNoRest = store.readRange(session.id, { blockId: "b00002", allowRestricted: false });
      expect(readNoRest.items.map((i) => i.ref)).toEqual(["m00004"]); // m00003 excluded!

      const readWithRest = store.readRange(session.id, { blockId: "b00002", allowRestricted: true });
      expect(readWithRest.items.map((i) => i.ref)).toEqual(["m00003", "m00004"]);
    } finally {
      db.close();
    }
  });

  test("projectMessages returns intact messages on 0 blocks and folds active blocks non-destructively with includeRefTags", () => {
    const { db, store, revoked } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "Projection Test" });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Message one with lots of background detail ".repeat(8) },
        { role: "assistant", content: "Reply one with lots of background detail ".repeat(8) },
        { role: "user", content: "Message two" },
        { role: "assistant", content: "Reply two" },
        { role: "user", content: "Latest user message" },
      ]);

      // 0 blocks -> intact, zero mutation
      const before = store.projectMessages(session.id, msgs, { includeRefTags: true });
      expect(before.activeBlocks).toEqual([]);
      expect(before.hiddenMessageIds.size).toBe(0);
      expect(before.projectedMessages).toEqual(msgs);
      expect(before.refByMessageId.get(msgs[4]!.id)).toBe("m00005");
      expect(before.estimatedRawTokens).toBe(before.estimatedProjectedTokens);
      expect(msgs[4]!.metadata.contextRef).toBeUndefined();

      // Compress m00001..m00002
      store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00002", topic: "Background", state: ["Summary of turn 1"] },
      ]);

      const after = store.projectMessages(session.id, msgs, { includeRefTags: true });
      expect(after.activeBlocks).toHaveLength(1);
      expect(Array.from(after.hiddenMessageIds)).toEqual([msgs[0]!.id, msgs[1]!.id]);
      expect(after.projectedMessages).toHaveLength(4); // 1 synthetic block + 3 remaining messages
      expect(after.estimatedProjectedTokens).toBeLessThan(after.estimatedRawTokens);

      const synthetic = after.projectedMessages[0]!;
      expect(synthetic.role).toBe("user");
      expect(synthetic.content).toContain('<compressed_segment id="b00001" range="m00001..m00002" topic="Background">');
      expect(synthetic.metadata.compressedSegment).toEqual({
        blockId: "b00001",
        startRef: "m00001",
        endRef: "m00002",
        topic: "Background",
        coveredCount: 2,
      });

      // Uncompressed user message exposes ref cleanly without mutating original input object or content
      const latestProjected = after.projectedMessages[3]!;
      expect(latestProjected.id).toBe(msgs[4]!.id);
      expect(latestProjected.content).toBe("Latest user message");
      expect(after.refByMessageId.get(latestProjected.id)).toBe("m00005");
      expect(latestProjected.metadata.contextRef).toBe("m00005");
      expect(msgs[4]!.metadata.contextRef).toBeUndefined();

      // Defense-in-depth: if a covered message becomes revoked, block is immediately skipped during projection
      revoked.add(msgs[0]!.id);
      const afterRevoke = store.projectMessages(session.id, msgs);
      expect(afterRevoke.activeBlocks).toEqual([]);
      expect(afterRevoke.projectedMessages).toEqual(msgs);
    } finally {
      db.close();
    }
  });

  test("invalidateBlocksForMessages hard-deletes active & superseded blocks on T5 forget and A09 supersede with strict A06 isolation", () => {
    const { db, store } = createHarness();
    try {
      const sessA = db.createSession({ kind: "bot", title: "Session A" });
      const sessB = db.createSession({ kind: "bot", title: "Session B" });

      const msgsA = seedTurns(db, sessA.id, [
        { role: "user", content: "Unique secret-free phrase ALPHA_FORGET_ME" }, // m00001
        { role: "assistant", content: "Acknowledged ALPHA_FORGET_ME" }, // m00002
        { role: "user", content: "Follow-up referencing turn 1" }, // m00003
        { role: "assistant", content: "Reply to follow-up" }, // m00004
        { role: "user", content: "Unrelated topic GAMMA" }, // m00005
        { role: "assistant", content: "Reply GAMMA" }, // m00006
        { role: "user", content: "Latest A" }, // m00007
      ]);

      const msgsB = seedTurns(db, sessB.id, [
        { role: "user", content: "Session B turn 1" }, // m00001 in Session B
        { role: "assistant", content: "Session B reply 1" }, // m00002 in Session B
        { role: "user", content: "Latest B" }, // m00003 in Session B
      ]);

      // Session A: create b00001 on m1..m2, then supersede it with b00002 on m1..m4, plus b00003 on m5..m6 referencing msgsA[0]
      store.compressRanges(sessA.id, [
        { startRef: "m00001", endRef: "m00002", topic: "ALPHA_FORGET_ME_TOPIC", state: ["Captured ALPHA_FORGET_ME"] },
      ]);
      store.compressRanges(sessA.id, [
        { startRef: "m00001", endRef: "m00004", topic: "Merged ALPHA_FORGET_ME_MERGED", state: ["Combined ALPHA_FORGET_ME"] },
        { startRef: "m00005", endRef: "m00006", topic: "Gamma", state: ["Gamma state"], refs: [`message:${msgsA[0]!.id}`] },
      ]);

      // Session B: create b00001 on m1..m2 (same short refs m00001..m00002, different session!)
      store.compressRanges(sessB.id, [
        { startRef: "m00001", endRef: "m00002", topic: "Session B Safe", state: ["Safe B state"] },
      ]);

      // Global T5 purge (sessionId = null) for msgsA[0] using `message:<id>` format
      const removed = store.invalidateBlocksForMessages(null, [`message:${msgsA[0]!.id}`], "t5_forget");
      // Removes b00001 (superseded), b00002 (active covering), AND b00003 (refs mentioning msgsA[0].id)!
      expect(removed).toBe(3);
      expect(store.listBlocks(sessA.id, { includeInactive: true })).toEqual([]);
      // Session B's m00001..m00002 MUST remain completely untouched (A06 isolation)!
      expect(store.listBlocks(sessB.id).map((b) => b.topic)).toEqual(["Session B Safe"]);

      // Verify ZERO revoked text lingers on disk in state.json!
      const rawStateFile = fs.readFileSync(db.statePath, "utf8");
      expect(rawStateFile).not.toContain("ALPHA_FORGET_ME");
      expect(rawStateFile).not.toContain(`${CONTEXT_SEGMENTS_STATE_PREFIX}${sessA.id}`);

      // A09 edit / supersede flow in Session B
      const supersededIds = db.supersedeMessagesFrom(sessB.id, msgsB[1]!.id, "user_edit");
      expect(supersededIds).toContain(msgsB[1]!.id);
      const removedB = store.invalidateBlocksForMessages(sessB.id, supersededIds, "messages_superseded");
      expect(removedB).toBe(1);
      expect(store.listBlocks(sessB.id, { includeInactive: true })).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("getOutline redacts secrets, computes occupancy metrics, and readRange reads raw messages without decompressing", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "Outline & ReadBack Test" });
      const leakedSk = "sk-proj-secretvalue9876543210abcdef";
      seedTurns(db, session.id, [
        { role: "user", content: `Original message 1 with accidental key ${leakedSk} inside text.` }, // m00001
        { role: "assistant", content: "Original assistant reply 1 with verbose details ".repeat(20) }, // m00002
        { role: "user", content: "Uncompressed turn 2 user message" }, // m00003
        { role: "assistant", content: "Uncompressed turn 2 assistant reply" }, // m00004
        { role: "user", content: "Latest user question" }, // m00005
      ]);

      store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00002", topic: "Initial setup", state: ["Setup done"] },
      ]);
      const stateBeforeRead = db.getState(`${CONTEXT_SEGMENTS_STATE_PREFIX}${session.id}`);

      const outline = store.getOutline(session.id, { contextWindowTokens: 10_000, limit: 10 });
      expect(outline.totalMessages).toBe(5);
      expect(outline.activeBlockCount).toBe(1);
      expect(outline.uncompressedCount).toBe(3);
      expect(outline.compressedMessageCount).toBe(2);
      expect(outline.protectedTailStartRef).toBe("m00005");
      expect(outline.savedTokens).toBeGreaterThan(0);
      expect(outline.occupancyRatio).toBeGreaterThan(0);
      expect(outline.entries[0]!.kind).toBe("compressed_block");
      expect(outline.entries[0]!.ref).toBe("b00001");
      expect(outline.entries[3]!.ref).toBe("m00005");
      expect(outline.entries[3]!.compressible).toBe(false);
      expect(JSON.stringify(outline)).not.toContain(leakedSk);

      // Tail read-back by blockId redacts secret, truncates cleanly to maxChars, and NEVER mutates blocks!
      const readByBlock = store.readRange(session.id, { blockId: "b00001", maxChars: 120 });
      expect(readByBlock.sessionId).toBe(session.id);
      expect(readByBlock.rangeLabel).toBe("b00001 (m00001..m00002)");
      expect(readByBlock.totalMatched).toBe(2);
      expect(readByBlock.truncated).toBe(true);
      expect(readByBlock.items.reduce((sum, i) => sum + i.content.length, 0)).toBeLessThanOrEqual(120);
      expect(JSON.stringify(readByBlock)).not.toContain(leakedSk);
      expect(readByBlock.items[0]!.content).toContain("[REDACTED:API_KEY]");

      // Tail read-back by startRef..endRef
      const readByRange = store.readRange(session.id, { startRef: "m00003", endRef: "m00004" });
      expect(readByRange.truncated).toBe(false);
      expect(readByRange.items.map((i) => i.ref)).toEqual(["m00003", "m00004"]);

      // Blocks remain 100% immutable after readRange (no decompression)
      expect(db.getState(`${CONTEXT_SEGMENTS_STATE_PREFIX}${session.id}`)).toBe(stateBeforeRead);
    } finally {
      db.close();
    }
  });

  test("working state enforces field/size/token budgets, rejects secrets, formats cleanly, and clears on request", () => {
    const { db, store } = createHarness({ fixedNow: new Date("2026-12-20T12:30:00.000Z") });
    try {
      const session = db.createSession({ kind: "bot", title: "Working State Test" });

      // Empty initially
      const empty = store.getWorkingState(session.id);
      expect(empty).toEqual({ sessionId: session.id, goal: "", notes: [], todos: [], updatedAt: "" });
      expect(formatWorkingStateBlock(empty)).toBeNull();

      // Update goal, notes, todos (including auto-assigned IDs)
      const updated = store.updateWorkingState(session.id, {
        goal: "Ship Phase 2B segmented context cleanly",
        notes: ["Keep static system prompt hash invariant", "Use state.json only"],
        todos: [
          { text: "Implement SegmentedContextStore", status: "done" },
          { id: "custom_2", text: "Write adversarial tests", status: "in_progress" },
          { text: "Notify p2b-wire and p2b-verifier" },
        ],
      });
      expect(updated.todos).toEqual([
        { id: "t1", text: "Implement SegmentedContextStore", status: "done" },
        { id: "custom_2", text: "Write adversarial tests", status: "in_progress" },
        { id: "t2", text: "Notify p2b-wire and p2b-verifier", status: "pending" },
      ]);
      expect(db.getState(`${CONTEXT_WORKING_STATE_PREFIX}${session.id}`)).not.toBeNull();

      const block = formatWorkingStateBlock(updated);
      expect(block).not.toBeNull();
      expect(block!.startsWith("[WORKING STATE — active goal, notes & todos (separate from compressed history)]")).toBe(true);
      expect(block!.endsWith("[/WORKING STATE]")).toBe(true);
      expect(block).toContain("Goal: Ship Phase 2B segmented context cleanly");
      expect(block).toContain("- [in_progress] (custom_2) Write adversarial tests");

      // Secret rejected before storage (existing working state unchanged)
      expect(() =>
        store.updateWorkingState(session.id, { notes: ["Token sk-live-1234567890abcdefghijklmnop"] }),
      ).toThrow(/secret/i);
      expect(store.getWorkingState(session.id).notes).toEqual([
        "Keep static system prompt hash invariant",
        "Use state.json only",
      ]);

      // Field & total size/token limits enforced
      expect(() => store.updateWorkingState(session.id, { goal: "g".repeat(601) })).toThrow(/goal/);
      expect(() => store.updateWorkingState(session.id, { notes: Array.from({ length: 21 }, (_, i) => `n${i}`) })).toThrow(/notes/);
      expect(() => store.updateWorkingState(session.id, { todos: Array.from({ length: 31 }, (_, i) => ({ text: `t${i}` })) })).toThrow(/todos/);

      // Exceed 2048 token / 12 KiB budget via 20 long notes + 30 long todos
      expect(() =>
        store.updateWorkingState(session.id, {
          goal: "g".repeat(500),
          notes: Array.from({ length: 20 }, (_, i) => `note-${i}-` + "x".repeat(380)),
          todos: Array.from({ length: 30 }, (_, i) => ({ text: `todo-${i}-` + "y".repeat(220) })),
        }),
      ).toThrow(/budget/i);

      // Clear wipes key from state.json
      const cleared = store.updateWorkingState(session.id, { clear: true });
      expect(cleared.goal).toBe("");
      expect(cleared.notes).toEqual([]);
      expect(cleared.todos).toEqual([]);
      expect(formatWorkingStateBlock(cleared)).toBeNull();
      expect(db.getState(`${CONTEXT_WORKING_STATE_PREFIX}${session.id}`)).toBeNull();
    } finally {
      db.close();
    }
  });

  test("context tools enforce strict A06 ctx.sessionId binding, V05 restricted/public_only derivation, and tool policy invariants", async () => {
    const { db, store, toolGateway } = createHarness();
    try {
      const descriptors = toolGateway.listDescriptors(true);
      const toolNames = ["compress_context", "working_state_update", "context_outline", "context_read_range"];
      for (const name of toolNames) {
        const desc = descriptors.find((d) => d.name === name);
        expect(desc).toBeDefined();
        expect(desc!.defaultPermission).toBe("auto_allow");
        expect(desc!.sideEffect).toBe(false);
        expect(desc!.egressTarget).toBe("local");
        expect(desc!.resultDataClass).toBe("personal");
      }

      const sessA = db.createSession({ kind: "bot", title: "Session A" });
      const sessB = db.createSession({ kind: "bot", title: "Session B", channel: "web_sidechat" });
      const msgsA = seedTurns(db, sessA.id, [
        { role: "user", content: "Session A normal question" }, // m00001
        { role: "assistant", content: "Session A normal reply" }, // m00002
        { role: "user", content: "Session A restricted secret note", dataClass: "restricted" }, // m00003
        { role: "assistant", content: "Session A restricted reply", dataClass: "restricted" }, // m00004
        { role: "user", content: "Session A latest turn" }, // m00005
      ]);
      seedTurns(db, sessB.id, [
        { role: "user", content: "Side chat turn 1" },
        { role: "assistant", content: "Side chat reply 1" },
        { role: "user", content: "Side chat latest" },
      ]);

      // Schema rejects arbitrary sessionId injection from LLM
      const injectedOutline = await toolGateway.invoke(
        "context_outline",
        { sessionId: sessA.id, limit: 10 },
        { sessionId: sessB.id, channel: "web_sidechat", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(injectedOutline.execution.status).toBe("failed");
      expect(injectedOutline.execution.errorText).toContain("Unexpected parameter 'sessionId'");

      // Compress in Session A via toolGateway
      const compRes = await toolGateway.invoke(
        "compress_context",
        {
          ranges: [{ startRef: "m00001", endRef: "m00002", topic: "Session A Intro", state: ["Intro done"] }],
        },
        { sessionId: sessA.id, channel: "native", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(compRes.execution.status).toBe("completed");
      expect(store.listBlocks(sessA.id)).toHaveLength(1);

      // Session B CANNOT read Session A's raw message ID or blockId (A06 isolation!)
      const crossReadMsg = await toolGateway.invoke(
        "context_read_range",
        { startRef: msgsA[0]!.id },
        { sessionId: sessB.id, channel: "web_sidechat", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(crossReadMsg.execution.status).toBe("failed");

      const crossReadBlock = await toolGateway.invoke(
        "context_read_range",
        { blockId: "b00001" },
        { sessionId: sessB.id, channel: "web_sidechat", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(crossReadBlock.execution.status).toBe("failed");

      // Session A personal context CANNOT compress restricted m00003..m00004
      const deniedRestricted = await toolGateway.invoke(
        "compress_context",
        {
          ranges: [{ startRef: "m00003", endRef: "m00004", topic: "Restricted", state: ["Attempt"] }],
        },
        { sessionId: sessA.id, channel: "native", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(deniedRestricted.execution.status).toBe("failed");
      expect(deniedRestricted.execution.errorText).toMatch(/restricted/i);

      // public_only caller NEVER gets restricted data even if contextDataClasses includes restricted
      const pubOnlyRead = await toolGateway.invoke(
        "context_read_range",
        { startRef: "m00003", endRef: "m00004" },
        { sessionId: sessA.id, channel: "native", contextDataClasses: ["restricted"], channelDataScope: "public_only" },
      );
      expect(pubOnlyRead.execution.status).toBe("completed");
      const pubOnlyPayload = JSON.parse(pubOnlyRead.outputText) as { totalMatched: number; items: unknown[] };
      expect(pubOnlyPayload.totalMatched).toBe(0);
      expect(pubOnlyPayload.items).toEqual([]);

      // full_trust + restricted contextDataClass CAN read restricted range and propagates dataClass="restricted"
      const allowedRestrictedRead = await toolGateway.invoke(
        "context_read_range",
        { startRef: "m00003", endRef: "m00004" },
        { sessionId: sessA.id, channel: "native", contextDataClasses: ["restricted"], channelDataScope: "full_trust" },
      );
      expect(allowedRestrictedRead.execution.status).toBe("completed");
      expect(allowedRestrictedRead.execution.dataClass).toBe("restricted");
      const allowedPayload = JSON.parse(allowedRestrictedRead.outputText) as { totalMatched: number; items: Array<{ ref: string }> };
      expect(allowedPayload.totalMatched).toBe(2);
      expect(allowedPayload.items.map((i) => i.ref)).toEqual(["m00003", "m00004"]);

      // working_state_update binds strictly to ctx.sessionId
      const wsRes = await toolGateway.invoke(
        "working_state_update",
        { goal: "Side chat only goal", notes: ["Isolated note"] },
        { sessionId: sessB.id, channel: "web_sidechat", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(wsRes.execution.status).toBe("completed");
      expect(store.getWorkingState(sessB.id).goal).toBe("Side chat only goal");
      expect(store.getWorkingState(sessA.id).goal).toBe("");
    } finally {
      db.close();
    }
  });

  test("persists across DB restart, handles windowed projection cleanly, and avoids substring ID false-invalidation", () => {
    const { dataDir, db, store } = createHarness();
    let db2: KernelDatabase | null = null;
    try {
      const session = db.createSession({ kind: "bot", title: "Restart & Window Test" });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Turn 1 user" }, // m00001
        { role: "assistant", content: "Turn 1 assistant" }, // m00002
        { role: "user", content: "Turn 2 user" }, // m00003
        { role: "assistant", content: "Turn 2 assistant" }, // m00004
        { role: "user", content: "Turn 3 user" }, // m00005
        { role: "assistant", content: "Turn 3 assistant" }, // m00006
        { role: "user", content: "Turn 4 latest user" }, // m00007
      ]);

      store.compressRanges(session.id, [
        {
          startRef: "m00001",
          endRef: "m00004",
          topic: "Turns 1-2",
          state: ["Completed turns 1-2"],
          refs: ["msg_10"], // Must NOT be falsely invalidated when purging "msg_1"
        },
      ]);
      store.updateWorkingState(session.id, {
        goal: "Survive restart cleanly",
        notes: ["Note with [/WORKING STATE] delimiter test"],
        todos: [{ id: "t1", text: "Verify persistence", status: "in_progress" }],
      });
      db.close();

      // Reopen fresh DB & fresh SegmentedContextStore (simulates daemon restart)
      db2 = new KernelDatabase({ dataDir, migrationsDir });
      const store2 = new SegmentedContextStore({ db: db2 });

      expect(store2.hasActiveBlocks(session.id)).toBe(true);
      expect(store2.listBlocks(session.id).map((b) => b.blockId)).toEqual(["b00001"]);
      const wsAfter = store2.getWorkingState(session.id);
      expect(wsAfter.goal).toBe("Survive restart cleanly");
      const formattedWs = store2.formatWorkingStateBlock(wsAfter);
      expect(formattedWs).toContain("[/WORKING STATE ESCAPED]");

      // Windowed projection starting mid-block (msgs[2..6]): folds msgs[2..3] into b00001 once, preserves msgs[4..6]
      const partialWindow = store2.projectMessages(session.id, msgs.slice(2));
      expect(partialWindow.activeBlocks.map((b) => b.blockId)).toEqual(["b00001"]);
      expect(Array.from(partialWindow.hiddenMessageIds)).toEqual([msgs[2]!.id, msgs[3]!.id]);
      expect(partialWindow.projectedMessages.map((m) => m.id)).toEqual(["seg_b00001", msgs[4]!.id, msgs[5]!.id, msgs[6]!.id]);

      // Windowed projection completely after block (msgs[4..6]): zero matching blocks, intact passthrough
      const postBlockWindow = store2.projectMessages(session.id, msgs.slice(4));
      expect(postBlockWindow.activeBlocks).toEqual([]);
      expect(postBlockWindow.projectedMessages).toEqual(msgs.slice(4));

      // Prefix-similar ID "msg_1" must NOT falsely invalidate block whose refs contain "msg_10"
      const falsePurge = store2.invalidateBlocksForMessages(null, ["msg_1"], "prefix_check");
      expect(falsePurge).toBe(0);
      expect(store2.listBlocks(session.id)).toHaveLength(1);

      // Exact ID "msg_10" DOES invalidate globally across restart (fresh touchedSessionIds)
      const exactPurge = store2.invalidateBlocksForMessages(null, ["msg_10"], "exact_check");
      expect(exactPurge).toBe(1);
      expect(store2.listBlocks(session.id, { includeInactive: true })).toEqual([]);
    } finally {
      try { db2?.close(); } catch { /* already closed */ }
    }
  });

  test("regression #1: projectMessages skips blocks covering protectedMessageIds or latest user turn after A09 regenerate/retry", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "A09 Retry Guard" });
      const msgs = seedTurns(db, session.id, [
        { role: "user", content: "Turn 1 user" }, // m00001
        { role: "assistant", content: "Turn 1 reply" }, // m00002
        { role: "user", content: "Turn 2 user" }, // m00003
        { role: "assistant", content: "Turn 2 reply" }, // m00004 (no toolTrace)
        { role: "user", content: "Turn 3 user" }, // m00005 (latest)
      ]);

      // Block intentionally ends on user message m00003 (valid while m00005 is latest)
      store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00003", topic: "Early turns", state: ["Summary through m3"] },
      ]);

      // Explicit protectedMessageIds prevents hiding m00003 even before supersede
      const withProtectedId = store.projectMessages(session.id, msgs, { protectedMessageIds: [msgs[2]!.id] });
      expect(withProtectedId.activeBlocks).toEqual([]);
      expect(withProtectedId.projectedMessages.some((m) => m.id === msgs[2]!.id)).toBe(true);

      // Simulate A09 regenerate on m00004 (supersedes m00004 and m00005 so m00003 becomes latest committed user!)
      db.supersedeMessagesFrom(session.id, msgs[3]!.id, "user_regenerate");
      const remaining = db.listMessages(session.id);
      expect(remaining.map((m) => m.id)).toEqual([msgs[0]!.id, msgs[1]!.id, msgs[2]!.id]);

      // Even WITHOUT invalidation and WITHOUT protectedMessageIds, projectMessages MUST skip b00001 because m00003 is now latestCommittedUserIdx!
      const projAfterRegen = store.projectMessages(session.id, remaining);
      expect(projAfterRegen.activeBlocks).toEqual([]);
      expect(projAfterRegen.projectedMessages.map((m) => m.id)).toEqual([msgs[0]!.id, msgs[1]!.id, msgs[2]!.id]);
    } finally {
      db.close();
    }
  });

  test("regression #2: V05 restricted working_state monotonicity and restricted-session floor across compress/outline/read/project/tools", async () => {
    const { db, store, toolGateway } = createHarness();
    try {
      // (a) Personal session with a single restricted turn updating working state
      const personalSess = db.createSession({ kind: "bot", title: "Personal Session", dataClass: "personal" });
      seedTurns(db, personalSess.id, [
        { role: "user", content: "Restricted tax detail", dataClass: "restricted" },
      ]);

      // Restricted turn writes working_state via tool -> tagged restricted
      const restrictedWsCall = await toolGateway.invoke(
        "working_state_update",
        { goal: "Finish restricted tax filing", notes: ["Sensitive figure A"] },
        { sessionId: personalSess.id, channel: "native", contextDataClasses: ["restricted"], channelDataScope: "full_trust" },
      );
      expect(restrictedWsCall.execution.status).toBe("completed");
      expect(restrictedWsCall.execution.dataClass).toBe("restricted");
      expect(store.getWorkingState(personalSess.id).dataClass).toBe("restricted");

      // Subsequent non-restricted turn CANNOT overwrite or merge into restricted working state
      const deniedNonRestCall = await toolGateway.invoke(
        "working_state_update",
        { notes: ["Casual note"] },
        { sessionId: personalSess.id, channel: "native", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(deniedNonRestCall.execution.status).toBe("failed");
      expect(deniedNonRestCall.execution.errorText).toMatch(/restricted/i);

      // Direct store update without allowRestricted also throws RESTRICTED_DENIED
      let wsErr: SegmentedContextError | null = null;
      try {
        store.updateWorkingState(personalSess.id, { goal: "Downgrade attempt" });
      } catch (err) {
        wsErr = err as SegmentedContextError;
      }
      expect(wsErr?.code).toBe("RESTRICTED_DENIED");

      // Authorized non-clear update preserves restricted dataClass monotonically (never downgrades!)
      const monotonic = store.updateWorkingState(
        personalSess.id,
        { notes: ["Still restricted"] },
        { allowRestricted: true, dataClass: "personal" },
      );
      expect(monotonic.dataClass).toBe("restricted");

      // Authorized clear:true resets dataClass back to personal on a personal session
      const cleared = store.updateWorkingState(
        personalSess.id,
        { clear: true, goal: "Fresh non-restricted goal" },
        { allowRestricted: true, dataClass: "personal" },
      );
      expect(cleared.dataClass).toBe("personal");
      expect(store.getWorkingState(personalSess.id).dataClass).toBe("personal");

      // (b) Restricted session floor: even `personal` message rows inside a restricted session require allowRestricted and never downgrade
      const restSess = db.createSession({ kind: "bot", title: "Restricted Session", dataClass: "restricted" });
      const restMsgs = seedTurns(db, restSess.id, [
        { role: "user", content: "Row labeled personal inside restricted session", dataClass: "personal" }, // m00001
        { role: "assistant", content: "Reply labeled personal inside restricted session", dataClass: "personal" }, // m00002
        { role: "user", content: "Latest turn", dataClass: "personal" }, // m00003
      ]);

      // compressRanges denied without allowRestricted
      expect(() =>
        store.compressRanges(restSess.id, [{ startRef: "m00001", endRef: "m00002", topic: "Attempt", state: ["s"] }]),
      ).toThrow(/restricted/i);

      // compressRanges with allowRestricted tags block as "restricted" (never downgraded to personal!)
      const comp = store.compressRanges(
        restSess.id,
        [{ startRef: "m00001", endRef: "m00002", topic: "Restricted Floor", state: ["Preserved restricted"] }],
        { allowRestricted: true },
      );
      expect(comp.blocks[0]!.dataClass).toBe("restricted");

      // getOutline / readRange / projectMessages hide restricted-session rows unless allowRestricted=true
      const outlineDenied = store.getOutline(restSess.id, { allowRestricted: false });
      expect(outlineDenied.entries).toEqual([]);
      expect(outlineDenied.totalMessages).toBe(0);

      const readDenied = store.readRange(restSess.id, { startRef: "m00001", endRef: "m00002", allowRestricted: false });
      expect(readDenied.items).toEqual([]);
      expect(readDenied.totalMatched).toBe(0);

      const projDenied = store.projectMessages(restSess.id, restMsgs, { allowRestricted: false });
      expect(projDenied.activeBlocks).toEqual([]);

      // With allowRestricted=true, outline/read/project expose entries with dataClass="restricted"
      const outlineOk = store.getOutline(restSess.id, { allowRestricted: true });
      expect(outlineOk.entries.length).toBe(2);
      expect(outlineOk.entries.every((e) => e.dataClass === "restricted")).toBe(true);

      const readOk = store.readRange(restSess.id, { blockId: "b00001", allowRestricted: true });
      expect(readOk.items.length).toBe(2);
      expect(readOk.items.every((i) => i.dataClass === "restricted")).toBe(true);

      // Restricted session working_state requires allowRestricted and stays restricted even on clear:true
      expect(() => store.updateWorkingState(restSess.id, { goal: "Blocked" })).toThrow(/restricted/i);
      const restCleared = store.updateWorkingState(
        restSess.id,
        { clear: true, goal: "Restricted goal" },
        { allowRestricted: true, dataClass: "personal" },
      );
      expect(restCleared.dataClass).toBe("restricted");
    } finally {
      db.close();
    }
  });

  test("regression #4: in-flight streaming assistant + enqueued steer protects the in-flight user turn from compression", () => {
    const { db, store } = createHarness();
    try {
      const session = db.createSession({ kind: "bot", title: "Steer Race Guard" });
      seedTurns(db, session.id, [
        { role: "user", content: "Old turn 1 user" }, // m00001
        { role: "assistant", content: "Old turn 1 assistant" }, // m00002
        { role: "user", content: "In-flight turn 2 prompt" }, // m00003
        { role: "assistant", content: "Streaming partial reply...", status: "streaming" }, // m00004 (in-flight!)
        { role: "user", content: "Enqueued steer message", metadata: { steered: true } }, // m00005 (committed steer!)
      ]);

      // Attempting to compress m00001..m00003 while m00004 is streaming MUST be rejected (PROTECTED_TAIL)
      let raceErr: SegmentedContextError | null = null;
      try {
        store.compressRanges(session.id, [
          { startRef: "m00001", endRef: "m00003", topic: "Includes in-flight user prompt", state: ["Should fail"] },
        ]);
      } catch (err) {
        raceErr = err as SegmentedContextError;
      }
      expect(raceErr).toBeInstanceOf(SegmentedContextError);
      expect(raceErr?.code).toBe("PROTECTED_TAIL");
      expect(raceErr?.suggestedStartRef).toBe("m00001");
      expect(raceErr?.suggestedEndRef).toBe("m00002");

      // Outline also marks m00003 as the protected tail start and non-compressible
      const outline = store.getOutline(session.id);
      expect(outline.protectedTailStartRef).toBe("m00003");
      expect(outline.entries.find((e) => e.ref === "m00002")?.compressible).toBe(true);
      expect(outline.entries.find((e) => e.ref === "m00003")?.compressible).toBe(false);

      // Earlier completed turn m00001..m00002 remains cleanly compressible!
      const ok = store.compressRanges(session.id, [
        { startRef: "m00001", endRef: "m00002", topic: "Completed turn 1", state: ["Turn 1 finished"] },
      ]);
      expect(ok.blocks).toHaveLength(1);
      expect(`${ok.blocks[0]!.startRef}..${ok.blocks[0]!.endRef}`).toBe("m00001..m00002");
    } finally {
      db.close();
    }
  });

  test("regression #5 (Finding #1): working_state sourceMessageIds provenance, clear/invalidate/scrub methods & A06 isolation", async () => {
    const { dataDir, db, store, revoked, toolGateway } = createHarness({
      fixedNow: new Date("2026-12-20T13:00:00.000Z"),
    });
    let db2: KernelDatabase | null = null;
    try {
      const sessA = db.createSession({ kind: "bot", title: "Session A" });
      const sessB = db.createSession({ kind: "bot", title: "Session B" });

      const msgsA = seedTurns(db, sessA.id, [
        { role: "user", content: "Session A turn 1" }, // m00001
        { role: "assistant", content: "Session A reply 1" }, // m00002
        { role: "user", content: "Session A turn 2" }, // m00003
        { role: "assistant", content: "Session A reply 2" }, // m00004
      ]);
      const msgsB = seedTurns(db, sessB.id, [
        { role: "user", content: "Session B turn 1" }, // m00001
        { role: "assistant", content: "Session B reply 1" }, // m00002
      ]);

      // 1. Tool working_state_update captures both latest user message and ctx.messageId; clear:true resets provenance.
      const wsToolRes = await toolGateway.invoke(
        "working_state_update",
        { goal: "Track A turn 2", notes: ["Initial note"] },
        { sessionId: sessA.id, messageId: msgsA[3]!.id, channel: "native", contextDataClasses: ["personal"], channelDataScope: "full_trust" },
      );
      expect(wsToolRes.execution.status).toBe("completed");
      expect(store.getWorkingState(sessA.id).sourceMessageIds).toEqual([msgsA[2]!.id, msgsA[3]!.id]);

      // Bounding & deduplication at max 64 IDs.
      const seventyIds = Array.from({ length: 70 }, (_, idx) => `msg_prov_${idx + 1}`);
      const bounded = store.updateWorkingState(
        sessA.id,
        { clear: true, goal: "Bounded provenance" },
        { sourceMessageIds: seventyIds },
      );
      expect(bounded.sourceMessageIds).toHaveLength(64);
      expect(bounded.sourceMessageIds![0]).toBe("msg_prov_7");
      expect(bounded.sourceMessageIds!.at(-1)).toBe("msg_prov_70");

      // 2. Auto-capture latest user message on direct/REST updateWorkingState & clear:true reset.
      const wsA = store.updateWorkingState(sessA.id, {
        clear: true,
        goal: "Discuss ALPHA_PRIVATE_GOAL",
        notes: ["Keep note referencing m00001", "Unrelated note"],
        todos: [{ id: "todo_1", text: "Follow up on BETA_SECRET_TODO", status: "pending" }],
      });
      expect(wsA.sourceMessageIds).toEqual([msgsA[2]!.id]);

      // Session B also references its OWN local short ref m00001 (must remain isolated under A06!).
      store.updateWorkingState(sessB.id, {
        goal: "Session B safe goal",
        notes: ["Session B references m00001 safely"],
      });
      expect(store.getWorkingState(sessB.id).sourceMessageIds).toEqual([msgsB[0]!.id]);

      // 3. Defense-in-depth: revoking a linked source message immediately hides working state on getWorkingState.
      revoked.add(msgsA[2]!.id);
      expect(store.getWorkingState(sessA.id).goal).toBe("");
      revoked.delete(msgsA[2]!.id);
      expect(store.getWorkingState(sessA.id).goal).toBe("Discuss ALPHA_PRIVATE_GOAL");

      // 4. scrubWorkingStateByMatchText ignores short tokens (<3) & session:* refs; scrubs matching notes/todos while keeping state intact.
      expect(store.scrubWorkingStateByMatchText(null, ["ab", `session:${sessA.id}`, `source:session:${sessA.id}`], "ignored")).toBe(0);
      const scrubbedTodos = store.scrubWorkingStateByMatchText(null, ["beta_secret_todo"], "match_todo");
      expect(scrubbedTodos).toBe(1);
      const afterTodoScrub = store.getWorkingState(sessA.id);
      expect(afterTodoScrub.goal).toBe("Discuss ALPHA_PRIVATE_GOAL");
      expect(afterTodoScrub.todos).toEqual([]);
      expect(afterTodoScrub.sourceMessageIds).toEqual([msgsA[2]!.id]);

      // Matching goal deletes the entire working state & audits without sensitive text.
      const scrubbedGoal = store.scrubWorkingStateByMatchText(null, ["alpha_private_goal"], "match_goal");
      expect(scrubbedGoal).toBe(1);
      expect(db.getState(`${CONTEXT_WORKING_STATE_PREFIX}${sessA.id}`)).toBeNull();
      expect(store.getWorkingState(sessB.id).goal).toBe("Session B safe goal");

      // 5. Local short-ref match invalidates ONLY Session A (m00001 -> msgsA[0]), leaving Session B's m00001 intact (A06).
      store.updateWorkingState(
        sessA.id,
        { goal: "Ref check", notes: ["Details from m00001"] },
        { sourceMessageIds: [] },
      );
      const removedByShortRef = store.invalidateWorkingStateForMessages(null, [`source:message:${msgsA[0]!.id}`], "t5_short_ref");
      expect(removedByShortRef).toBe(1);
      expect(db.getState(`${CONTEXT_WORKING_STATE_PREFIX}${sessA.id}`)).toBeNull();
      expect(store.getWorkingState(sessB.id).goal).toBe("Session B safe goal");

      // 6. sourceMessageIds survives DB restart and invalidateWorkingStateForMessages works with empty touchedSessionIds.
      db.close();
      db2 = new KernelDatabase({ dataDir, migrationsDir });
      const store2 = new SegmentedContextStore({ db: db2 });
      expect(store2.getWorkingState(sessB.id).sourceMessageIds).toEqual([msgsB[0]!.id]);
      const removedAfterRestart = store2.invalidateWorkingStateForMessages(null, [msgsB[0]!.id], "post_restart_t5");
      expect(removedAfterRestart).toBe(1);
      expect(db2.getState(`${CONTEXT_WORKING_STATE_PREFIX}${sessB.id}`)).toBeNull();
      expect(store2.clearWorkingState(sessB.id, "noop_already_gone")).toBe(false);

      const auditLog = fs.readFileSync(db2.auditPath, "utf8");
      expect(auditLog).toContain("context.working_state_scrubbed");
      expect(auditLog).toContain("context.working_state_invalidated");
      expect(auditLog).not.toContain("ALPHA_PRIVATE_GOAL");
      expect(auditLog).not.toContain("BETA_SECRET_TODO");
    } finally {
      try { db2?.close(); } catch { /* already closed */ }
      try { db.close(); } catch { /* already closed */ }
    }
  });

  test("regression #6 (Findings #1 & #2): clearSessionState & clearAllStateForSqliteOnlyRestore scrub orphan state.json keys across restarts", () => {
    const { dataDir, db, store } = createHarness();
    let db2: KernelDatabase | null = null;
    try {
      const sessA = db.createSession({ kind: "bot", title: "Session A" });
      const sessB = db.createSession({ kind: "bot", title: "Session B" });
      seedTurns(db, sessA.id, [
        { role: "user", content: "A1" },
        { role: "assistant", content: "A2" },
        { role: "user", content: "A3 latest" },
      ]);
      seedTurns(db, sessB.id, [
        { role: "user", content: "B1" },
        { role: "assistant", content: "B2" },
        { role: "user", content: "B3 latest" },
      ]);

      store.compressRanges(sessA.id, [{ startRef: "m00001", endRef: "m00002", topic: "A seg", state: ["A_SEG_CANARY"] }]);
      store.updateWorkingState(sessA.id, { goal: "A_WS_CANARY" });
      store.compressRanges(sessB.id, [{ startRef: "m00001", endRef: "m00002", topic: "B seg", state: ["B_SEG_CANARY"] }]);
      store.updateWorkingState(sessB.id, { goal: "B_WS_CANARY" });

      // clearSessionState wipes ONLY Session A (segments + working_state), preserving Session B.
      const clearedA = store.clearSessionState(sessA.id, "explicit_session_purge");
      expect(clearedA).toEqual({ removedBlocks: 1, clearedWorkingState: true });
      expect(db.getState(`${CONTEXT_SEGMENTS_STATE_PREFIX}${sessA.id}`)).toBeNull();
      expect(db.getState(`${CONTEXT_WORKING_STATE_PREFIX}${sessA.id}`)).toBeNull();
      expect(store.listBlocks(sessB.id)).toHaveLength(1);
      expect(store.getWorkingState(sessB.id).goal).toBe("B_WS_CANARY");

      // Inject orphan post-backup keys in state.json for a session ID not present in SQLite, plus an unrelated setting key.
      db.setState(`${CONTEXT_SEGMENTS_STATE_PREFIX}sess_orphan_future`, JSON.stringify({ schemaVersion: 1, nextBlockSeq: 2, blocks: [] }));
      db.setState(`${CONTEXT_WORKING_STATE_PREFIX}sess_orphan_future`, JSON.stringify({ sessionId: "sess_orphan_future", goal: "ORPHAN_GOAL", notes: [], todos: [], updatedAt: "" }));
      db.setState("unrelated_setting_keep", "true");
      db.close();

      // Reopen fresh DB & store (empty touchedSessionIds) and invoke clearAllStateForSqliteOnlyRestore.
      db2 = new KernelDatabase({ dataDir, migrationsDir });
      const store2 = new SegmentedContextStore({ db: db2 });
      const res = store2.clearAllStateForSqliteOnlyRestore("sqlite_only_restore_reset");
      expect(res.removedSegmentKeys).toBe(2); // sessB + sess_orphan_future
      expect(res.removedWorkingStateKeys).toBe(2); // sessB + sess_orphan_future

      const rawStateFile = fs.readFileSync(db2.statePath, "utf8");
      expect(rawStateFile).not.toContain(CONTEXT_SEGMENTS_STATE_PREFIX);
      expect(rawStateFile).not.toContain(CONTEXT_WORKING_STATE_PREFIX);
      expect(rawStateFile).not.toContain("B_SEG_CANARY");
      expect(rawStateFile).not.toContain("B_WS_CANARY");
      expect(rawStateFile).not.toContain("ORPHAN_GOAL");
      expect(db2.getState("unrelated_setting_keep")).toBe("true");

      // Verify audit log contains NO sensitive content from scrubbed/cleared working state.
      const auditText = fs.readFileSync(db2.auditPath, "utf8");
      expect(auditText).toContain("context.working_state_invalidated");
      expect(auditText).toContain("context.state_cleared_for_restore");
      expect(auditText).not.toContain("A_WS_CANARY");
      expect(auditText).not.toContain("B_WS_CANARY");
      expect(auditText).not.toContain("ORPHAN_GOAL");
    } finally {
      try { db2?.close(); } catch { /* already closed */ }
      try { db.close(); } catch { /* already closed */ }
    }
  });
});
