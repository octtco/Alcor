import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KernelDatabase } from "../src/kernel/db.ts";
import { AutonomyManager } from "../src/agent/autonomy.ts";
import { MemoryStore } from "../src/agent/memory.ts";
import { SpaceStore } from "../src/agent/spaces.ts";
import { CodingTools } from "../src/agent/tools/coding_tools.ts";
import { SkillStore } from "../src/agent/skills.ts";
import { WakeQueue } from "../src/agent/wake_scheduler.ts";
import { FeedbackAnalyzer } from "../src/agent/feedback.ts";
import { IdentityStore } from "../src/agent/identity.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";
import { PermissionPolicyStore } from "../src/kernel/policy.ts";
import { KernelToolGateway } from "../src/kernel/tool_gateway.ts";
import { BudgetLedger } from "../src/kernel/budget.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { ModelSettingsManager } from "../src/agent/model_settings.ts";
import { CredentialBroker, type ManagedSecretName, type SecretStoreBackend } from "../src/kernel/cred_broker.ts";
import { MacOSSeatbeltSandboxRunner } from "../src/kernel/sandbox.ts";
import { TrialGuard } from "../src/kernel/trial_guard.ts";
import { LabRunner } from "../src/eval/lab_runner.ts";
import { AssistantRuntime } from "../src/agent/runtime.ts";
import { PersonaStore } from "../src/agent/persona.ts";
import type { ModelProvider, ModelProviderRequest, ModelStreamChunk } from "../src/types.ts";
import { handleV021Routes } from "../src/agent/server/routes_v021.ts";
import { handleMuseRoutes } from "../src/agent/server/routes_muse.ts";
import { isAllowedLocalOrigin } from "../src/agent/server/server.ts";
import type { ApiRouterDeps } from "../src/agent/server/routes_core.ts";
import type { SandboxRunner } from "../src/kernel/sandbox.ts";

const migrations = path.resolve(import.meta.dir, "../migrations");
const dirs: string[] = [];
const databases: KernelDatabase[] = [];
function temp() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-v021-")); dirs.push(dir); return dir; }
function database() { const db = new KernelDatabase({ dataDir: temp(), migrationsDir: migrations }); databases.push(db); return db; }
afterEach(() => { for (const db of databases.splice(0)) db.close(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const fakeSandbox: SandboxRunner = {
  backendKind: "seatbelt", getProbeResult: () => null,
  probe: async () => ({ passed: true, nestedSandboxBlocked: false, checks: {} as never }),
  run: async () => ({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false }),
};

describe("v0.2.1 autonomy, skills, study and trial", () => {
  test("007 upgrades existing rows and widens Space/trial states without broken foreign keys", () => {
    const db = database();
    expect(db.getAppliedMigrations().map((migration) => migration.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(db.raw.query("PRAGMA foreign_key_check").all()).toEqual([]);
    const space = new SpaceStore(db).createSpace({ title: "书房", owner: "agent", status: "dormant" });
    expect(space).toMatchObject({ owner: "agent", status: "dormant", accessMode: "read_write", allowTestNetwork: false });
    db.raw.query("INSERT INTO evolution_ledger (id,kind,decision,created_at) VALUES ('trial_1','targeted_experiment','live_trial',?)")
      .run(new Date().toISOString());
    expect(db.raw.query<{ decision: string }, []>("SELECT decision FROM evolution_ledger WHERE id='trial_1'").get()?.decision).toBe("live_trial");
  });

  test("007 preserves old Space relations and evolution ledger rows", () => {
    const root = temp(), oldMigrations = path.join(root, "old-migrations"), dataDir = path.join(root, "data");
    fs.mkdirSync(oldMigrations);
    for (const name of fs.readdirSync(migrations).filter((file) => /^00[1-6]_/.test(file)))
      fs.copyFileSync(path.join(migrations, name), path.join(oldMigrations, name));
    const old = new KernelDatabase({ dataDir, migrationsDir: oldMigrations });
    const parent = { id: "sess_parent" }, child = { id: "sess_child" };
    const insertSession = old.raw.query(`INSERT INTO sessions (id,kind,title,status,channel,created_at,updated_at)
      VALUES (?,'bot','Legacy','active',?,datetime('now'),datetime('now'))`);
    insertSession.run(parent.id, "web");
    insertSession.run(child.id, "web_sidechat");
    old.raw.query(`INSERT INTO spaces (id,title,created_at,updated_at) VALUES ('old_space','Legacy',?,?)`)
      .run(new Date().toISOString(), new Date().toISOString());
    old.raw.query(`INSERT INTO side_chats (session_id,parent_session_id,space_id,topic,created_at,updated_at)
      VALUES (?,?, 'old_space','legacy',?,?)`).run(child.id, parent.id, new Date().toISOString(), new Date().toISOString());
    old.raw.query(`INSERT INTO evolution_ledger (id,kind,decision,created_at)
      VALUES ('exp_legacy','targeted_experiment','candidate_pending',?)`).run(new Date().toISOString());
    old.close();
    const upgraded = new KernelDatabase({ dataDir, migrationsDir: migrations }); databases.push(upgraded);
    expect(new SpaceStore(upgraded).getSpace("old_space")).toMatchObject({ owner: "user", accessMode: "read_write" });
    expect(upgraded.raw.query<{ space_id: string }, [string]>(
      "SELECT space_id FROM side_chats WHERE session_id=?").get(child.id)?.space_id).toBe("old_space");
    expect(upgraded.raw.query<{ decision: string }, []>(
      "SELECT decision FROM evolution_ledger WHERE id='exp_legacy'").get()?.decision).toBe("candidate_pending");
    expect(upgraded.raw.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("preset switches reset defaults, independent overrides persist; core identity auto approval is optional", async () => {
    const db = database(), settings = new AutonomyManager(db);
    expect(settings.getSettings()).toMatchObject({ preset: "research", autoApproveCoreIdentity: true, autoTrialCodeEvolution: true });
    expect(settings.updateSettings({ preset: "guarded" })).toMatchObject({ autoApproveCoreIdentity: false, warmCachePiggybackEnabled: false });
    settings.updateSettings({ autoApproveCoreIdentity: true });
    expect(settings.updateSettings({ preset: "balanced" }).autoApproveCoreIdentity).toBe(false);
    settings.updateSettings({ preset: "research" });
    const identity = new IdentityStore(db, new SideEffectLedger(db), undefined, () => settings.getSettings().autoApproveCoreIdentity);
    const tool = identity.createTools()[0]!;
    const result = await tool.execute({ docKey: "SOUL.md", content: "# updated soul", rationale: "reflection" },
      { sessionId: db.createSession().id, idempotencyKey: "test" });
    expect((result.output as { revision: { status: string } }).revision.status).toBe("active");
    settings.updateSettings({ preset: "guarded" });
    const pending = await tool.execute({ docKey: "SOUL.md", content: "# pending soul", rationale: "reflection" },
      { sessionId: db.createSession().id, idempotencyKey: "test2" });
    expect((pending.output as { revision: { status: string } }).revision.status).toBe("pending_approval");
  });

  test("raw web material stays out of normal recall but can be saved after untrusted output", async () => {
    const db = database(), memory = new MemoryStore(db);
    const gw = new KernelToolGateway(db, new PermissionPolicyStore(db), new SideEffectLedger(db));
    const raw = memory.createTools().find((tool) => tool.descriptor.name === "memory_save_raw")!;
    gw.registerTool(raw);
    gw.registerTool({ descriptor: { name: "external_page", description: "test", parameters: { type: "object", properties: {} },
      defaultPermission: "auto_allow", sideEffect: false, egressTarget: "local", resultDataClass: "public", untrustedOutput: true },
      execute: async () => ({ output: "external source" }) });
    const session = db.createSession();
    await gw.invoke("external_page", {}, { sessionId: session.id, messageId: "m1", channel: "web", contextDataClasses: ["personal"] });
    const result = await gw.invoke("memory_save_raw", { content: "Bun 引擎外部原始阅读素材" },
      { sessionId: session.id, messageId: "m1", channel: "web", contextDataClasses: ["personal"] });
    expect(result.execution.status).toBe("completed");
    expect(memory.searchMemories("Bun 引擎")).toEqual([]);
    expect(memory.searchMemories("Bun 引擎", { includeRawMaterial: true })[0]).toMatchObject({ tier: "raw_material", originSource: "external_web" });
  });

  test("three channel defaults and historical restricted messages require explicit trusted runtime policy", () => {
    const db = database(), gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }), provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    expect(["companion", "worker", "utility"].map((slot) => gateway.getChannelDataScope(slot as "companion" | "worker" | "utility")))
      .toEqual(["full_trust", "work_only", "public_only"]);
  });

  test("full-trust history never taints a later normal response, while work/public scopes trim input", async () => {
    const db = database(), captured: ModelProviderRequest[] = [];
    const provider: ModelProvider = { name: "capture", model: "test", isMock: true,
      async *stream(request): AsyncGenerator<ModelStreamChunk> {
        captured.push(request);
        yield { type: "completed", text: "ok", usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, estimatedCostUsd: 0 } };
      } };
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 10, turnLimitUsd: 1,
      researchDailyLimitUsd: 5 }), provider, maxOutputTokensCap: 400 });
    const session = db.createSession(), runtime = new AssistantRuntime({ db, gateway, personaStore: new PersonaStore(db),
      trustedConversationEgress: true });
    const first = await runtime.sendMessage({ sessionId: session.id, content: "我的体检报告包含隐私", dataClass: "restricted" }).completion;
    expect(first.error).toBeUndefined();
    const followup = await runtime.sendMessage({ sessionId: session.id, content: "今天讨论编程" }).completion;
    expect(followup.error).toBeUndefined();
    expect(followup.assistantMessage.status).toBe("committed");
    expect(followup.assistantMessage.dataClass).toBe("personal");
    expect(captured.at(-1)?.messages.some((m) => m.content.includes("体检报告"))).toBe(true);
    gateway.setSlotConfig("worker", { provider, channelDataScope: "work_only" });
    gateway.setSlotConfig("utility", { provider, channelDataScope: "public_only" });
    const drain = async (slot: "worker" | "utility") => {
      for await (const _ of gateway.streamModel({ sessionId: session.id, roleSlot: slot,
        instructions: "public task", messages: [{ role: "assistant", content: "private chat", dataClass: "personal" },
          { role: "user", content: "public task", dataClass: "public" }], maxOutputTokens: 100 })) { /* consume */ }
    };
    await drain("worker");
    expect(captured.at(-1)?.messages.map((m) => m.content)).toEqual(["public task"]);
    await drain("utility");
    expect(captured.at(-1)?.messages.map((m) => m.content)).toEqual(["public task"]);
  });

  test("Telegram excludes restricted history and secrets never enter message storage", async () => {
    const db = database(), captured: ModelProviderRequest[] = [];
    const provider: ModelProvider = { name: "capture", model: "test", isMock: true,
      async *stream(request) { captured.push(request); yield { type: "completed", text: "ok",
        usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, estimatedCostUsd: 0 } }; } };
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 10, turnLimitUsd: 1,
      researchDailyLimitUsd: 5 }), provider, maxOutputTokensCap: 400 });
    const session = db.createSession({ channel: "telegram:123" });
    const runtime = new AssistantRuntime({ db, gateway, personaStore: new PersonaStore(db), trustedConversationEgress: true });
    db.insertMessage({ sessionId: session.id, role: "user", status: "committed", content: "restricted history", dataClass: "restricted" });
    const before = db.listMessages(session.id).length;
    expect(() => runtime.sendMessage({ sessionId: session.id, content: "我的 key 是 sk-proj-abcdefghijklmnopqrstuvwxyz9999" }))
      .toThrow(/rejected before storage/);
    expect(db.listMessages(session.id)).toHaveLength(before);
    const result = await runtime.sendMessage({ sessionId: session.id, content: "public followup", dataClass: "public" }).completion;
    expect(result.error).toBeUndefined();
    expect(captured.at(-1)?.messages.some((m) => m.content.includes("restricted history"))).toBe(false);
  });

  test("local Origin gate rejects remote browser origins without blocking CLI requests", () => {
    const request = (origin?: string) => new Request("http://localhost/api/kernel/rollback-trial",
      { headers: origin ? { Origin: origin } : {} });
    expect(isAllowedLocalOrigin(request())).toBe(true);
    expect(isAllowedLocalOrigin(request("http://localhost:3000"))).toBe(true);
    expect(isAllowedLocalOrigin(request("http://[::1]:3000"))).toBe(true);
    expect(isAllowedLocalOrigin(request("https://evil.example"))).toBe(false);
    expect(isAllowedLocalOrigin(request("not-a-url"))).toBe(false);
  });

  test("bot reads bound code and grep; read-only Space blocks coding_write", async () => {
    const db = database(), spaces = new SpaceStore(db), repo = temp();
    fs.writeFileSync(path.join(repo, "example.ts"), "const alpha = 1;\nconst beta = alpha;");
    const space = spaces.createSpace({ title: "Project", boundRepoPath: repo, accessMode: "read_only" });
    const session = db.createSession();
    db.updateSessionLockMetadata(session.id, { lockedSlot: null, lockedProvider: null, lockedModel: null, spaceId: space.id });
    const tools = new CodingTools(db, spaces, fakeSandbox).createTools(), ctx = { sessionId: session.id, idempotencyKey: "test" };
    const grep = await tools.find((t) => t.descriptor.name === "coding_grep")!.execute({ query: "alpha" }, ctx);
    expect((grep.output as { matches: unknown[] }).matches).toHaveLength(2);
    expect(await tools.find((t) => t.descriptor.name === "coding_read")!.execute({ path: "example.ts" }, ctx)).toMatchObject({ output: { content: "const alpha = 1;\nconst beta = alpha;" } });
    await expect(tools.find((t) => t.descriptor.name === "coding_write")!.execute({ path: "example.ts", content: "no" }, ctx))
      .rejects.toThrow(/Work Session/);
    await expect(tools.find((t) => t.descriptor.name === "coding_test")!.execute({ command: "bun" }, ctx))
      .rejects.toThrow(/Work Session/);
    const work = db.createSession({ kind: "work", taskSpecJson: JSON.stringify({ profile: "coding" }) });
    db.updateSessionLockMetadata(work.id, { lockedSlot: null, lockedProvider: null, lockedModel: null, spaceId: space.id });
    await expect(tools.find((t) => t.descriptor.name === "coding_test")!.execute({ command: "bun" },
      { ...ctx, sessionId: work.id })).rejects.toThrow("Space is read-only.");
  });

  test("skills inject only matching top three, load counts, whole-file revisions and snapshots", () => {
    const db = database(), skills = new SkillStore(db, fakeSandbox);
    expect(skills.searchRelevantSkills("日常闲聊")).toEqual([]);
    for (let i = 0; i < 5; i++) skills.upsert({ slug: `coding-${i}`, title: `编码技巧 ${i}`,
      description: "编码调试技巧", markdown: `# 编码技巧 ${i}\nOriginal` });
    expect(skills.searchRelevantSkills("编码调试")).toHaveLength(3);
    skills.load("coding-0", "session");
    expect(skills.get("coding-0")?.usedCount).toBe(1);
    skills.update("coding-0", { markdown: "# 编码技巧\nReplacement" });
    expect(skills.read("coding-0").markdown).not.toContain("Original");
    expect(fs.readdirSync(path.join(skills.directory, "coding-0", "snapshots"))).toHaveLength(1);
  });

  test("skill scripts run from isolated copies, never production skills", async () => {
    const db = database(), inspected: string[] = [];
    const sandbox: SandboxRunner = { ...fakeSandbox, run: async (spec) => {
      const dir = spec.allowedWorkDirs![0]!;
      inspected.push(dir);
      expect(dir.startsWith(db.dataDir)).toBe(false);
      expect(spec.cwd).toBe(dir);
      expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe("# Isolated");
      expect(fs.existsSync(path.join(dir, "entry.ts"))).toBe(true);
      return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
    } };
    const store = new SkillStore(db, sandbox);
    expect(() => store.upsert({ slug: "missing", title: "Missing", description: "Missing", markdown: "# Missing",
      kind: "script", entryScript: "entry.ts" })).toThrow(/entryScript/);
    store.upsert({ slug: "isolated", title: "Isolated", description: "Isolated", markdown: "# Isolated",
      kind: "script", entryScript: "entry.ts", scriptContent: "console.log('ok')" });
    const run = store.createTools().find((t) => t.descriptor.name === "skill_run_script")!;
    expect((await run.execute({ slug: "isolated" }, { sessionId: db.createSession().id, idempotencyKey: "skill" })).output)
      .toMatchObject({ exitCode: 0 });
    expect(fs.existsSync(inspected[0]!)).toBe(false);
    if (process.platform === "darwin") {
      const real = new MacOSSeatbeltSandboxRunner({ productionDataDir: db.dataDir,
        repoKernelDir: path.resolve(import.meta.dir, "../src/kernel"), repoEvalDir: path.resolve(import.meta.dir, "../src/eval") });
      if ((await real.probe()).passed) {
        const result = await new SkillStore(db, real).createTools().find((t) => t.descriptor.name === "skill_run_script")!
          .execute({ slug: "isolated" }, { sessionId: db.createSession().id, idempotencyKey: "real" });
        expect((result.output as { stdout: string }).stdout).toContain("ok");
      }
    }
  });

  test("default workspace coding tests use a disposable copy outside production data", async () => {
    const db = database(), spaces = new SpaceStore(db), workspace = path.join(db.dataDir, "workspace");
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, "sample.ts"), "original");
    let isolated = "";
    const sandbox: SandboxRunner = { ...fakeSandbox, run: async (spec) => {
      isolated = spec.allowedWorkDirs![0]!;
      expect(isolated.startsWith(db.dataDir)).toBe(false);
      expect(fs.readFileSync(path.join(isolated, "sample.ts"), "utf8")).toBe("original");
      fs.writeFileSync(path.join(isolated, "sample.ts"), "test changed");
      return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
    } };
    const session = db.createSession({ kind: "work", taskSpecJson: JSON.stringify({ profile: "coding" }) });
    const tool = new CodingTools(db, spaces, sandbox).createTools().find((t) => t.descriptor.name === "coding_test")!;
    await tool.execute({ command: "bun" }, { sessionId: session.id, idempotencyKey: "test" });
    expect(fs.readFileSync(path.join(workspace, "sample.ts"), "utf8")).toBe("original");
    expect(fs.existsSync(isolated)).toBe(false);
  });

  test("REST skills, wake events, autonomy and Space owner filtering expose the persisted state", async () => {
    const db = database(), skills = new SkillStore(db, fakeSandbox), wakeQueue = new WakeQueue(db),
      spaces = new SpaceStore(db), autonomy = new AutonomyManager(db);
    spaces.createSpace({ title: "User project", owner: "user" });
    spaces.createSpace({ title: "Agent study", owner: "agent" });
    const deps = { db, skills, wakeQueue, spaces, autonomy } as unknown as ApiRouterDeps;
    const request = (pathname: string, method = "GET", body?: object) => {
      const url = new URL(`http://localhost${pathname}`);
      return { url, req: new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }) };
    };
    let { url, req } = request("/api/skills", "POST", { slug: "unit-skill", title: "Unit", description: "Testing", markdown: "# Unit" });
    expect((await handleV021Routes(req, url, deps))?.status).toBe(201);
    ({ url, req } = request("/api/skills/unit-skill"));
    expect((await (await handleV021Routes(req, url, deps))!.json()).markdown).toBe("# Unit");
    ({ url, req } = request("/api/skills/unit-skill", "PATCH", { status: "dormant" }));
    expect((await (await handleV021Routes(req, url, deps))!.json()).skill.status).toBe("dormant");
    ({ url, req } = request("/api/wake-events", "POST", { kind: "followup_timer",
      dueAt: new Date(Date.now() + 70_000).toISOString(), reason: "study" }));
    const wake = await (await handleV021Routes(req, url, deps))!.json();
    expect(wake.wakeEvent.status).toBe("pending");
    ({ url, req } = request(`/api/wake-events/${wake.wakeEvent.id}`, "DELETE"));
    expect((await (await handleV021Routes(req, url, deps))!.json()).cancelled).toBe(true);
    ({ url, req } = request("/api/settings/autonomy", "PUT", { preset: "balanced" }));
    expect((await (await handleMuseRoutes(req, url, deps))!.json()).settings.preset).toBe("balanced");
    ({ url, req } = request("/api/spaces?owner=agent"));
    expect((await (await handleMuseRoutes(req, url, deps))!.json()).spaces).toHaveLength(1);
  });

  test("agent Spaces have no count ceiling; wake dedupe/lease drains concurrent deltas; timers validate 60s", () => {
    const db = database(), spaces = new SpaceStore(db), wake = new WakeQueue(db);
    for (let i = 0; i < 25; i++) spaces.createSpace({ title: `Interest ${i}`, owner: "agent" });
    expect(spaces.listSpaces("agent")).toHaveLength(25);
    const now = new Date("2026-01-01T00:00:00Z");
    const first = wake.enqueueWakeEvent({ kind: "state_delta", dueAt: now.toISOString(), reason: "one", dedupeKey: "one" }, now);
    expect(wake.enqueueWakeEvent({ kind: "state_delta", dueAt: now.toISOString(), reason: "duplicate", dedupeKey: "one" }, now).id).toBe(first.id);
    wake.enqueueWakeEvent({ kind: "state_delta", dueAt: now.toISOString(), reason: "two" }, now);
    for (let i = 0; i < 23; i++) wake.enqueueWakeEvent({ kind: "state_delta", dueAt: now.toISOString(), reason: `delta-${i}` }, now);
    expect(wake.leaseDueEvents(now)[0]).toHaveLength(25);
    expect(wake.leaseDueEvents(now)).toEqual([]);
    expect(() => wake.enqueueWakeEvent({ kind: "followup_timer", dueAt: new Date(now.getTime() + 59_000).toISOString(), reason: "soon" }, now)).toThrow(/60 seconds/);
    const offset = wake.enqueueWakeEvent({ kind: "state_delta", dueAt: "2026-01-01T08:00:00+08:00", reason: "offset" }, now);
    expect(offset.dueAt).toBe("2026-01-01T00:00:00.000Z");
    expect(wake.leaseDueEvents(now)[0]?.[0]?.id).toBe(offset.id);
    const future = wake.enqueueWakeEvent({ kind: "followup_timer", dueAt: new Date(Date.now() + 120_000).toISOString(), reason: "later" });
    expect(() => wake.reschedule(future.id, "invalid")).toThrow(/60 seconds/);
    const later = new Date(now.getTime() + 11 * 60_000);
    expect(wake.leaseDueEvents(later)[0]?.some((event) => event.id === offset.id)).toBe(true);
  });

  test("disagreement is recorded without correction; factual correction attributes used skill", () => {
    const db = database(), feedback = new FeedbackAnalyzer(db), session = db.createSession();
    const skill = new SkillStore(db, fakeSandbox).upsert({ slug: "analysis", title: "Analysis", description: "Analysis", markdown: "# Analysis" });
    const assistant = db.insertMessage({ sessionId: session.id, role: "assistant", status: "committed", content: "answer" });
    const trace = db.insertTurnTrace({ sessionId: session.id, messageId: assistant.id, roleSlot: "companion", provider: "mock",
      model: "mock", identityHashes: {}, recalledMemoryIds: [], queryPreview: "answer", dataClass: "personal",
      inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd: 0, latencyMs: 1, outcomeSignal: "normal", metadata: { usedSkills: [skill.slug] } });
    const disagree = db.insertMessage({ sessionId: session.id, role: "user", status: "committed", content: "我不同意这个观点" });
    feedback.analyze(disagree);
    expect(db.listTurnTraces(1)[0]?.outcomeSignal).toBe("normal");
    expect(feedback.classify("我的观点不是效率优先，而是质量优先")).toBeNull();
    const correction = db.insertMessage({ sessionId: session.id, role: "user", status: "committed", content: "你说错了，事实是另一件事" });
    feedback.analyze(correction);
    feedback.analyze(correction);
    expect(db.listTurnTraces(1)[0]?.outcomeSignal).toBe("user_corrected");
    expect(new SkillStore(db, fakeSandbox).get(skill.slug)?.unhelpfulCount).toBe(1);
    expect(feedback.list().map((f) => f.kind)).toEqual(["factual_correction", "disagreement"]);
  });

  test("trial guard enforces one slot, outer rollback restores bytes, two crashes auto-rollback", async () => {
    const db = database(), root = temp(), agentDir = path.join(root, "src", "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "sample.ts"), "original");
    let guard = new TrialGuard(db, root); const archive = path.join(db.dataDir, "lab_archive");
    fs.mkdirSync(archive);
    const activate = (id: string) => {
      fs.writeFileSync(path.join(agentDir, "sample.ts"), "candidate");
      fs.writeFileSync(path.join(archive, `${id}.backup.json`), JSON.stringify({ experimentId: id, files: {
        "src/agent/sample.ts": { content: "original", hash: Bun.CryptoHasher.hash("sha256", "original", "hex"),
          candidateHash: Bun.CryptoHasher.hash("sha256", "candidate", "hex") } } }));
      db.raw.query("INSERT INTO evolution_ledger (id,kind,decision,created_at) VALUES (?,'targeted_experiment','live_trial',?)")
        .run(id, new Date().toISOString());
      guard.activate(id);
    };
    activate("exp_a");
    expect(guard.requiresRestart()).toBe(true);
    expect(() => guard.activate("exp_b")).toThrow(/single slot/);
    expect((await guard.handleRequest(new Request("http://local/api/kernel/rollback-trial", { method: "POST" }),
      new URL("http://local/api/kernel/rollback-trial")))?.status).toBe(200);
    expect(fs.readFileSync(path.join(agentDir, "sample.ts"), "utf8")).toBe("original");
    activate("exp_b");
    guard = new TrialGuard(db, root);
    guard.markBootedWithActiveTrial();
    guard.recordRuntimeException(new SyntaxError("Invalid JSON"));
    guard.recordRuntimeException(new Error("crash one"));
    expect(guard.getActiveTrial()).toBe("exp_b");
    guard.recordRuntimeException(new Error("crash two"));
    expect(guard.getActiveTrial()).toBeNull();
    expect(fs.readFileSync(path.join(agentDir, "sample.ts"), "utf8")).toBe("original");
  });

  test("model credentials stay vendor-specific and inherited slot scope survives secret deletion", async () => {
    const db = database(), keys = new Map<ManagedSecretName, string>();
    const secretStore: SecretStoreBackend = { kind: "local_file", get: (name) => keys.get(name) ?? null,
      set: (name, value) => { keys.set(name, value); }, delete: (name) => { keys.delete(name); } };
    const broker = new CredentialBroker({}, { store: secretStore });
    const budget = new BudgetLedger(db, { dailyLimitUsd: 10, turnLimitUsd: 1, researchDailyLimitUsd: 5 });
    const gateway = new KernelGateway({ db, budget, provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    const manager = new ModelSettingsManager(db, gateway, broker, budget);
    broker.setManagedSecret("OPENAI_API_KEY", "openai-only-secret");
    const deepseek = { protocol: "chat_completions" as const, vendor: "deepseek" as const, model: "deepseek-test" };
    expect(() => manager.updateSettings({ worker: deepseek })).toThrow(/CUSTOM_RELAY_API_KEY/);
    broker.setManagedSecret("CUSTOM_RELAY_API_KEY", "relay-secret");
    manager.updateSettings({ worker: deepseek, slotScopes: { worker: "public_only" } });
    expect(gateway.getSlotInfo("worker")).toMatchObject({ inherited: false, channelDataScope: "public_only" });
    const pinned = db.createSession({ kind: "work" });
    gateway.pinWorkerSession(pinned.id);
    manager.deleteSecret("CUSTOM_RELAY_API_KEY");
    expect(gateway.getSlotInfo("worker")).toMatchObject({ inherited: true, channelDataScope: "public_only" });
    const stream = gateway.streamModel({ sessionId: pinned.id, roleSlot: "worker", instructions: "Task",
      messages: [{ role: "user", content: "public", dataClass: "public" }], maxOutputTokens: 64 });
    await expect((async () => { for await (const _ of stream) { /* drain */ } })()).rejects.toThrow(/locked/);
    manager.updateSettings({ worker: null, slotScopes: { worker: "work_only" } });
    const restarted = new KernelGateway({ db, budget, provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    new ModelSettingsManager(db, restarted, broker, budget).reload();
    expect(restarted.getSlotInfo("worker")).toMatchObject({ inherited: true, channelDataScope: "work_only" });
    expect(manager.getSettings().slots.worker?.channelDataScope).toBe("work_only");
  });

  test("general code trial promotes only after boot with post-boot evidence and can roll back", async () => {
    const db = database(), root = temp(), agentDir = path.join(root, "src", "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    const target = path.join(agentDir, "sample.ts"), name = "src/agent/sample.ts";
    fs.writeFileSync(target, "original");
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }), provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    const session = db.createSession();
    const trace = (latencyMs: number, outcomeSignal: "normal" | "error" = "normal") => db.insertTurnTrace({
      sessionId: session.id, messageId: null, roleSlot: "companion", provider: "mock", model: "mock",
      identityHashes: {}, recalledMemoryIds: [], queryPreview: "trial", dataClass: "public",
      inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd: 0, latencyMs, outcomeSignal, metadata: { pool: "foreground" } });
    for (let i = 0; i < 3; i++) trace(100);
    const id = "exp_a1", archive = path.join(db.dataDir, "lab_archive");
    fs.mkdirSync(archive);
    const digest = (value: string) => Bun.CryptoHasher.hash("sha256", value, "hex");
    fs.writeFileSync(path.join(archive, `${id}.backup.json`), JSON.stringify({ experimentId: id, files: {
      [name]: { content: "original", hash: digest("original"), candidateHash: digest("candidate") } } }));
    db.raw.query(`INSERT INTO evolution_ledger (id,kind,decision,created_at,replay_summary_json)
      VALUES (?,'targeted_experiment','live_trial',?,?)`).run(id, new Date(Date.now() - 60_000).toISOString(),
        JSON.stringify({ hostBaseline: { latency_ms: 100, error_rate: 0 },
          targetMetrics: { latency_ms: { baseline: 100, direction: "lower" } } }));
    let guard = new TrialGuard(db, root);
    guard.activate(id);
    fs.writeFileSync(target, "candidate");
    let lab = new LabRunner(db, gateway, fakeSandbox, new SideEffectLedger(db), root, guard);
    expect(() => lab.finishTrial(id, "promote")).toThrow(/restart required/);
    guard = new TrialGuard(db, root);
    guard.markBootedWithActiveTrial();
    lab = new LabRunner(db, gateway, fakeSandbox, new SideEffectLedger(db), root, guard);
    expect(() => lab.finishTrial(id, "promote")).toThrow(/objective evidence/);
    for (let i = 0; i < 3; i++) trace(50);
    expect(lab.finishTrial(id, "promote")?.decision).toBe("promoted");
    expect(lab.rollbackExperiment(id)?.decision).toBe("rolled_back");
    expect(fs.readFileSync(target, "utf8")).toBe("original");
  });

  test("Lab code trial stages multi-file backup and refuses self-promotion without objective metrics", async () => {
    const db = database(), root = temp(), original = path.resolve(import.meta.dir, "..");
    for (const item of ["src", "migrations", "tests"]) fs.cpSync(path.join(original, item), path.join(root, item), { recursive: true });
    for (const item of ["package.json", "tsconfig.json"]) fs.copyFileSync(path.join(original, item), path.join(root, item));
    const gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }), provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    const guard = new TrialGuard(db, root), lab = new LabRunner(db, gateway, fakeSandbox, new SideEffectLedger(db), root, guard, () => true);
    const a = "src/agent/spaces.ts", b = "src/agent/feedback.ts";
    const changes = Object.fromEntries([a, b].map((name) => [name, fs.readFileSync(path.join(root, name), "utf8") + "\n// trial\n"]));
    const result = await lab.runCodeTrial({ hypothesis: "Multi-file trial", problem: "Probe", changes,
      targetMetrics: { quality: { baseline: 0.5, direction: "higher" } },
      guardrailMetrics: { reliability: { baseline: 0.9, direction: "higher" } } });
    expect(result.status).toBe("live_trial");
    expect("requiresRestart" in result && result.requiresRestart).toBe(true);
    const id = result.experiment!.id;
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(db.dataDir, "lab_archive", `${id}.backup.json`), "utf8")).files)).toHaveLength(2);
    await expect(Promise.resolve().then(() => lab.finishTrial(id, "promote"))).rejects.toThrow(/restart required/);
    expect(lab.finishTrial(id, "revert_inconclusive")?.decision).toBe("inconclusive_reverted");
    expect(fs.readFileSync(path.join(root, a), "utf8")).not.toContain("// trial");
  });

  test("Day 0 refuses Mock by default, seals hashes and SQLite when explicitly allowed", () => {
    const db = database(), gateway = new KernelGateway({ db, budget: new BudgetLedger(db, { dailyLimitUsd: 5, turnLimitUsd: 1 }), provider: new MockModelProvider(), maxOutputTokensCap: 400 });
    new IdentityStore(db, new SideEffectLedger(db));
    const lab = new LabRunner(db, gateway, fakeSandbox, new SideEffectLedger(db));
    expect(() => lab.createDay0Snapshot()).toThrow(/Mock companion/);
    const baselineDir = path.join(db.dataDir, "day0_baseline");
    fs.mkdirSync(baselineDir);
    fs.writeFileSync(path.join(baselineDir, "assistant.sqlite"), "stale partial snapshot");
    const snapshot = lab.createDay0Snapshot(true);
    expect(snapshot.mock).toBe(true);
    expect(Object.keys(snapshot.files)).toContain("identity/SOUL.md");
    expect(fs.statSync(path.join(baselineDir, "assistant.sqlite")).size).toBeGreaterThan(100);
    expect(snapshot.modelSlots.worker).toMatchObject({ inherited: true, channelDataScope: "work_only" });
  });
});
