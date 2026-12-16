import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgyExecutor } from "../src/agent/orchestration/executors/agy_executor.ts";
import type { ManagedSecretName, SecretStoreBackend } from "../src/kernel/cred_broker.ts";
import { bootstrapAssistant, loadConfig } from "../src/main.ts";

const migrationsDir = path.resolve(import.meta.dir, "..", "migrations");
const cleanupDirs: string[] = [];
const cleanupApps: Array<{ workSessions: { quiesce: () => Promise<unknown> }; shutdown: () => void }> = [];

class MemorySecretStore implements SecretStoreBackend {
  public readonly kind = "local_file" as const;
  private readonly values = new Map<ManagedSecretName, string>();
  public get(account: ManagedSecretName): string | null { return this.values.get(account) ?? null; }
  public set(account: ManagedSecretName, value: string): void { this.values.set(account, value); }
  public delete(account: ManagedSecretName): void { this.values.delete(account); }
}

afterEach(async () => {
  for (const app of cleanupApps.splice(0)) {
    await app.workSessions.quiesce().catch(() => undefined);
    app.shutdown();
  }
  for (const dir of cleanupDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Writes an executable mock `agy` CLI script that implements the official `stream-json` NDJSON protocol. */
function writeFakeAgyBinary(dir: string, logPath: string, options: {
  authenticated?: boolean;
  modifyFile?: string;
  spawnHangingGrandchildPidFile?: string;
} = {}): string {
  const binPath = path.join(dir, "fake-agy");
  const script = `#!/usr/bin/env bun
import fs from "node:fs";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("agy 1.5.24 (mock)");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "--status") {
  process.exit(${options.authenticated === false ? 1 : 0});
}

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const stdinText = Buffer.concat(chunks).toString("utf8").trim();
const firstLine = stdinText.split(/\\r?\\n/).filter(Boolean)[0] ?? "{}";
const msg = JSON.parse(firstLine);
const convIdx = args.indexOf("--conversation");
const existingConv = convIdx >= 0 ? args[convIdx + 1] : null;
const convId = existingConv || "conv_agy_mock_1234";

fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  args,
  cwd: process.cwd(),
  prompt: msg?.message?.content ?? "",
  leakedOpenAi: Boolean(process.env.OPENAI_API_KEY),
  leakedBark: Boolean(process.env.BARK_DEVICE_KEY),
  leakedApiToken: Boolean(process.env.ASSISTANT_API_TOKEN),
}) + "\\n");

console.log(JSON.stringify({
  event: "init",
  conversation_id: convId,
  init: { cwd: process.cwd(), tools: ["run_command", "edit_file"], permission_mode: "auto" },
}));

${options.spawnHangingGrandchildPidFile ? `
const gc = spawn("sleep", ["30"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(options.spawnHangingGrandchildPidFile)}, String(gc.pid));
await new Promise((r) => setTimeout(r, 30000));
` : ""}

${options.modifyFile ? `
fs.writeFileSync(${JSON.stringify(options.modifyFile)}, "edited by agy in isolated worktree\\n", "utf8");
` : ""}

console.log(JSON.stringify({
  event: "step_update",
  step_update: {
    conversation_id: convId,
    step_index: 1,
    state: "DONE",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: "bun test" }, output: "all green\\n" },
  },
}));

const reply = existingConv
  ? "Resumed agy thread " + convId + " and applied follow-up."
  : "Completed coding task via agy stream-json.";

console.log(JSON.stringify({
  event: "step_update",
  step_update: {
    conversation_id: convId,
    step_index: 2,
    state: "DONE",
    step_type: "agent_response",
    text_delta: reply,
    usage: { input_tokens: 1200, output_tokens: 180, thinking_tokens: 90, cache_read_tokens: 800, total_tokens: 1380 },
  },
}));

console.log(JSON.stringify({
  event: "result",
  result: {
    conversation_id: convId,
    status: "SUCCESS",
    response: reply,
    duration_seconds: 0.42,
    num_turns: existingConv ? 2 : 1,
    usage: { input_tokens: 1200, output_tokens: 180, thinking_tokens: 90, cache_read_tokens: 800, total_tokens: 1380 },
  },
}));
`;
  fs.writeFileSync(binPath, script, { encoding: "utf8", mode: 0o755 });
  return binPath;
}

describe("Phase 2 — Antigravity CLI (`agy`) External Coding Agent Executor", () => {
  test("probes agy status, routes coding sessions via WorkExecutorRouter, enforces V06 isolation, streams NDJSON & resumes --conversation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mori-agy-e2e-"));
    cleanupDirs.push(tmpDir);
    const dataDir = path.join(tmpDir, "data");
    const logPath = path.join(tmpDir, "agy-invocations.jsonl");
    const fakeAgy = writeFakeAgyBinary(tmpDir, logPath, { authenticated: true });

    const config = {
      ...loadConfig([], { ASSISTANT_DATA_DIR: dataDir, ASSISTANT_PROVIDER: "mock" }),
      dataDir,
      migrationsDir,
      port: 0,
    };
    const app = bootstrapAssistant(config, {
      secretStore: new MemorySecretStore(),
      disableBackgroundTimers: true,
      env: {
        ...process.env,
        OPENAI_API_KEY: "sk-must-never-leak-to-agy-1234567890",
        BARK_DEVICE_KEY: "bark-secret-never-leak",
        ASSISTANT_API_TOKEN: "mori-token-never-leak",
      },
      agyConfig: { binaryPath: fakeAgy, worktreeIsolation: false },
    });
    cleanupApps.push(app);

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer mori-token-never-leak",
    };

    // 1. Settings REST API configures `agy_cli` and probes status cleanly.
    const putSettings = await fetch(`${app.server.url}/api/settings/executors`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ codingExecutor: "agy_cli", agyBinaryPath: fakeAgy, agyMode: "auto", agyEffort: "high", agySandbox: true }),
    });
    expect(putSettings.status).toBe(200);
    const snap = (await putSettings.json()) as {
      settings: { codingExecutor: string; agyMode: string; agyEffort: string };
      agyStatus: { available: boolean; authenticated: boolean; version: string | null };
    };
    expect(snap.settings.codingExecutor).toBe("agy_cli");
    expect(snap.agyStatus.available).toBe(true);
    expect(snap.agyStatus.authenticated).toBe(true);
    expect(snap.agyStatus.version).toContain("1.5.24");

    // 2. Seed one confirmed project rule + one private unshared side-chat rule (V06 isolation check!).
    app.cognitiveIndex.upsertRuleAndSync({
      id: "rule_coding_alpha",
      key: "code.style",
      scope: { projectId: "alpha" },
      visibility: { kind: "project", id: "alpha" },
      authority: "user_explicit",
      body: "Use strict TypeScript with zero third-party deps.",
    });
    app.cognitiveIndex.upsertRuleAndSync({
      id: "rule_side_secret",
      key: "side.private",
      scope: { projectId: "alpha" },
      visibility: { kind: "side_chat", id: "side_private_1" },
      authority: "user_explicit",
      body: "PRIVATE_SIDE_CHAT_RULE_NEVER_FORWARD",
    });

    // 3. C08: Hard USD cap coding task is refused when routed to observable `agy_cli`!
    const hardCapResp = await fetch(`${app.server.url}/api/work/spawn?sync=true`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Hard Cap Task", goal: "Refactor parser", profile: "coding", hardBudget: true }),
    });
    expect(hardCapResp.status).toBe(400);
    expect(await hardCapResp.text()).toContain("hard_cap");

    // 4. Spawn normal coding session via REST -> routes to `agy_cli`, records WorkAttempt + artifact + externalConversationId!
    const spawnResp = await fetch(`${app.server.url}/api/work/spawn?sync=true`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        title: "Refactor Parser",
        goal: "Implement clean tokenizer",
        profile: "coding",
        projectId: "alpha",
      }),
    });
    expect(spawnResp.status).toBe(201);
    const { detail } = (await spawnResp.json()) as {
      detail: {
        session: { id: string; status: string };
        spec: { externalConversationId?: string | null };
        artifacts: Array<{ content: string }>;
      };
    };
    expect(detail.session.status).toBe("completed");
    expect(detail.spec.externalConversationId).toBe("conv_agy_mock_1234");
    expect(detail.artifacts[0]?.content).toContain("Completed coding task via agy stream-json.");

    const attempts = app.db.listWorkAttempts(detail.session.id);
    expect(attempts[0]?.executorName).toBe("agy_cli");
    expect(attempts[0]?.budgetCapMode).toBe("observable");

    // Verify V06: zero leaked Mori secrets & zero unshared side-chat rules in external prompt!
    const invocations1 = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(invocations1.length).toBe(1);
    expect(invocations1[0].leakedOpenAi).toBe(false);
    expect(invocations1[0].leakedBark).toBe(false);
    expect(invocations1[0].leakedApiToken).toBe(false);
    expect(invocations1[0].prompt).toContain("Use strict TypeScript");
    expect(invocations1[0].prompt).not.toContain("PRIVATE_SIDE_CHAT_RULE_NEVER_FORWARD");
    expect(invocations1[0].args).toContain("--sandbox");
    expect(invocations1[0].args).toContain("--disable-slash-commands");
    expect(invocations1[0].args).toContain("--effort");

    // 5. Follow-up resume continues the exact same `agy` conversation via `--conversation conv_agy_mock_1234`!
    app.workSessions.controlWorkSession(detail.session.id, "resume", "Add edge-case tests too");
    const resumeDeadline = Date.now() + 5000;
    while (Date.now() < resumeDeadline) {
      const lines = fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
      if (lines.length >= 2 && app.db.getSession(detail.session.id)?.status === "completed") break;
      await Bun.sleep(25);
    }
    const invocations2 = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(invocations2.length).toBe(2);
    expect(invocations2[1].args).toContain("--conversation");
    expect(invocations2[1].args).toContain("conv_agy_mock_1234");
    expect(app.workSessions.listArtifacts(detail.session.id)[0]?.content).toContain("Resumed agy thread conv_agy_mock_1234");
  });

  test("isolates coding edits in a detached Git worktree without touching user's dirty working tree", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mori-agy-wt-"));
    cleanupDirs.push(tmpDir);
    const repoDir = path.join(tmpDir, "repo");
    const wtBase = path.join(tmpDir, "worktrees");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
    spawnSync("git", ["init"], { cwd: repoDir });
    spawnSync("git", ["config", "user.email", "test@mori.local"], { cwd: repoDir });
    spawnSync("git", ["config", "user.name", "Mori Test"], { cwd: repoDir });
    spawnSync("git", ["add", "app.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "initial"], { cwd: repoDir });

    // User has uncommitted dirty work in main repo -> MUST remain 100% untouched!
    fs.writeFileSync(path.join(repoDir, "dirty.txt"), "user local unsaved notes\n", "utf8");

    const logPath = path.join(tmpDir, "wt-log.jsonl");
    const fakeAgy = writeFakeAgyBinary(tmpDir, logPath, { authenticated: true, modifyFile: "app.ts" });
    const executor = new AgyExecutor({
      binaryPath: fakeAgy,
      worktreeIsolation: true,
      worktreesBaseDir: wtBase,
      sandbox: true,
    });

    const result = await executor.execute({
      workSession: {
        id: "work_wt_1", botId: "primary", kind: "work", title: "WT Test", status: "active", channel: "work",
        dataClass: "personal", revision: 1, taskSpecJson: null, lockedSlot: null, lockedProvider: null,
        lockedModel: null, spaceId: null, isPrimary: false, createdAt: "", updatedAt: "",
      },
      prompt: "Update app.ts",
      dataClass: "personal",
      cwd: repoDir,
      attemptId: "att_1",
    });

    expect(result.error).toBeUndefined();
    expect(result.worktreePath).toBeTruthy();
    expect(result.worktreePath).not.toBe(repoDir);
    expect(result.changedFiles?.some((f) => f.includes("app.ts"))).toBe(true);
    expect(result.outputText).toContain("隔离工作树改动");
    // Main repo is completely untouched!
    expect(fs.readFileSync(path.join(repoDir, "app.ts"), "utf8")).toBe("export const v = 1;\n");
    expect(fs.readFileSync(path.join(repoDir, "dirty.txt"), "utf8")).toBe("user local unsaved notes\n");
    // Isolated worktree holds the agent's edit!
    expect(fs.readFileSync(path.join(result.worktreePath!, "app.ts"), "utf8")).toContain("edited by agy");
  });

  test("cancel kills entire detached POSIX process group leaving zero orphan grandchild processes (C06) & blocks restricted data (V05)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mori-agy-kill-"));
    cleanupDirs.push(tmpDir);
    const logPath = path.join(tmpDir, "kill-log.jsonl");
    const pidFile = path.join(tmpDir, "grandchild.pid");
    const fakeAgy = writeFakeAgyBinary(tmpDir, logPath, { spawnHangingGrandchildPidFile: pidFile });

    const executor = new AgyExecutor({ binaryPath: fakeAgy, worktreeIsolation: false, timeoutSec: 60 });
    const dummySession = {
      id: "work_kill_1", botId: "primary", kind: "work" as const, title: "Kill Test", status: "active" as const, channel: "work",
      dataClass: "personal" as const, revision: 1, taskSpecJson: null, lockedSlot: null, lockedProvider: null,
      lockedModel: null, spaceId: null, isPrimary: false, createdAt: "", updatedAt: "",
    };

    // V05 restricted egress block without explicit authorization.
    const blocked = await executor.execute({
      workSession: dummySession,
      prompt: "Analyze legacy restricted file",
      dataClass: "restricted",
      allowRestrictedModelEgress: false,
    });
    expect(blocked.error).toContain("restricted");

    // Start hanging process + grandchild, then cancel and prove BOTH are dead.
    const execPromise = executor.execute({
      workSession: dummySession,
      prompt: "Hang until cancelled",
      dataClass: "personal",
      cwd: tmpDir,
    });

    const deadline = Date.now() + 4000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) await Bun.sleep(25);
    expect(fs.existsSync(pidFile)).toBe(true);
    const grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(grandchildPid).toBeGreaterThan(0);

    expect(executor.cancel(dummySession.id)).toBe(true);
    const res = await execPromise;
    expect(res.aborted).toBe(true);

    // Wait briefly for OS reaping, then verify grandchild process is dead (ESRCH).
    await Bun.sleep(150);
    let alive = true;
    try { process.kill(grandchildPid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  });
});
