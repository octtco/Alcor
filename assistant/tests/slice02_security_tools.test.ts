import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TelegramAdapter } from "../src/agent/channels/telegram.ts";
import { PersonaStore } from "../src/agent/persona.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
import { createHostCommandTool } from "../src/agent/tools/host_command.ts";
import { createPimTools, InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { createWorkspaceTools, ReversibleWorkspace } from "../src/agent/tools/workspace.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";
import { PermissionPolicyStore } from "../src/kernel/policy.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";
import { KernelToolGateway } from "../src/kernel/tool_gateway.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Slice 02: Workspace isolation, PIM auto-verify, host_command gate & Telegram privacy", () => {
  test("ReversibleWorkspace blocks traversal, symlinks, hardlinks; supports undo and privacy purge", () => {
    const base = makeTempDir("pa-ws-");
    const ws = new ReversibleWorkspace({
      workspaceDir: path.join(base, "workspace"),
      snapshotsDir: path.join(base, "snapshots"),
      maxFileBytes: 1024,
    });

    // Write -> overwrite -> undo restores v1
    ws.writeFile("notes/todo.md", "v1 content");
    const w2 = ws.writeFile("notes/todo.md", "v2 content");
    expect(w2.snapshotId).not.toBeNull();
    expect(ws.readFile("notes/todo.md").content).toBe("v2 content");

    ws.undoLatest("notes/todo.md");
    expect(ws.readFile("notes/todo.md").content).toBe("v1 content");

    // Path traversal & absolute path blocked
    expect(() => ws.readFile("../outside.txt")).toThrow();
    expect(() => ws.readFile("/etc/passwd")).toThrow();

    // Symlink escape blocked
    const outsideFile = path.join(base, "secret.txt");
    fs.writeFileSync(outsideFile, "TOP SECRET");
    fs.symlinkSync(outsideFile, path.join(ws.workspaceDir, "evil_link.txt"));
    expect(() => ws.readFile("evil_link.txt")).toThrow(/Symbolic link/);

    // Hardlink blocked
    const hardTarget = path.join(ws.workspaceDir, "hard.txt");
    fs.linkSync(outsideFile, hardTarget);
    expect(() => ws.readFile("hard.txt")).toThrow(/Hardlinked/);

    // Privacy purge deletes both file and all snapshots
    ws.writeFile("private/doc.txt", "ver 1");
    ws.writeFile("private/doc.txt", "ver 2");
    expect(ws.listSnapshots("private/doc.txt").length).toBeGreaterThan(0);
    const del = ws.deleteFile("private/doc.txt", { privacyPurge: true });
    expect(del.snapshotsPurged).toBe(true);
    expect(ws.listSnapshots("private/doc.txt").length).toBe(0);
  });

  test("Agent Inbox reminder auto-allows within scope, auto-verifies timeout without blind retry, and escalates calendar writes to Inbox", async () => {
    const dataDir = makeTempDir("pa-s02-pim-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const policy = new PermissionPolicyStore(db);
    const ledger = new SideEffectLedger(db);
    const toolGw = new KernelToolGateway(db, policy, ledger);
    const pim = new InMemoryPimBackend();

    for (const t of createPimTools(pim)) toolGw.registerTool(t);
    const session = db.createSession({ kind: "bot", title: "测试" });

    // 1. Zero-approval add to Agent Inbox
    const r1 = await toolGw.invoke(
      "reminder_agent_inbox",
      { action: "add", title: "下午三点喝水" },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(r1.execution.status).toBe("completed");
    expect(pim.reminders.length).toBe(1);

    // 2. Simulate timeout AFTER external write -> enters `unknown`, auto-verifies via tag -> transitions to `completed` without nagging user!
    pim.simulateTimeoutAfterWrite = true;
    const r2 = await toolGw.invoke(
      "reminder_agent_inbox",
      { action: "add", title: "交季度报告" },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"], idempotencyKey: "key-report-1" }
    );
    expect(r2.execution.status).toBe("completed");
    expect(r2.approval).toBeUndefined();

    // 3. Touching user's personal reminder list escalates to single approval in Inbox
    const r3 = await toolGw.invoke(
      "reminder_agent_inbox",
      { action: "add", title: "改用户清单", targetList: "Personal" },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(r3.execution.status).toBe("awaiting_approval");
    expect(r3.approval?.status).toBe("pending");

    // 4. Calendar write requires single approval -> approve executes cleanly
    const r4 = await toolGw.invoke(
      "calendar_create_event",
      {
        calendarName: "Work",
        title: "架构评审",
        startIso: "2026-12-03T10:00:00Z",
        endIso: "2026-12-03T11:00:00Z",
      },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(r4.execution.status).toBe("awaiting_approval");
    expect(pim.events.length).toBe(0);

    const approved = await toolGw.approveAndExecute(r4.approval!.id, "确认创建");
    expect(approved.execution.status).toBe("completed");
    expect(pim.events.length).toBe(1);
    db.close();
  });

  test("host_command is disabled by default, forbids auto_allow, and binds approval strictly to exact args", async () => {
    const dataDir = makeTempDir("pa-s02-host-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const policy = new PermissionPolicyStore(db);
    const ledger = new SideEffectLedger(db);
    const toolGw = new KernelToolGateway(db, policy, ledger);
    const hostTool = createHostCommandTool(dataDir);
    toolGw.registerTool(hostTool);

    const session = db.createSession({ kind: "bot", title: "host test" });

    // Denied by default
    const denied = await toolGw.invoke(
      "host_command",
      { command: "echo", args: ["hi"], cwd: dataDir },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(denied.execution.status).toBe("rejected");

    // Cannot elevate to auto_allow
    expect(() => policy.setRule(hostTool.descriptor, { mode: "auto_allow", enabled: true })).toThrow();

    // Enabling in single_approval mode queues approval with non-sandbox disclaimer
    policy.setRule(hostTool.descriptor, { mode: "single_approval", enabled: true });
    const queued = await toolGw.invoke(
      "host_command",
      { command: "echo", args: ["hello-host"], cwd: dataDir },
      { sessionId: session.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(queued.execution.status).toBe("awaiting_approval");
    expect(queued.approval?.summary).toContain("非沙箱");

    const ran = await toolGw.approveAndExecute(queued.approval!.id);
    expect(ran.execution.status).toBe("completed");
    expect((ran.execution.result as { stdout: string }).stdout.trim()).toBe("hello-host");
    db.close();
  });

  test("Telegram deduplicates update_id, blocks unauthorized users, hides restricted titles, and signs Web links", async () => {
    const dataDir = makeTempDir("pa-s02-tg-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const persona = new PersonaStore(db);
    const budget = new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 });
    const gateway = new KernelGateway({
      db,
      budget,
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      maxOutputTokensCap: 256,
    });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: persona });

    const sentPayloads: Array<{ chat_id: string; text: string }> = [];
    const fakeFetch: typeof fetch = (async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body ?? "{}")) as { chat_id: string; text: string });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const tg = new TelegramAdapter(
      {
        botToken: "fake-token",
        allowedUserIds: ["10001"],
        webBaseUrl: "http://127.0.0.1:3789",
        fetchImpl: fakeFetch,
      },
      db,
      runtime
    );

    // Unauthorized user blocked
    const unauth = await tg.handleUpdate({
      update_id: 1,
      message: { message_id: 10, from: { id: 99999 }, chat: { id: 99999, type: "private" }, text: "hack" },
    });
    expect(unauth.processed).toBe(false);
    expect(unauth.reason).toBe("unauthorized_user");

    // Authorized user message processed once, duplicate update_id ignored!
    const ok1 = await tg.handleUpdate({
      update_id: 2,
      message: { message_id: 11, from: { id: 10001 }, chat: { id: 10001, type: "private" }, text: "你好" },
    });
    expect(ok1.processed).toBe(true);
    expect(sentPayloads.length).toBe(1);

    const dup = await tg.handleUpdate({
      update_id: 2,
      message: { message_id: 11, from: { id: 10001 }, chat: { id: 10001, type: "private" }, text: "你好" },
    });
    expect(dup.processed).toBe(false);
    expect(dup.reason).toBe("duplicate_update");
    expect(sentPayloads.length).toBe(1);

    // Restricted task notification hides sensitive title and issues verifiable Web auth link
    const notif = tg.formatSafeTaskNotification({
      id: "sess_abcd1234",
      title: "绝对私密体检诊断细节",
      status: "completed",
      dataClass: "restricted",
    });
    expect(notif).not.toContain("体检");
    expect(notif).toContain("受限任务 #1234");
    const tokenMatch = /auth_token=([^&\s]+)/.exec(notif);
    expect(tokenMatch).not.toBeNull();
    const verified = TelegramAdapter.verifyWebAuthToken(db, tokenMatch![1]!);
    expect(verified.valid).toBe(true);
    expect(verified.sessionId).toBe("sess_abcd1234");

    // End-to-end tool call inside runtime generates deterministic StructuredFactCard
    const ws = new ReversibleWorkspace({
      workspaceDir: path.join(dataDir, "workspace"),
      snapshotsDir: path.join(dataDir, "snapshots"),
    });
    const policy = new PermissionPolicyStore(db);
    const ledger = new SideEffectLedger(db);
    const toolGw = new KernelToolGateway(db, policy, ledger);
    for (const t of createWorkspaceTools(ws)) toolGw.registerTool(t);

    const runtimeWithTools = new AssistantRuntime({ db, gateway, personaStore: persona, toolGateway: toolGw });
    const botSess = db.createSession({ kind: "bot", title: "工具演示" });
    const res = await runtimeWithTools.sendMessage({
      sessionId: botSess.id,
      content: '/tool workspace_write {"path":"hello.md","content":"from slice 02"}',
    }).completion;
    expect(res.factCard?.succeededCount).toBe(1);
    expect(res.factCard?.failedCount).toBe(0);
    expect(ws.readFile("hello.md").content).toBe("from slice 02");

    db.close();
  });
});
