import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { LocalFileSecretStore } from "../src/kernel/cred_broker.ts";
import { runStartupRecovery } from "../src/kernel/db.ts";
import { bootstrapAssistant, loadConfig } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest } from "../src/types.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];
const apps: Array<{ workSessions: { quiesce: () => Promise<unknown> }; shutdown: () => void }> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop()!;
    await app.workSessions.quiesce().catch(() => undefined);
    app.shutdown();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 1A PR 2B — Approvals, CAS, serial batch, triple-fence attempts, 0ms control & spill_read ACL", () => {
  test("C01: serial batch [read A, approval write B, write C] halts on B, skips C with paired output, and makes ZERO extra model requests", async () => {
    const dataDir = makeTempDir("pa-c01-");
    let modelCalls = 0;
    let readACount = 0, writeBCount = 0, writeCCount = 0;

    const provider: ModelProvider = {
      name: "c01-provider",
      model: "c01-v1",
      isMock: true,
      async *stream(_req) {
        modelCalls += 1;
        const calls = [
          { callId: "call_a", name: "fake_read_a", argumentsJson: JSON.stringify({ key: "doc1" }) },
          { callId: "call_b", name: "fake_write_b", argumentsJson: JSON.stringify({ target: "b" }) },
          { callId: "call_c", name: "fake_write_c", argumentsJson: JSON.stringify({ target: "c" }) },
        ];
        for (const call of calls) yield { type: "tool_call", call };
        yield { type: "completed", text: "", toolCalls: calls, usage: { inputTokens: 15, cachedTokens: 0, outputTokens: 12, estimatedCostUsd: 0 } };
      },
    };

    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { provider, pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true, disableHttpServer: true },
    );
    apps.push(app);

    app.toolGateway.registerTool({
      descriptor: {
        name: "fake_read_a", description: "Read A",
        parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"], additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "personal",
      },
      async execute() { readACount += 1; return { output: { ok: true, value: "A_CONTENT" } }; },
    });
    app.toolGateway.registerTool({
      descriptor: {
        name: "fake_write_b", description: "Approval Write B",
        parameters: { type: "object", properties: { target: { type: "string" } }, required: ["target"], additionalProperties: false },
        defaultPermission: "single_approval", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute() { writeBCount += 1; return { output: { written: "B" } }; },
    });
    app.toolGateway.registerTool({
      descriptor: {
        name: "fake_write_c", description: "Write C (must not run after B triggers approval)",
        parameters: { type: "object", properties: { target: { type: "string" } }, required: ["target"], additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute() { writeCCount += 1; return { output: { written: "C" } }; },
    });

    const primary = app.db.getOrCreatePrimaryBotSession();
    const res = await app.runtime.sendMessage({ sessionId: primary.id, content: "先读 A 再写 B 和 C" }).completion;

    // 1. Exactly ONE model call (forbid triggering another model call while awaiting approval!)
    expect(modelCalls).toBe(1);
    expect(readACount).toBe(1);
    expect(writeBCount).toBe(0);
    expect(writeCCount).toBe(0);

    // 2. Every tool call has a matching trace entry: A completed, B awaiting_approval, C skipped
    const trace = res.assistantMessage.metadata.toolTrace ?? [];
    expect(trace).toHaveLength(3);
    expect(trace.map((t) => [t.toolName, t.status])).toEqual([
      ["fake_read_a", "completed"],
      ["fake_write_b", "awaiting_approval"],
      ["fake_write_c", "skipped"],
    ]);

    // 3. Rejecting B keeps both B and C execution counts at 0
    const pending = app.toolGateway.ledger.listApprovals("pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.approvalState).toBe("waiting");
    const rejected = app.toolGateway.rejectApproval(pending[0]!.id, "不同意写入 B");
    expect(rejected.status).toBe("rejected");
    expect(rejected.approvalState).toBe("rejected");
    expect(writeBCount).toBe(0);
    expect(writeCCount).toBe(0);
  });

  test("C02: stale approval expires without mutating target when target version changes or expiresAt passes", async () => {
    const dataDir = makeTempDir("pa-c02-");
    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true, disableHttpServer: true },
    );
    apps.push(app);

    let fileVersion = "sha256_v1";
    let mutatedCount = 0;
    app.toolGateway.registerTool({
      descriptor: {
        name: "versioned_write", description: "Version-checked write",
        parameters: { type: "object", properties: { file: { type: "string" } }, required: ["file"], additionalProperties: false },
        defaultPermission: "single_approval", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      getTargetVersion: () => fileVersion,
      async execute() { mutatedCount += 1; return { output: { ok: true } }; },
    });

    const primary = app.db.getOrCreatePrimaryBotSession();
    const inv1 = await app.toolGateway.invoke("versioned_write", { file: "spec.md" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"],
    });
    expect(inv1.approval?.targetVersion).toBe("sha256_v1");

    // Target changes externally while Mac slept / approval waited
    fileVersion = "sha256_v2";
    await expect(app.toolGateway.approveAndExecute(inv1.approval!.id)).rejects.toThrow(/目标资源版本已变化/);
    expect(mutatedCount).toBe(0);
    expect(app.toolGateway.ledger.getApproval(inv1.approval!.id)?.status).toBe("expired");
    expect(app.toolGateway.ledger.getApproval(inv1.approval!.id)?.approvalState).toBe("expired");
    expect(app.toolGateway.ledger.getExecution(inv1.execution.id)?.executionState).toBe("cancelled");

    // Expired timestamp approval is also rejected cleanly without mutating target
    const inv2 = await app.toolGateway.invoke("versioned_write", { file: "spec.md" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"],
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await expect(app.toolGateway.approveAndExecute(inv2.approval!.id)).rejects.toThrow(/已过期/);
    expect(mutatedCount).toBe(0);
  });

  test("C03 & R06: double-click approve CAS runs at most once; pre-claim vs post-claim crash recovers safely without blind resend", async () => {
    const dataDir = makeTempDir("pa-c03-r06-");
    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true, disableHttpServer: true },
    );
    apps.push(app);

    const receivedKeys = new Map<string, number>();
    let totalSends = 0;

    app.toolGateway.registerTool({
      descriptor: {
        name: "fake_sender", description: "Fake external sender with idempotent verify",
        parameters: { type: "object", properties: { body: { type: "string" } }, required: ["body"], additionalProperties: false },
        defaultPermission: "single_approval", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute(_args, ctx) {
        totalSends += 1;
        receivedKeys.set(ctx.idempotencyKey, (receivedKeys.get(ctx.idempotencyKey) ?? 0) + 1);
        return { output: { delivered: true, key: ctx.idempotencyKey } };
      },
      async verify(_args, key) {
        if (receivedKeys.has(key)) {
          return { outcome: "completed", result: { verified: true, count: receivedKeys.get(key) }, detail: "Confirmed delivered by business key." };
        }
        return { outcome: "failed", detail: "Not found on fake sender." };
      },
    });

    const primary = app.db.getOrCreatePrimaryBotSession();

    // R06(a): Concurrent double-click approve -> CAS ensures at most ONE actual external send!
    const inv1 = await app.toolGateway.invoke("fake_sender", { body: "hello-once" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"], idempotencyKey: "op_once_1",
    });
    const [r1, r2] = await Promise.allSettled([
      app.toolGateway.approveAndExecute(inv1.approval!.id),
      app.toolGateway.approveAndExecute(inv1.approval!.id),
    ]);
    expect([r1.status, r2.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(totalSends).toBe(1);
    expect(receivedKeys.get("op_once_1")).toBe(1);

    // R06(b): Crash AFTER approve tx but BEFORE pre-I/O claim -> execution remains `not_started` (never falsely marked sent)
    const inv2 = await app.toolGateway.invoke("fake_sender", { body: "pre-claim-crash" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"], idempotencyKey: "op_pre_claim_2",
    });
    await expect(
      app.toolGateway.approveAndExecute(inv2.approval!.id, undefined, {
        beforeClaim: () => { throw new Error("SIMULATED_CRASH_BEFORE_CLAIM"); },
      }),
    ).rejects.toThrow("SIMULATED_CRASH_BEFORE_CLAIM");
    expect(app.toolGateway.ledger.getExecution(inv2.execution.id)?.executionState).toBe("not_started");
    expect(totalSends).toBe(1);

    // C03 & R06(c): Crash AFTER claim (execution_state='dispatching') when fake sender ALREADY received payload before receipt returned
    const inv3 = await app.toolGateway.invoke("fake_sender", { body: "post-claim-crash" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"], idempotencyKey: "op_post_claim_3",
    });
    await expect(
      app.toolGateway.approveAndExecute(inv3.approval!.id, undefined, {
        afterClaimBeforeIo: () => {
          // Simulate sender received the message right before our process crashed without saving receipt!
          totalSends += 1;
          receivedKeys.set("op_post_claim_3", 1);
          throw new Error("SIMULATED_CRASH_AFTER_DISPATCH");
        },
      }),
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_DISPATCH");
    expect(app.toolGateway.ledger.getExecution(inv3.execution.id)?.executionState).toBe("dispatching");

    // Simulate process restart recovery -> dispatching conservatively enters `unknown` (NEVER blindly re-sends!)
    runStartupRecovery(app.db);
    const afterRecovery = app.toolGateway.ledger.getExecution(inv3.execution.id)!;
    expect(afterRecovery.status).toBe("unknown");
    expect(afterRecovery.executionState).toBe("unknown");

    // Verify by business key -> settles cleanly to completed with ONLY 1 total send for op_post_claim_3!
    const verified = await app.toolGateway.verifyUnknownExecution(inv3.execution.id);
    expect(verified.execution.status).toBe("completed");
    expect(verified.execution.executionState).toBe("succeeded");
    expect(receivedKeys.get("op_post_claim_3")).toBe(1);
    expect(totalSends).toBe(2); // 1 for inv1 + 1 for inv3, ZERO duplicate sends!
  });

  test("C08, R10 & C04: hardBudget refuses non-hard_cap executor; triple-fence archives late revision attempt without overwriting current deliverable", async () => {
    const dataDir = makeTempDir("pa-c08-r10-");
    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true, disableHttpServer: true },
    );
    apps.push(app);
    const primary = app.db.getOrCreatePrimaryBotSession();

    // C08: Executor with observable-only budget cannot accept hardBudget=true task
    app.workSessions.setTaskExecutor({
      name: "observable_external_agent",
      budgetCapMode: "observable",
      async execute() { return { outputText: "should not run", toolExecutions: [], aborted: false }; },
    });
    expect(() => app.workSessions.spawnWorkSession({
      parentSessionId: primary.id, title: "Hard Budget Job", goal: "Refactor module", hardBudget: true, fromCompanionTool: true,
    })).toThrow(/hard_cap|硬预算/);

    // R10 & C04: Concurrent revision 1 attempt vs revision 2 attempt -> only active revision 2 commits deliverable; revision 1 is archived!
    let resolveRev1!: (v: string) => void;
    let resolveRev2!: (v: string) => void;
    let dispatchCount = 0;
    app.workSessions.setTaskExecutor({
      name: "r10_race_executor",
      budgetCapMode: "hard_cap",
      async execute() {
        dispatchCount += 1;
        if (dispatchCount === 1) {
          const text = await new Promise<string>((r) => { resolveRev1 = r; });
          return { outputText: text, toolExecutions: [], aborted: false };
        }
        const text = await new Promise<string>((r) => { resolveRev2 = r; });
        return { outputText: text, toolExecutions: [], aborted: false };
      },
    });

    const spawned = app.workSessions.spawnWorkSession({
      parentSessionId: primary.id, title: "WeBox 报告", goal: "起草 v1 报告", fromCompanionTool: true,
    });
    await new Promise((r) => setTimeout(r, 15));
    const rev1AttemptId = app.workSessions.getActiveAttemptId(spawned.workSession.id)!;
    expect(rev1AttemptId).toBeTruthy();

    // User bumps taskRevision -> revision 2 replaces revision 1 while rev1 attempt is still in flight
    const newRev = app.db.bumpSessionTaskRevision(spawned.workSession.id);
    expect(newRev).toBe(2);
    const rev2Attempt = app.db.createWorkAttempt({
      taskId: spawned.workSession.id, taskRevision: 2, ownerGeneration: app.workSessions.getOwnerGeneration(),
      executorName: "r10_race_executor", budgetCapMode: "hard_cap",
    });

    // Late rev1 attempt tries to commit its deliverable -> rejected by triple-fence & archived!
    const lateCommit = app.workSessions.commitAttemptDeliverable({
      taskId: spawned.workSession.id,
      attemptId: rev1AttemptId,
      expectedTaskRevision: 1,
      expectedOwnerGeneration: app.workSessions.getOwnerGeneration(),
      title: "WeBox 报告 · 产出报告",
      content: "旧版本 v1 迟到产物",
    });
    expect(lateCommit.committed).toBe(false);
    expect(lateCommit.reason).toBe("stale_task_revision");
    expect(lateCommit.archivedArtifactPath).toBeTruthy();
    expect(fs.existsSync(lateCommit.archivedArtifactPath!)).toBe(true);
    expect(app.db.getWorkAttempt(rev1AttemptId)?.status).toBe("superseded");

    // Current revision stays 2 and active deliverables do NOT contain stale v1 output!
    expect(app.db.getSession(spawned.workSession.id)?.taskRevision).toBe(2);
    expect(app.workSessions.listArtifacts(spawned.workSession.id)).toHaveLength(0);
    expect(rev2Attempt.taskRevision).toBe(2);

    resolveRev1("旧尝试最终返回但不会覆盖");
    await spawned.completion;
    expect(app.workSessions.listArtifacts(spawned.workSession.id)).toHaveLength(0);
    // Avoid unused warning
    if (resolveRev2) resolveRev2("done");
  });

  test("C09 & R05: 0ms deterministic control fast-path revokes unapproved send and cancels exact ordinal task without hitting LLM", async () => {
    const dataDir = makeTempDir("pa-c09-r05-");
    let modelCalls = 0;
    const provider: ModelProvider = {
      name: "c09-capture",
      model: "c09-v1",
      isMock: true,
      async *stream(_req) {
        modelCalls += 1;
        yield { type: "completed", text: "普通对话回复。", usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 5, estimatedCostUsd: 0 } };
      },
    };

    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { provider, pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true },
    );
    apps.push(app);
    const primary = app.db.getOrCreatePrimaryBotSession();

    let fakeSendCalls = 0;
    app.toolGateway.registerTool({
      descriptor: {
        name: "external_send", description: "Unapproved external send",
        parameters: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"], additionalProperties: false },
        defaultPermission: "single_approval", sideEffect: true, egressTarget: "local", resultDataClass: "personal",
      },
      async execute() { fakeSendCalls += 1; return { output: { sent: true } }; },
    });

    // Meta-writing sentence MUST NOT trigger control fast-path
    const metaRes = await fetch(`${app.server!.url}/api/sessions/${primary.id}/messages?sync=true`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "帮我写一段话意思是别发了" }),
    });
    expect(metaRes.status).toBe(200);
    const metaJson = (await metaRes.json()) as { fastPath?: boolean };
    expect(metaJson.fastPath).toBeUndefined();
    expect(modelCalls).toBe(1);

    // C09: Unapproved send exists -> user says "别发了" -> 0ms fast-path revokes permission & verifies 0 sends with ZERO LLM calls!
    const pendingSend = await app.toolGateway.invoke("external_send", { msg: "draft email" }, {
      sessionId: primary.id, channel: "native", contextDataClasses: ["personal"],
    });
    expect(pendingSend.approval?.approvalState).toBe("waiting");

    const stopRes = await fetch(`${app.server!.url}/api/sessions/${primary.id}/messages?sync=true`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "别发了" }),
    });
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as { fastPath: boolean; action: string; revokedApprovalIds: string[]; assistantMessage: { content: string } };
    expect(stopJson.fastPath).toBe(true);
    expect(stopJson.action).toBe("revoked_approval");
    expect(stopJson.revokedApprovalIds).toEqual([pendingSend.approval!.id]);
    expect(stopJson.assistantMessage.content).toContain("已撤销");
    expect(modelCalls).toBe(1); // ZERO additional LLM calls!
    expect(fakeSendCalls).toBe(0);
    const revokedApproval = app.toolGateway.ledger.getApproval(pendingSend.approval!.id)!;
    expect(revokedApproval.status).toBe("expired"); // Swift 2A compat!
    expect(revokedApproval.approvalState).toBe("revoked");
    expect(app.toolGateway.ledger.getExecution(pendingSend.execution.id)?.executionState).toBe("cancelled");

    // R05: 3 parallel tasks displayed in order [A, B, C], then C updates timestamp changing live order -> "刚才第二个不用了" cancels ONLY B!
    const taskA = app.db.createSession({ kind: "work", title: "任务 A", channel: "work", parentSessionId: primary.id });
    const taskB = app.db.createSession({ kind: "work", title: "任务 B", channel: "work", parentSessionId: primary.id });
    const taskC = app.db.createSession({ kind: "work", title: "任务 C", channel: "work", parentSessionId: primary.id });
    app.db.setLastPresentedTaskList(primary.id, [
      { index: 1, taskId: taskA.id, title: "任务 A", presentedAt: new Date().toISOString() },
      { index: 2, taskId: taskB.id, title: "任务 B", presentedAt: new Date().toISOString() },
      { index: 3, taskId: taskC.id, title: "任务 C", presentedAt: new Date().toISOString() },
    ]);
    // Mutate C so live updated_at order changes ([C, B, A])
    await new Promise((r) => setTimeout(r, 10));
    app.db.updateSessionTitle(taskC.id, "任务 C");

    const ordRes = await fetch(`${app.server!.url}/api/sessions/${primary.id}/messages?sync=true`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "刚才第二个不用了" }),
    });
    expect(ordRes.status).toBe(200);
    const ordJson = (await ordRes.json()) as { fastPath: boolean; action: string; targetTaskId: string };
    expect(ordJson.fastPath).toBe(true);
    expect(ordJson.action).toBe("cancelled_task");
    expect(ordJson.targetTaskId).toBe(taskB.id);
    expect(modelCalls).toBe(1); // Still ZERO LLM calls!

    expect(app.db.getSession(taskB.id)?.status).toBe("cancelled");
    expect(app.db.getSession(taskB.id)?.taskRevision).toBe(2);
    expect(app.db.getSession(taskA.id)?.status).toBe("active");
    expect(app.db.getSession(taskA.id)?.taskRevision).toBe(1);
    expect(app.db.getSession(taskC.id)?.status).toBe("active");
    expect(app.db.getSession(taskC.id)?.taskRevision).toBe(1);
  });

  test("U01: 80KB build log spills losslessly with opaque spillId (zero host paths), readable by owning session and ACL-denied across side chats", async () => {
    const dataDir = makeTempDir("pa-u01-spill-");
    const MIDDLE_MARKER = "BUILD_MIDDLE_ERROR_LINE_42000_SENTINEL";
    const bigLog = `${"HEAD_LOG_LINE\n".repeat(3000)}${MIDDLE_MARKER}\n${"TAIL_LOG_LINE\n".repeat(3000)}`;
    expect(bigLog.length).toBeGreaterThan(80_000);

    const captured: ModelProviderRequest[] = [];
    let step = 0;
    const provider: ModelProvider = {
      name: "u01-capture",
      model: "u01-v1",
      isMock: true,
      async *stream(req) {
        captured.push(req);
        step += 1;
        if (step === 1) {
          const call = { callId: "call_build_log", name: "emit_80k_log", argumentsJson: "{}" };
          yield { type: "tool_call", call };
          yield { type: "completed", text: "", toolCalls: [call], usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 8, estimatedCostUsd: 0 } };
          return;
        }
        yield { type: "completed", text: "已检查日志摘要。", usage: { inputTokens: 20, cachedTokens: 0, outputTokens: 8, estimatedCostUsd: 0 } };
      },
    };

    const app = bootstrapAssistant(
      { ...loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {}), migrationsDir: MIGRATIONS_DIR },
      { provider, pimBackend: new InMemoryPimBackend(), secretStore: new LocalFileSecretStore(dataDir), disableBackgroundTimers: true, disableHttpServer: true },
    );
    apps.push(app);

    app.toolGateway.registerTool({
      descriptor: {
        name: "emit_80k_log", description: "Emits 80KB build log",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public",
      },
      async execute() { return { output: bigLog, dataClass: "public" }; },
    });

    const primary = app.db.getOrCreatePrimaryBotSession();
    await app.runtime.sendMessage({ sessionId: primary.id, content: "跑一下构建并看日志" }).completion;

    const secondReq = captured[1]!;
    const outItem = secondReq.items!.find((i) => i.type === "function_call_output");
    expect(outItem?.type).toBe("function_call_output");
    const outputText = outItem?.type === "function_call_output" ? outItem.output : "";

    // 1. Head+tail preview bounded, opaque spillId present, ZERO host absolute path leaked!
    expect(outputText.length).toBeLessThan(6_500);
    expect(outputText).toContain("HEAD_LOG_LINE");
    expect(outputText).toContain("TAIL_LOG_LINE");
    expect(outputText).not.toContain(dataDir);
    expect(outputText).not.toContain("/var/");
    expect(outputText).not.toContain("/tmp/");
    expect(outputText).not.toContain("/Users/");
    const spillMatch = /spillId="(spl_[a-f0-9]{16})"/.exec(outputText);
    expect(spillMatch).not.toBeNull();
    const spillId = spillMatch![1]!;

    // 2. Owning session A can read the middle section via spill_read
    const middleOffset = bigLog.indexOf(MIDDLE_MARKER) - 20;
    const ownerRead = await app.toolGateway.invoke(
      "spill_read",
      { spillId, offset: middleOffset, maxChars: 200 },
      { sessionId: primary.id, channel: "native", contextDataClasses: ["personal"] },
    );
    expect(ownerRead.execution.status).toBe("completed");
    expect(ownerRead.outputText).toContain(MIDDLE_MARKER);
    expect(ownerRead.outputText).not.toContain(dataDir);

    // 3. Unrelated side chat B is strictly DENIED by session ACL (zero path/content/existence leak!)
    const sideB = app.sideChats.createSideChat({ parentSessionId: primary.id, topic: "无关旁聊 B" });
    const crossRead = await app.toolGateway.invoke(
      "spill_read",
      { spillId, offset: middleOffset, maxChars: 200 },
      { sessionId: sideB.sessionId, channel: "web_sidechat", contextDataClasses: ["personal"] },
    );
    expect(crossRead.execution.status).toBe("failed");
    expect(crossRead.outputText).not.toContain(MIDDLE_MARKER);
    expect(crossRead.outputText).not.toContain(dataDir);
    expect(crossRead.outputText).toContain("access denied");
  });
});
