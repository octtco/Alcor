import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eventBotId } from "../src/agent/server/bot_scope.ts";
import { handleApiRequest } from "../src/agent/server/routes.ts";
import { loadConfig } from "../src/config.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { bootstrapAssistant } from "../src/main.ts";
import { DEFAULT_BOT_ID, type ModelProvider, type ModelProviderRequest, type RuntimeEvent } from "../src/types.ts";

const migrationsDir = path.resolve(import.meta.dir, "../migrations");
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-stage4-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(dataDir = tempDir()) {
  const requests: ModelProviderRequest[] = [];
  const provider: ModelProvider = {
    name: "isolation-mock", model: "isolation", isMock: true,
    async *stream(request) {
      requests.push(request);
      const text = request.messages.at(-1)?.content.includes("自主探索") ? '{"decision":"silent"}' : "收到。";
      yield { type: "completed", text, usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 3, estimatedCostUsd: 0 } };
    },
  };
  const app = bootstrapAssistant({ ...loadConfig([], {}), dataDir, migrationsDir, providerMode: "mock" }, {
    provider, disableHttpServer: true, disableBackgroundTimers: true, sandboxRoot: tempDir(),
    env: { ASSISTANT_PIM_BACKEND: "memory" },
    secretStore: { kind: "local_file", get: () => null, set() {}, delete() {} },
  });
  cleanups.push(app.shutdown);
  const request = async (route: string, method = "GET", body?: object, botId?: string, status = 200) => {
    const url = new URL(route, "http://localhost");
    const headers = new Headers({ "content-type": "application/json" });
    if (botId) headers.set("x-bot-id", botId);
    const response = await handleApiRequest(new Request(url, { method, headers, body: body && JSON.stringify(body) }), url, app.apiDeps);
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data;
  };
  return { app, request, requests };
}

function pendingDelivery(db: KernelDatabase, id: string, spaceId: string) {
  db.raw.query(`INSERT INTO sandbox_deliveries
    (id, space_id, sandbox_dir, target_repo_path, strategy, diff_text, changed_files_json, created_at)
    VALUES (?, ?, '/sandbox', '/repo', 'directory_copy', 'sample diff', '["README.md"]', datetime('now'))`).run(id, spaceId);
}

describe("Stage 4 multi-bot isolation", () => {
  for (const oldVersion of [7, 11]) {
    test(`migration 012 preserves v${oldVersion} data, FTS, disk assets, and foreign keys`, () => {
      const dataDir = tempDir(), oldMigrations = tempDir();
      for (const file of fs.readdirSync(migrationsDir).filter((file) => Number(file.split("_")[0]) <= oldVersion))
        fs.copyFileSync(path.join(migrationsDir, file), path.join(oldMigrations, file));
      const old = new KernelDatabase({ dataDir, migrationsDir: oldMigrations });
      const soul = "# 旧身份\n", markdown = "# 旧技能\n";
      const digest = (content: string) => createHash("sha256").update(content).digest("hex");
      fs.mkdirSync(path.join(dataDir, "identity/snapshots"), { recursive: true });
      fs.writeFileSync(path.join(dataDir, "identity/SOUL.md"), soul);
      fs.writeFileSync(path.join(dataDir, "identity/snapshots/legacy.md"), soul);
      fs.mkdirSync(path.join(dataDir, "skills/legacy"), { recursive: true });
      fs.writeFileSync(path.join(dataDir, "skills/legacy/SKILL.md"), markdown);
      try {
        old.raw.exec(`
          INSERT INTO spaces (id,title,created_at,updated_at) VALUES ('space_legacy','旧空间','2025','2025');
          INSERT INTO sessions (id,kind,title,status,is_primary,created_at,updated_at)
            VALUES ('sess_legacy','bot','旧对话','active',1,'2025','2025'),
                   ('sess_side','bot','旧支线','active',0,'2025','2025');
          UPDATE sessions SET channel='web_sidechat' WHERE id='sess_side';
          INSERT INTO messages (id,session_id,role,content,status,created_at,updated_at)
            VALUES ('msg_legacy','sess_legacy','user','旧消息','committed','2025','2025');
          INSERT INTO side_chats (session_id,parent_session_id,anchor_message_id,space_id,topic,created_at,updated_at)
            VALUES ('sess_side','sess_legacy','msg_legacy','space_legacy','旧支线','2025','2025');
          INSERT INTO memories (id,kind,content,created_at,updated_at) VALUES ('mem_legacy','fact','legacy beacon','2025','2025');
          INSERT INTO memories_fts (memory_id,content) VALUES ('mem_legacy','legacy beacon');
          INSERT INTO corrections (id,rejected_claim,keywords,created_at) VALUES ('cor_legacy','旧错误','旧错误','2025');
          INSERT INTO open_loops (id,title,created_at,updated_at) VALUES ('loop_legacy','旧待办','2025','2025');
          INSERT INTO moments (id,category,title,content,linked_space_id,linked_side_chat_id,created_at,updated_at)
            VALUES ('moment_legacy','thought','旧动态','旧动态内容','space_legacy','sess_side','2025','2025');
          INSERT INTO wake_events (id,kind,due_at,reason,created_at,updated_at)
            VALUES ('wake_legacy','state_delta','2025','旧唤醒','2025','2025');
        `);
        old.raw.query(`INSERT INTO identity_revisions
          (id,doc_key,version,snapshot_filename,content_hash,diff_text,actor,status,created_at)
          VALUES ('rev_legacy','SOUL.md',1,'legacy.md',?,'','user_editor','active','2025')`).run(digest(soul));
        old.raw.query(`INSERT INTO skills_index (slug,title,description,content_hash,used_count,created_at,updated_at)
          VALUES ('legacy','旧技能','beacon',?,7,'2025','2025')`).run(digest(markdown));
        old.raw.exec("INSERT INTO skills_terms VALUES ('legacy','beacon')");
        if (oldVersion === 11) pendingDelivery(old, "delivery_legacy", "space_legacy");
      } finally { old.close(); }
      const { app } = fixture(dataDir);
      expect(app.db.getAppliedMigrations().at(-1)?.version).toBe(12);
      expect(app.db.raw.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(app.db.raw.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(app.db.getOrCreatePrimaryBotSession()).toMatchObject({ id: "sess_legacy", botId: DEFAULT_BOT_ID });
      expect(app.db.listMessages("sess_legacy")[0]?.content).toBe("旧消息");
      expect(app.sideChats.listSideChats(undefined, DEFAULT_BOT_ID)[0]?.anchorMessageId).toBe("msg_legacy");
      expect(app.memoryStore.searchMemories("beacon")[0]?.id).toBe("mem_legacy");
      expect(app.memoryStore.listCorrections()[0]?.id).toBe("cor_legacy");
      expect(app.memoryStore.listOpenLoops()[0]?.id).toBe("loop_legacy");
      expect(app.spaces.getSpace("space_legacy")?.botId).toBe(DEFAULT_BOT_ID);
      expect(app.moments.getMoment("moment_legacy")?.linkedSideChatId).toBe("sess_side");
      expect(app.wakeQueue.list()[0]?.id).toBe("wake_legacy");
      expect(app.identity.read("SOUL.md")).toBe(soul);
      expect(app.identity.listVersions("SOUL.md")).toMatchObject([{ id: "rev_legacy", botId: DEFAULT_BOT_ID }]);
      expect(app.skills.read("legacy")).toMatchObject({ markdown, skill: { usedCount: 7, botId: DEFAULT_BOT_ID } });
      expect(app.skills.searchRelevantSkills("beacon")[0]?.slug).toBe("legacy");
      if (oldVersion === 11) expect(app.sandboxWorkspace.listDeliveries({ botId: DEFAULT_BOT_ID })[0]?.id).toBe("delivery_legacy");
      app.db.raw.query("DELETE FROM skills_index WHERE bot_id=? AND slug=?").run(DEFAULT_BOT_ID, "legacy");
      expect(app.db.raw.query("SELECT * FROM skills_terms").all()).toEqual([]);
    });
  }

  test("wakes, tool execution, and feedback derive their scope from the session", async () => {
    const { app, request, requests } = fixture();
    const a = app.db.getOrCreatePrimaryBotSession();
    const bot = app.db.createBot({ name: "Tool Bot" });
    const b = app.db.getOrCreatePrimaryBotSession(bot.id);
    const invoke = (name: string, args: Record<string, unknown>) =>
      app.toolGateway.invoke(name, args, { sessionId: b.id, channel: "web", contextDataClasses: ["personal"] });

    const aSpace = app.spaces.createSpace({ title: "Private A" });
    await invoke("memory_record", { kind: "fact", content: "B-only recorded evidence" });
    await invoke("open_loop_manage", { action: "add", title: "B-only reminder" });
    expect(app.memoryStore.listMemories()).toEqual([]);
    expect(app.memoryStore.listMemories({ botId: bot.id })[0]?.content).toBe("B-only recorded evidence");
    expect(app.memoryStore.listOpenLoops()).toEqual([]);
    expect(app.memoryStore.listOpenLoops("open", bot.id)[0]?.title).toBe("B-only reminder");
    expect((await invoke("space_manage", { action: "get", spaceId: aSpace.id })).execution.status).toBe("failed");
    expect((await invoke("space_manage", { action: "list" })).outputText).not.toContain("Private A");

    const skill = { slug: "tool-scope", title: "Tool scope", description: "Tool check", markdown: "# How-to" };
    app.skills.upsert(skill);
    await invoke("skill_upsert", { ...skill, title: "B skill" });
    await invoke("skill_load", { slug: skill.slug });
    expect(app.skills.get(skill.slug)?.usedCount).toBe(0);
    expect(app.skills.get(skill.slug, bot.id)?.usedCount).toBe(1);

    const botMessage = app.db.insertMessage({ sessionId: b.id, role: "assistant", status: "committed", content: "Suggestion" });
    app.db.insertTurnTrace({ sessionId: b.id, messageId: botMessage.id, roleSlot: "companion", provider: "mock", model: "mock",
      identityHashes: {}, recalledMemoryIds: [], queryPreview: "B private query", dataClass: "personal", inputTokens: 1,
      cachedTokens: 0, outputTokens: 1, costUsd: 0, latencyMs: 0, outcomeSignal: "normal", metadata: { usedSkills: [skill.slug] } });
    const feedback = app.db.insertMessage({ sessionId: b.id, role: "user", status: "committed", content: "就按这个" });
    app.feedback.analyze(feedback);
    expect(app.skills.get(skill.slug)?.helpfulCount).toBe(0);
    expect(app.skills.get(skill.slug, bot.id)?.helpfulCount).toBe(1);
    expect((await request("/api/traces")).turnTraces).toEqual([]);
    expect((await request("/api/traces", "GET", undefined, bot.id)).feedbackEvents).toMatchObject([{ sessionId: b.id }]);

    const dueAt = new Date();
    const wakeA = app.wakeQueue.enqueueWakeEvent({ kind: "state_delta", dueAt: dueAt.toISOString(),
      targetSessionId: a.id, reason: "alpha wake", dedupeKey: "same-key" }, dueAt);
    const wakeB = app.wakeQueue.enqueueWakeEvent({ kind: "state_delta", dueAt: dueAt.toISOString(),
      targetSessionId: b.id, reason: "bravo wake", dedupeKey: "same-key" }, dueAt);
    expect(wakeA.id).not.toBe(wakeB.id);
    const eventWake = await app.moments.runEventDrivenWake(dueAt, bot.id);
    expect(eventWake.seedRefs).toContain(wakeB.id);
    expect(eventWake.seedRefs).not.toContain(wakeA.id);
    expect(app.wakeQueue.list()[0]?.status).toBe("pending");
    app.memoryStore.addMemory({ kind: "hypothesis", subject: "agent", content: "Alpha field notes" });
    app.memoryStore.addMemory({ botId: bot.id, kind: "hypothesis", subject: "agent", content: "Bravo field notes" });
    await app.moments.runFreeWake(dueAt, undefined, bot.id);
    expect(requests.at(-1)?.sessionId).toBe(b.id);
    expect(requests.at(-1)?.messages[0]?.content).toContain("Bravo field notes");
    expect(requests.at(-1)?.messages[0]?.content).not.toContain("Alpha field notes");
    expect((await request("/api/traces")).wakeTraces).toEqual([]);

    expect(eventBotId({ type: "message.created", sessionId: b.id, message: botMessage }, app.apiDeps)).toBe(bot.id);
    expect(eventBotId({ type: "wake.completed", trace: eventWake, botId: bot.id }, app.apiDeps)).toBe(bot.id);
    expect(eventBotId({ type: "bot.updated", bot }, app.apiDeps)).toBeNull();
    expect(app.sandboxWorkspace.resolveContext(null, a.botId).workDir)
      .not.toBe(app.sandboxWorkspace.resolveContext(null, b.botId).workDir);
    expect(() => app.sandboxWorkspace.resolveContext(aSpace.id, b.botId)).toThrow(/Space not found/);
  });

  test("routes, prompt assembly, side effects, and disk assets stay within the selected bot", async () => {
    const { app, request, requests } = fixture();
    expect(app.server).toBeNull();
    const events: RuntimeEvent[] = [];
    const unsubscribe = app.runtime.subscribe((event) => events.push(event));
    cleanups.push(unsubscribe);
    const a = app.db.getOrCreatePrimaryBotSession();
    const { bot, primarySession: b } = await request("/api/bots", "POST",
      { name: "  岚  ", bio: "探索型伙伴", colorKey: "cobalt" }, undefined, 201);
    const botB: string = bot.id;
    expect(botB).toMatch(/^bot_[a-f0-9]{12}$/);
    expect(bot).toMatchObject({ name: "岚", primarySessionId: b.id, pendingApprovalsCount: 0, memoriesCount: 0, spacesCount: 0 });
    expect(b).toMatchObject({ botId: botB, isPrimary: true });
    expect(a.id).not.toBe(b.id);
    expect((await request(`/api/bots/${botB}`, "PATCH", { colorKey: "ink" })).bot.colorKey).toBe("ink");
    await request("/api/bots", "POST", { name: "  " }, undefined, 400);
    await request("/api/bots", "POST", { name: "Bad", colorKey: "invalid" }, undefined, 400);
    expect(() => app.db.createBot({ id: botB.toUpperCase(), name: "Duplicate disk name" })).toThrow();
    expect(() => app.identity.directoryForBot("../identity")).toThrow(/Invalid bot ID/);

    const oldSoul = app.identity.read("SOUL.md");
    const bSoul = path.join(app.db.dataDir, "bots", botB, "identity/SOUL.md");
    expect(fs.readFileSync(path.join(app.db.dataDir, "identity/SOUL.md"), "utf8")).toBe(oldSoul);
    expect(fs.readFileSync(bSoul, "utf8")).toContain("探索型伙伴");
    await request("/api/identity/SOUL.md", "PUT", { content: "botb-soul-beacon" }, botB);
    expect(fs.readFileSync(bSoul, "utf8")).toBe("botb-soul-beacon");
    expect(app.identity.read("SOUL.md")).toBe(oldSoul);
    expect(app.identity.listVersions("SOUL.md", botB).map((revision) => revision.version)).toEqual([2, 1]);
    expect(app.identity.listVersions("SOUL.md").map((revision) => revision.version)).toEqual([1]);

    const insert = (sessionId: string, content: string) =>
      app.db.insertMessage({ sessionId, content, role: "user", status: "committed" });
    const aMessage = insert(a.id, "bot-a-message");
    const bMessage = insert(b.id, "bot-b-message");
    expect((await request("/api/chat/main")).messages.map((m: { id: string }) => m.id)).toEqual([aMessage.id]);
    expect((await request(`/api/chat/main?botId=${botB}`, "GET", undefined, DEFAULT_BOT_ID)).messages
      .map((m: { id: string }) => m.id)).toEqual([bMessage.id]);
    expect((await request("/api/sessions", "GET", undefined, botB)).sessions.map((s: { id: string }) => s.id)).toEqual([b.id]);
    expect((await request("/api/sessions", "POST", { title: "Custom B" }, botB, 201)).session.botId).toBe(botB);
    await request(`/api/sessions/${a.id}/messages`, "GET", undefined, botB, 404);
    await request(`/api/sessions/${b.id}/messages`, "POST", { content: "wrong bot" }, DEFAULT_BOT_ID, 404);
    await request(`/api/sessions/${b.id}/abort`, "POST", undefined, DEFAULT_BOT_ID, 404);

    const { space: aSpace } = await request("/api/spaces", "POST", { title: "alpha-space" }, undefined, 201);
    const { space: bSpace } = await request("/api/spaces", "POST", { title: "bravo-space", botId: a.botId }, botB, 201);
    expect(bSpace.botId).toBe(botB);
    expect((await request("/api/spaces", "GET", undefined, botB)).spaces.map((s: { id: string }) => s.id)).toEqual([bSpace.id]);
    await request(`/api/spaces/${aSpace.id}`, "GET", undefined, botB, 404);
    await request(`/api/spaces/${aSpace.id}/sandbox`, "GET", undefined, botB, 404);
    const { sideChat: aSide } = await request("/api/side-chats", "POST", { topic: "A branch", anchorMessageId: aMessage.id }, undefined, 201);
    const { sideChat: bSide } = await request("/api/side-chats", "POST",
      { topic: "B branch", anchorMessageId: bMessage.id, spaceId: bSpace.id }, botB, 201);
    expect(app.db.getSession(bSide.sessionId)?.botId).toBe(botB);
    expect((await request("/api/side-chats", "GET", undefined, botB)).sideChats.map((s: { sessionId: string }) => s.sessionId))
      .toEqual([bSide.sessionId]);
    expect((await request(`/api/side-chats?parentSessionId=${a.id}`, "GET", undefined, botB)).sideChats).toEqual([]);
    await request("/api/side-chats", "POST", { topic: "Wrong parent", parentSessionId: a.id }, botB, 404);
    await request("/api/side-chats", "POST", { topic: "Wrong space", spaceId: aSpace.id }, botB, 404);
    await request("/api/side-chats", "POST", { topic: "Wrong anchor", anchorMessageId: aMessage.id }, botB, 400);
    await request(`/api/side-chats/${aSide.sessionId}/distill`, "POST", { summary: "Wrong branch" }, botB, 404);
    await request(`/api/side-chats/${bSide.sessionId}/distill`, "POST", { summary: "Wrong space", spaceId: aSpace.id }, botB, 404);
    await request(`/api/side-chats/${bSide.sessionId}/distill`, "POST", { summary: "B only summary", toMemory: true }, botB);
    expect(app.memoryStore.listMemories({ botId: botB }).map((m) => m.content)).toContain("B only summary");

    const { memory: aMemory } = await request("/api/memories", "POST",
      { kind: "preference", content: "flamingo alpha-recall 中文整句专属记忆" }, undefined, 201);
    const { memory: bMemory } = await request("/api/memories", "POST",
      { kind: "preference", content: "flamingo bravo-recall" }, botB, 201);
    expect(app.memoryStore.searchMemories("flamingo").map((m) => m.id)).toEqual([aMemory.id]);
    expect((await request("/api/memories?q=flamingo", "GET", undefined, botB)).memories.map((m: { id: string }) => m.id))
      .toEqual([bMemory.id]);
    expect(app.memoryStore.searchMemories("专属记忆").map((m) => m.id)).toEqual([aMemory.id]);
    expect(app.memoryStore.searchMemories("专属记忆", { botId: botB })).toEqual([]);
    await request(`/api/memories/${aMemory.id}/correct`, "POST", { correctedTruth: "wrong scope" }, botB, 404);
    const sharedClaim = "We always use paper notebooks";
    const storedB = app.memoryStore.addMemory({ botId: botB, kind: "fact", content: sharedClaim }).memory!;
    const storedA = app.memoryStore.addMemory({ kind: "fact", content: sharedClaim }).memory!;
    expect(storedB.id).not.toBe(storedA.id);
    expect(app.memoryStore.runConsolidation(botB).mergedDuplicates).toBe(0);
    const correction = app.memoryStore.correctMemory(storedB.id, { correctedTruth: "The report lives in an app" });
    expect(correction.correction.botId).toBe(botB);
    expect(correction.replacement?.botId).toBe(botB);
    expect(app.memoryStore.listCorrections()).toEqual([]);
    expect(app.memoryStore.addMemory({ kind: "fact", content: sharedClaim }).skippedReason).toBe("deduplicated");
    expect(app.memoryStore.addMemory({ botId: botB, kind: "fact", content: sharedClaim }).skippedReason)
      .toBe("blocked_by_correction_evidence");
    await request("/api/identity/USER.md", "PUT", { content: "# User\n- 并非持有金色钥匙" }, botB);
    expect(app.memoryStore.listCorrections(botB).map((c) => c.rejectedClaim)).toContain("持有金色钥匙");
    expect(app.memoryStore.listCorrections()).toEqual([]);
    expect(app.memoryStore.getMemory(storedA.id)?.status).toBe("active");

    const { loop: aLoop } = await request("/api/open-loops", "POST", { title: "A reminder" }, undefined, 201);
    const { loop: bLoop } = await request("/api/open-loops", "POST", { title: "B reminder" }, botB, 201);
    expect((await request("/api/open-loops", "GET", undefined, botB)).loops.map((l: { id: string }) => l.id)).toEqual([bLoop.id]);
    await request(`/api/open-loops/${aLoop.id}`, "PATCH", { status: "done" }, botB, 404);

    const aMoment = app.moments.createMoment({ title: "Same title", content: "Same reflection", originRefs: [a.id] });
    const bMoment = app.moments.createMoment({ botId: botB, title: "Same title", content: "Same reflection", originRefs: [b.id] });
    expect(() => app.moments.createMoment({ botId: botB, title: "Wrong origin", content: "Crossed",
      originRefs: [b.id, aMessage.id] })).toThrow(/recorded experience/);
    expect((await request("/api/moments", "GET", undefined, botB)).moments.map((m: { id: string }) => m.id)).toEqual([bMoment.id]);
    expect(app.moments.toSideChat(bMoment.id).parentSessionId).toBe(b.id);
    expect(() => app.moments.toSpace(bMoment.id, aSpace.id)).toThrow(/not found/);
    expect(app.moments.toSpace(bMoment.id).space.botId).toBe(botB);
    await request(`/api/moments/${aMoment.id}/react`, "POST", { reaction: "resonated" }, botB, 404);

    const skill = { slug: "shared-slug", title: "alpha-skill", markdown: "# A skill", description: "flamingo cardinal" };
    await request("/api/skills", "POST", skill, undefined, 201);
    await request("/api/skills", "POST", { ...skill, title: "bravo-skill", markdown: "# B skill", description: "flamingo oriole" }, botB, 201);
    expect(app.skills.searchRelevantSkills("cardinal", 3, botB)).toEqual([]);
    expect(app.skills.searchRelevantSkills("oriole")).toEqual([]);
    expect(fs.readFileSync(path.join(app.db.dataDir, "skills/shared-slug/SKILL.md"), "utf8")).toBe("# A skill");
    expect(fs.readFileSync(path.join(app.db.dataDir, "bots", botB, "skills/shared-slug/SKILL.md"), "utf8")).toBe("# B skill");
    await request("/api/skills/shared-slug", "PATCH", { botId: a.botId, slug: "wrong", markdown: "# Updated B" }, botB);
    expect(app.skills.read("shared-slug").markdown).toBe("# A skill");
    expect(app.skills.load("shared-slug", b.id, botB).skill.usedCount).toBe(1);
    expect(app.skills.get("shared-slug")?.usedCount).toBe(0);

    const ledger = app.toolGateway.ledger;
    const approval = ledger.createApproval({ kind: "confirmation", sessionId: a.id, title: "A pending", summary: "", details: {}, bindingHash: "a" });
    const bProposal = app.identity.propose("SOUL.md", "B proposal", b.id, "scope check");
    const unknown = ledger.createExecution({ sessionId: b.id, toolName: "demo", args: {}, argsHash: "demo",
      permissionMode: "auto_allow", status: "unknown", sideEffect: true, dataClass: "personal" });
    expect((await request("/api/inbox")).approvals.map((item: { id: string }) => item.id)).toEqual([approval.id]);
    expect((await request("/api/inbox")).unknownExecutions).toEqual([]);
    const bInbox = await request("/api/inbox", "GET", undefined, botB);
    expect(bInbox.approvals.map((item: { id: string }) => item.id)).toEqual([bProposal.approvalId]);
    expect(bInbox.unknownExecutions.map((item: { id: string }) => item.id)).toEqual([unknown.id]);
    await request(`/api/inbox/${approval.id}/approve`, "POST", {}, botB, 404);
    await request(`/api/identity/proposals/${bProposal.id}/approve`, "POST", {}, undefined, 404);

    const aWork = app.db.createSession({ kind: "work", title: "alpha-worker" });
    const bWork = app.db.createSession({ botId: botB, kind: "work", title: "bravo-worker" });
    app.db.updateSessionLockMetadata(bWork.id, { lockedSlot: null, lockedProvider: null, lockedModel: null, spaceId: bSpace.id });
    expect(() => app.db.updateSessionLockMetadata(bWork.id, { lockedSlot: null, lockedProvider: null, lockedModel: null, spaceId: aSpace.id }))
      .toThrow(/Space not found/);
    expect(() => app.workSessions.spawnWorkSession({ botId: botB, parentSessionId: a.id, title: "Bad", goal: "Bad" })).toThrow(/not found/);
    await request(`/api/work/${aWork.id}`, "GET", undefined, botB, 404);
    pendingDelivery(app.db, "alpha-delivery", aSpace.id);
    pendingDelivery(app.db, "bravo-delivery", bSpace.id);
    expect((await request("/api/sandbox/deliveries", "GET", undefined, botB)).deliveries.map((d: { id: string }) => d.id))
      .toEqual(["bravo-delivery"]);
    await request("/api/sandbox/deliveries/alpha-delivery/discard", "POST", {}, botB, 404);
    expect(await request("/api/status", "GET", undefined, botB)).toMatchObject({
      activeBot: { id: botB }, pendingInboxCount: 1, pendingDeliveriesCount: 1,
    });

    for (const session of [a, b]) await app.runtime.sendMessage({ sessionId: session.id, content: "flamingo" }).completion;
    const [reqA, reqB] = requests.slice(-2);
    expect(reqA?.instructions).toContain(oldSoul);
    expect(reqB?.instructions).toContain("botb-soul-beacon");
    expect(reqA?.instructions).not.toContain("botb-soul-beacon");
    const promptA = JSON.stringify(reqA), promptB = JSON.stringify(reqB);
    for (const suffix of ["space", "worker", "delivery", "skill", "recall"]) {
      expect(promptA).toContain(`alpha-${suffix}`);
      expect(promptA).not.toContain(`bravo-${suffix}`);
      expect(promptB).toContain(`bravo-${suffix}`);
      expect(promptB).not.toContain(`alpha-${suffix}`);
    }
    expect(app.db.listTurnTraces(1, b.id)[0]?.identityHashes).toEqual(app.identity.getHashes(botB));
    await request(`/api/identity/proposals/${bProposal.id}/approve`, "POST", {}, botB);
    expect(app.identity.read("SOUL.md", botB)).toBe("B proposal");
    await request("/api/identity/SOUL.md/rollback", "POST", { targetVersion: 2 }, botB);
    expect(app.identity.read("SOUL.md", botB)).toBe("botb-soul-beacon");
    await request(`/api/inbox/${approval.id}/approve`, "POST", {});
    expect(events).toContainEqual({ type: "inbox.updated", approvalId: approval.id, botId: a.botId });

    await request("/api/bots/primary", "DELETE", undefined, undefined, 400);
    expect((await request(`/api/bots/${botB}`, "DELETE")).bot.status).toBe("archived");
    expect((await request("/api/bots")).bots.map((entry: { id: string }) => entry.id)).toEqual([DEFAULT_BOT_ID]);
    expect(app.db.listBots(true).map((entry) => entry.id)).toEqual([DEFAULT_BOT_ID, botB]);
    await request("/api/status", "GET", undefined, botB, 404);
    await request("/api/chat/main?botId=missing", "GET", undefined, undefined, 404);
  });
});
