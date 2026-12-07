import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutonomyManager } from "../src/agent/autonomy.ts";
import { currentTurnToolOutputs } from "../src/agent/conversation_items.ts";
import { SandboxWorkspaceManager } from "../src/agent/sandbox_workspace.ts";
import { SpaceStore } from "../src/agent/spaces.ts";
import { SandboxTools } from "../src/agent/tools/sandbox_tools.ts";
import { loadConfig } from "../src/config.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { MacOSSeatbeltSandboxRunner, SandboxUnavailableError, type SandboxProbeResult } from "../src/kernel/sandbox.ts";
import { bootstrapAssistant } from "../src/main.ts";
import type { ModelProvider, ModelProviderRequest } from "../src/types.ts";

const migrationsDir = path.resolve(import.meta.dir, "../migrations");
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function tempDir() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pa-step4-")));
  cleanups.push(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

function fixture() {
  const root = tempDir(), dataDir = path.join(root, "data"), repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const db = new KernelDatabase({ dataDir, migrationsDir });
  cleanups.push(() => db.close());
  const spaces = new SpaceStore(db);
  const workspace = new SandboxWorkspaceManager({ db, spaces });
  const sandbox = new MacOSSeatbeltSandboxRunner({ productionDataDir: dataDir,
    repoKernelDir: path.join(root, "kernel"), repoEvalDir: path.join(root, "eval") });
  const tools = new SandboxTools({ db, spaces, sandbox, sandboxWorkspace: workspace }).createTools();
  const session = (spaceId?: string) => {
    const { id } = db.createSession({ kind: "work" });
    if (spaceId) db.raw.query("UPDATE sessions SET space_id=? WHERE id=?").run(spaceId, id);
    return { sessionId: id, idempotencyKey: id };
  };
  return { root, db, spaces, workspace, sandbox, tools, session, repo };
}

function git(repo: string, ...args: string[]) {
  return execFileSync("/usr/bin/git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function boot(root: string, provider?: ModelProvider) {
  const app = bootstrapAssistant({ ...loadConfig([], {}), dataDir: path.join(root, "data"), migrationsDir,
    webDir: root, port: 0, host: "127.0.0.1", providerMode: "mock" }, {
    sandboxRoot: path.join(root, "sandbox"), disableBackgroundTimers: true, env: { ASSISTANT_PIM_BACKEND: "memory" },
    secretStore: { kind: "local_file", get: () => null, set: () => {}, delete: () => {} }, provider,
  });
  cleanups.push(app.shutdown);
  return app;
}

describe("Sandbox-first workspace and delivery gates", () => {
  test("live Seatbelt shell runs pipes and children, times out, logs output, and protects production data", async () => {
    const { db, spaces, workspace, sandbox, tools, session, repo } = fixture();
    const space = spaces.createSpace({ title: "Shell", boundRepoPath: repo });
    const ctx = session(space.id);
    const shell = tools.find((tool) => tool.descriptor.name === "sandbox_bash")!;
    fs.mkdirSync(path.join(db.dataDir, "identity"), { recursive: true });
    const soul = path.join(db.dataDir, "identity", "SOUL.md");
    fs.writeFileSync(soul, "private fixture");
    const execute = async (command: string, timeout_s?: number) =>
      (await shell.execute({ command, timeout_s }, ctx)).output as {
        stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; logPath: string; sandboxMode: string;
      };
    const smoke = await execute(`printf 'hello\n' | /bin/sh -c 'tr a-z A-Z'; python3 -c 'print(6 * 7)'`).catch((error: unknown) => error);
    const probe = sandbox.getProbeResult()!;
    if (process.platform !== "darwin" || probe.nestedSandboxBlocked) {
      expect(smoke).toBeInstanceOf(SandboxUnavailableError);
      return;
    }
    expect(probe.passed).toBe(true);
    expect(Object.values(probe.checks)).toEqual(Array(8).fill(true));
    expect(smoke).toMatchObject({ stdout: "HELLO\n42\n", exitCode: 0, sandboxMode: "isolated_copy" });
    expect((await execute("sleep 4", 1)).timedOut).toBe(true);
    const large = await execute(`python3 -c 'print("HEAD" + "x" * 40_000 + "TAIL")'`);
    expect(large.exitCode).toBe(0);
    expect(large.stdout).toStartWith("HEAD");
    expect(large.stdout).toContain("chars truncated; full log:");
    expect(large.stdout).toEndWith("TAIL\n");
    expect(large.stdout.length + large.stderr.length).toBeLessThanOrEqual(24_000);
    expect(fs.readFileSync(large.logPath, "utf8")).toBe(`HEAD${"x".repeat(40_000)}TAIL\n`);
    expect(workspace.computeDiff(space.id).changedFiles).toEqual([]);
    for (const protectedFile of [path.join(db.dataDir, "assistant.sqlite"), soul]) {
      const blocked = await execute(`cat "${protectedFile}"`);
      expect(blocked.exitCode).not.toBe(0);
      expect(blocked.stdout).toBe("");
    }
    const info = workspace.resolveContext(space.id);
    await expect(sandbox.run({ profile: "coding_workspace", command: "/bin/echo", cwd: info.cwd,
      allowedWorkDirs: info.allowedWorkDirs, readOnlyDirs: [db.dataDir] })).rejects.toThrow(/protected/);
    spaces.updateSpace(space.id, { accessMode: "read_only" });
    fs.writeFileSync(path.join(repo, "readme"), "readable");
    expect(await execute("cat readme; printf denied > write-attempt")).toMatchObject({ stdout: "readable", sandboxMode: "read_only" });
    expect(fs.existsSync(path.join(repo, "write-attempt"))).toBe(false);
  }, 15_000);

  test("shell probes once, shares the result, and fails closed", async () => {
    const { db, spaces, workspace, session } = fixture();
    let probes = 0, commands = 0;
    const probe: SandboxProbeResult = { passed: false, nestedSandboxBlocked: true, checks: {} as SandboxProbeResult["checks"] };
    const tools = new SandboxTools({ db, spaces, sandboxWorkspace: workspace, sandbox: {
      backendKind: "seatbelt", getProbeResult: () => null,
      probe: async () => { probes++; return probe; },
      run: async () => { commands++; throw new Error("Probe must pass first."); },
    } }).createTools();
    const shell = tools.find((tool) => tool.descriptor.name === "sandbox_bash")!;
    const context = session();
    const failed = await Promise.allSettled([shell.execute({ command: "echo ok" }, context), shell.execute({ command: "echo ok" }, context)]);
    expect(failed).toMatchObject([{ status: "rejected", reason: expect.any(SandboxUnavailableError) },
      { status: "rejected", reason: expect.any(SandboxUnavailableError) }]);
    expect(probes).toBe(1);
    expect(commands).toBe(0);
  });

  test("read paginates; edit patches once and refuses read-only, symlink, and hardlink paths", async () => {
    const { spaces, workspace, tools, session, repo, root } = fixture();
    fs.writeFileSync(path.join(repo, "sample"), "one\ntwo\nthree\nfour\n");
    const space = spaces.createSpace({ title: "Edit", boundRepoPath: repo });
    const ctx = session(space.id);
    const invoke = (name: string, args: Record<string, unknown>) => tools.find((tool) => tool.descriptor.name === name)!.execute(args, ctx);
    const { workDir } = workspace.resolveContext(space.id);
    expect(await invoke("sandbox_read", { path: "sample", startLine: 2, maxLines: 2 })).toEqual({
      output: { startLine: 2, endLine: 3, totalLines: 4, truncated: true, content: "2: two\n3: three" },
    });
    expect(await invoke("sandbox_edit", { path: "sample", oldText: "two", newText: "$&" })).toMatchObject({ output: { mode: "patch" } });
    expect(fs.readFileSync(path.join(workDir, "sample"), "utf8")).toContain("\n$&\n");
    await invoke("sandbox_edit", { path: "duplicate", content: "aaaa" });
    await expect(invoke("sandbox_edit", { path: "duplicate", oldText: "aaa", newText: "x" })).rejects.toThrow(/exactly once/);
    const external = path.join(root, "outside");
    fs.writeFileSync(external, "outside");
    fs.symlinkSync(external, path.join(workDir, "symlink"));
    fs.linkSync(external, path.join(workDir, "hardlink"));
    for (const name of ["../outside", "symlink", "hardlink", ".git/config"])
      await expect(invoke("sandbox_read", { path: name })).rejects.toThrow(/Unsafe/);
    expect(() => workspace.computeDiff(space.id)).toThrow(/Unsafe sandbox diff file.*hardlink/);
    spaces.updateSpace(space.id, { sandboxMode: "direct_write", accessMode: "read_only" });
    expect(workspace.resolveContext(space.id)).toMatchObject({ mode: "read_only", cwd: repo, readOnlyDirs: [repo] });
    await expect(invoke("sandbox_edit", { path: "sample", content: "bad" })).rejects.toThrow(/read-only/);
    expect(await invoke("sandbox_read", { path: "sample", maxLines: 1 })).toMatchObject({ output: { content: "1: one" } });
  });

  test("Git worktree gates modified, deleted and untracked files and resets cleanly", async () => {
    const { db, spaces, workspace, tools, session, repo } = fixture();
    git(repo, "init", "-q");
    fs.writeFileSync(path.join(repo, "existing"), "original\n");
    fs.writeFileSync(path.join(repo, "deleted"), "restore me\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "initial");
    const space = spaces.createSpace({ title: "Customs", boundRepoPath: repo });
    const info = workspace.resolveContext(space.id);
    expect(info).toMatchObject({ mode: "isolated_copy", strategy: "git_worktree", baseRef: git(repo, "rev-parse", "HEAD") });
    fs.writeFileSync(path.join(info.workDir, "existing"), "changed\n");
    fs.unlinkSync(path.join(info.workDir, "deleted"));
    fs.writeFileSync(path.join(info.workDir, "new file"), "untracked\n");
    expect(git(repo, "status", "--porcelain")).toBe("");

    const tool = tools.find((handler) => handler.descriptor.name === "sandbox_propose_diff")!;
    const ctx = session(space.id);
    const proposal = (await tool.execute({ summary: "Update fixture" }, ctx)).output as { deliveryId: string; diffPreview: string };
    expect(workspace.getDelivery(proposal.deliveryId)).toMatchObject({ sessionId: ctx.sessionId, status: "pending",
      changedFiles: ["deleted", "existing", "new file"] });
    expect(proposal.diffPreview).toContain("-original\n+changed");
    expect(proposal.diffPreview).toContain("deleted file mode");
    expect(proposal.diffPreview).toContain("+untracked");

    db.raw.query("UPDATE sandbox_deliveries SET changed_files_json=? WHERE id=?")
      .run(JSON.stringify(["existing", ".git/hooks/not-allowed"]), proposal.deliveryId);
    expect(() => workspace.applyDelivery(proposal.deliveryId)).toThrow(/Unsafe sandbox path/);
    expect(workspace.getDelivery(proposal.deliveryId)?.status).toBe("failed");
    expect(git(repo, "status", "--porcelain")).toBe("");

    const legitimate = workspace.proposeDelivery(space.id);
    const applied = workspace.applyDelivery(legitimate.id);
    expect(applied.status).toBe("applied");
    expect(fs.readFileSync(path.join(applied.appliedBackupPath!, "existing"), "utf8")).toBe("original\n");
    expect(fs.readFileSync(path.join(applied.appliedBackupPath!, "deleted"), "utf8")).toBe("restore me\n");
    expect(fs.readFileSync(path.join(repo, "existing"), "utf8")).toBe("changed\n");
    expect(fs.existsSync(path.join(repo, "deleted"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "new file"), "utf8")).toBe("untracked\n");
    const discarded = workspace.proposeDelivery(space.id);
    expect(workspace.discardDelivery(discarded.id, { resetSandbox: true }).status).toBe("discarded");
    expect(workspace.computeDiff(space.id)).toMatchObject({ hasChanges: false, changedFiles: [] });
    expect(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  });

  test("directory copy rejects drift, unsafe target paths, and protected roots", () => {
    const { db, spaces, workspace, repo, root } = fixture();
    expect(() => new SandboxWorkspaceManager({ db, spaces, sandboxRoot: path.join(db.dataDir, "sandbox") })).toThrow(/protected/);
    const file = path.join(repo, "sample");
    fs.writeFileSync(file, "original\n");
    fs.mkdirSync(path.join(repo, "node_modules"));
    const space = spaces.createSpace({ title: "Plain", boundRepoPath: repo });
    const { workDir, strategy } = workspace.resolveContext(space.id);
    expect(strategy).toBe("directory_copy");
    expect(fs.existsSync(path.join(workDir, "node_modules"))).toBe(false);
    expect(git(workDir, "log", "-1", "--format=%s")).toBe("sandbox baseline");
    fs.writeFileSync(path.join(workDir, "sample"), "approved\n");
    const stale = workspace.proposeDelivery(space.id);
    fs.writeFileSync(path.join(workDir, "sample"), "drift\n");
    expect(() => workspace.applyDelivery(stale.id)).toThrow(/no longer match/);
    expect(fs.readFileSync(file, "utf8")).toBe("original\n");

    const unsafe = workspace.proposeDelivery(space.id);
    const external = path.join(root, "outside");
    fs.writeFileSync(external, "safe");
    fs.unlinkSync(file);
    fs.symlinkSync(external, file);
    expect(() => workspace.applyDelivery(unsafe.id)).toThrow(/Unsafe sandbox path/);
    expect(fs.readFileSync(external, "utf8")).toBe("safe");
  });

  test("existing autonomy JSON gains the new defaults and settings reject invalid values", () => {
    const { db } = fixture();
    const autonomy = new AutonomyManager(db);
    const { workerHarnessMode, sandboxMeterEnabled, ...previous } = autonomy.getSettings();
    db.setState("autonomy_v021", JSON.stringify(previous));
    expect(autonomy.getSettings()).toEqual({ ...previous, workerHarnessMode, sandboxMeterEnabled });
    expect(() => autonomy.updateSettings({ workerHarnessMode: "invalid" as never })).toThrow(/harness mode/);
    expect(() => autonomy.updateSettings({ sandboxMeterEnabled: "true" as never })).toThrow(/sandboxMeterEnabled/);
  });

  test("repository copies exclude nested production data and the default sandbox root", () => {
    const repo = tempDir(), dataDir = path.join(repo, "data", "assistant");
    const db = new KernelDatabase({ dataDir, migrationsDir });
    cleanups.push(() => db.close());
    const spaces = new SpaceStore(db);
    const workspace = new SandboxWorkspaceManager({ db, spaces });
    const space = spaces.createSpace({ title: "Root repository", boundRepoPath: repo });
    fs.writeFileSync(path.join(repo, "readme"), "root repository\n");
    const { workDir } = workspace.resolveContext(space.id);
    expect(fs.readFileSync(path.join(workDir, "readme"), "utf8")).toBe("root repository\n");
    expect(fs.readdirSync(path.join(workDir, "data"))).toEqual([]);
    fs.mkdirSync(path.join(workDir, "data", "assistant-sandboxes"));
    fs.writeFileSync(path.join(workDir, "data", "assistant-sandboxes", "blocked"), "unsafe delivery");
    const delivery = workspace.proposeDelivery(space.id);
    expect(() => workspace.applyDelivery(delivery.id)).toThrow(/touches the sandbox root/);
    expect(workspace.getDelivery(delivery.id)?.status).toBe("failed");
  });

  test("runtime splits roles and modes, meters tool steps, and builds command FactCards", async () => {
    const requests: ModelProviderRequest[] = [];
    let callBash = false;
    const provider: ModelProvider = { name: "capture", model: "test", isMock: true,
      async *stream(request) {
        requests.push(request);
        const isFirst = currentTurnToolOutputs(request.items).length === 0;
        yield { type: "completed", text: callBash && isFirst ? "" : "done",
          usage: { inputTokens: 40, cachedTokens: 10, outputTokens: 5, estimatedCostUsd: 0 },
          toolCalls: callBash && isFirst ? [{ name: "sandbox_bash", callId: "shell",
            argumentsJson: JSON.stringify({ command: "printf ok" }) }] : undefined };
      },
    };
    const app = boot(tempDir(), provider);
    let executions = 0;
    app.sandbox.probe = async () => ({ passed: true, nestedSandboxBlocked: false, checks: {} as never });
    app.sandbox.run = async () => { executions++; return { stdout: "ok", stderr: "", exitCode: 0, timedOut: false }; };
    const send = (kind: "bot" | "work") => app.runtime.sendMessage({
      sessionId: app.db.createSession({ kind }).id, content: "Run task",
    }).completion;
    const names = (request: ModelProviderRequest) => request.tools?.map((tool) => tool.name) ?? [];
    const sandboxNames = (request: ModelProviderRequest) => names(request).filter((name) => name.startsWith("sandbox_")).sort();

    callBash = true;
    await send("bot");
    expect(sandboxNames(requests[0]!)).toEqual([]);
    expect(names(requests[0]!).some((name) => name.startsWith("coding_"))).toBe(false);
    expect(names(requests[0]!)).not.toContain("workspace_write");
    expect(names(requests[0]!)).toContain("work_session");
    expect(executions).toBe(0);
    expect(requests[1]!.items?.at(-1)).toMatchObject({ output: "Tool unavailable in this session harness." });

    requests.length = 0;
    const turn = await send("work");
    expect(sandboxNames(requests[0]!)).toEqual(["sandbox_bash", "sandbox_edit", "sandbox_propose_diff", "sandbox_read"]);
    expect(names(requests[0]!)).not.toContain("coding_write");
    expect(names(requests[0]!)).toContain("workspace_write");
    expect(names(requests[0]!)).not.toContain("identity_write");
    expect(requests[0]!.instructions).toContain("[SANDBOX RUNTIME]");
    expect(requests[0]!.instructions).toContain("balanced_sandbox");
    expect(requests[1]!.items?.at(-1)).toMatchObject({ output: expect.stringContaining("[meter] step 1/36 | in 40 (cached 25%) out 5") });
    expect(turn.factCard?.items[0]?.detail).toMatch(/^\$ printf ok · exit 0 · \d+\.\ds$/);

    requests.length = 0;
    app.autonomy.updateSettings({ workerHarnessMode: "pure_freehand", sandboxMeterEnabled: false });
    await send("work");
    expect(sandboxNames(requests[0]!)).toEqual(["sandbox_bash", "sandbox_propose_diff"]);
    expect(requests[1]!.items?.at(-1)).toMatchObject({ output: expect.not.stringContaining("[meter]") });

    callBash = false;
    app.autonomy.updateSettings({ workerHarnessMode: "legacy_tools" });
    await send("work");
    expect(sandboxNames(requests.at(-1)!)).toEqual([]);
    expect(names(requests.at(-1)!)).toContain("coding_read");
    expect(names(requests.at(-1)!)).toContain("workspace_write");
    expect(requests.at(-1)!.instructions).not.toContain("[SANDBOX RUNTIME]");
    expect(app.toolGateway.listDescriptors(false).map((tool) => tool.name)).toContain("coding_write");
  });

  test("HTTP exposes settings, Space modes and the complete delivery lifecycle", async () => {
    const root = tempDir(), app = boot(root);
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, "sample"), "before\n");
    const request = async (route: string, method = "GET", body?: object, expected = 200) => {
      const res = await fetch(app.server.url + route, { method,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const payload = await res.json();
      expect({ status: res.status, error: payload.error }).toEqual({ status: expected, error: expected >= 400 ? expect.any(String) : undefined });
      return payload;
    };
    expect(await request("/api/sandbox/status")).toEqual({ backend: "seatbelt", availableBackends: ["seatbelt"], probe: null,
      workerHarnessMode: "balanced_sandbox", sandboxMeterEnabled: true });
    const { settings } = await request("/api/settings/autonomy", "PUT", { workerHarnessMode: "pure_freehand", sandboxMeterEnabled: false });
    expect(settings).toMatchObject({ workerHarnessMode: "pure_freehand", sandboxMeterEnabled: false });
    await request("/api/settings/autonomy", "PUT", { workerHarnessMode: "invalid" }, 400);
    const { space } = await request("/api/spaces", "POST", { title: "API", boundRepoPath: repo, sandboxMode: "read_only" }, 201);
    const spaceRoute = `/api/spaces/${space.id}`, sandboxRoute = spaceRoute + "/sandbox";
    expect(space.sandboxMode).toBe("read_only");
    expect((await request(sandboxRoute)).info.mode).toBe("read_only");
    await request(spaceRoute, "PATCH", { sandboxMode: "isolated_copy" });
    const { info } = await request(sandboxRoute);
    expect(info).toMatchObject({ mode: "isolated_copy", strategy: "directory_copy" });
    await request(sandboxRoute + "/propose", "POST", {}, 400);
    fs.writeFileSync(path.join(info.workDir, "sample"), "after\n");
    const { delivery } = await request(sandboxRoute + "/propose", "POST", { summary: "API delivery" }, 201);
    const route = `/api/sandbox/deliveries/${delivery.id}`;
    expect(await request(`/api/sandbox/deliveries?status=pending&spaceId=${space.id}`)).toEqual({ deliveries: [delivery] });
    expect(await request("/api/status")).toMatchObject({ pendingDeliveriesCount: 1,
      sandbox: { backend: "seatbelt", probePassed: null, workerHarnessMode: "pure_freehand" } });
    expect((await request(route + "/apply", "POST")).delivery.status).toBe("applied");
    await request(route + "/apply", "POST", undefined, 409);
    expect(fs.readFileSync(path.join(repo, "sample"), "utf8")).toBe("after\n");

    const pending = await request(sandboxRoute + "/propose", "POST", {}, 201);
    const discarded = await request(`/api/sandbox/deliveries/${pending.delivery.id}/discard`, "POST", { resetSandbox: true });
    expect(discarded.delivery.status).toBe("discarded");
    expect((await request(sandboxRoute + "/reset", "POST")).info.mode).toBe("isolated_copy");
    expect((await request(sandboxRoute)).diff).toMatchObject({ hasChanges: false, canDeliver: true });
  });
});
