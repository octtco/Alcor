import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NotificationManager } from "../src/agent/execution/notifications.ts";
import { computeRunKey, RoutineManager, type RoutineRecord } from "../src/agent/execution/routines.ts";
import { handleApiRequest } from "../src/agent/server/routes.ts";
import { LocalFileSecretStore, type ProviderSecretName } from "../src/kernel/cred_broker.ts";
import { bootstrapAssistant, loadConfig } from "../src/main.ts";
import type { StoredDataClass } from "../src/types.ts";

const KEY = "bark-test-private-key-1234";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "phase3-"));
  const pushes: Request[] = [];
  let status = 200;
  const fetchImpl = (async (input, init) => {
    pushes.push(new Request(input, init));
    if (!status) throw new Error(`Network error: ${KEY}`);
    return new Response(status === 200 ? "{}" : KEY, { status });
  }) as typeof fetch;
  const app = bootstrapAssistant({ ...loadConfig([], {}), dataDir, providerMode: "mock" }, {
    disableHttpServer: true, disableBackgroundTimers: true, env: { ASSISTANT_PIM_BACKEND: "memory" },
    secretStore: new LocalFileSecretStore(dataDir), fetchImpl,
    taskExecutor: { name: "test", async execute() { return { outputText: "report", toolExecutions: [], aborted: false }; } },
  });
  cleanup.push(async () => {
    await app.workSessions.quiesce();
    app.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const sessionId = app.db.getOrCreatePrimaryBotSession().id;
  const unused = (): never => { throw new Error("Unexpected connection settings access"); };
  const api = (method: string, resource: string, body?: object) => {
    const url = new URL(resource, "http://phase3.test");
    return handleApiRequest(new Request(url, { method, body: JSON.stringify(body) }), url, {
      ...app, startedAt: new Date().toISOString(), getConnectionSettings: unused, updateConnectionSettings: unused, clearConnectionSecret: unused,
    });
  };
  const message = (id: string, finalStatus = "", content = "需要细节", dataClass: StoredDataClass = "personal") => {
    const metadata = finalStatus ? { workerDigest: { workSessionId: id, finalStatus } } : { workClarification: { workSessionId: id } };
    const record = app.db.insertMessage({ sessionId, role: "assistant", content, metadata, dataClass });
    app.runtime.emit({ type: "message.created", sessionId, message: record });
  };
  const audits = (type: string) => app.db.listAuditEvents(500).filter((a) => a.eventType === type).map((a) => a.payload);
  return { ...app, api, sessionId, message, audits, dataDir, pushes, fetchImpl, setStatus: (code: number) => { status = code; } };
}

describe("Phase 3 Bark", () => {
  test("managed key is masked, deletable, and never a provider credential", async () => {
    const { credBroker, api } = fixture();
    expect(credBroker.setManagedSecret("BARK_DEVICE_KEY", KEY)).toEqual({ present: true, source: "local_file", maskedPreview: "bark••••1234" });
    expect(credBroker.getManagedSecret("BARK_DEVICE_KEY")).toBe(KEY);
    expect(() => credBroker.getProviderApiKey("BARK_DEVICE_KEY" as ProviderSecretName)).toThrow();
    expect(() => credBroker.getProviderSecretStatus("BARK_DEVICE_KEY" as ProviderSecretName)).toThrow();
    expect((await api("PUT", "/api/settings/models", { companion: { protocol: "mock", model: "test", secretName: "BARK_DEVICE_KEY" } })).status).toBe(400);
    expect((await api("POST", "/api/settings/secrets", { key: "BARK_DEVICE_KEY", value: "wrong" })).status).toBe(400);
    expect(credBroker.deleteManagedSecret("BARK_DEVICE_KEY").present).toBe(false);
    expect(credBroker.getManagedSecret("BARK_DEVICE_KEY")).toBeNull();
  });

  test("only safe servers and local clock times are accepted before storing credentials", () => {
    const { notifications } = fixture();
    expect(notifications.getSnapshot()).toMatchObject({ enabled: false, group: "PersonalAgent", serverUrl: "https://api.day.app", deviceKeyPresent: false });
    for (const serverUrl of ["file:///tmp/bark", "http://example.org", "http://172.32.0.1", "http://100.128.0.1", "http://10.evil.test", "https://user:pwd@example.org"]) {
      expect(() => notifications.updateSettings({ serverUrl, deviceKey: KEY })).toThrow();
    }
    for (const quietHoursEnd of ["9:00", "24:00", "22:60"]) expect(() => notifications.updateSettings({ quietHoursEnd })).toThrow();
    expect(notifications.getSnapshot().deviceKeyPresent).toBe(false);
    for (const serverUrl of ["https://example.org/bark", ...["localhost", "127.0.0.2", "[::1]", "192.168.0.1", "10.1.2.3", "172.16.0.1", "172.31.1.1", "100.64.0.1", "100.127.0.1"].map((ip) => `http://${ip}:8000`)]) {
      expect(notifications.updateSettings({ serverUrl: `${serverUrl}///` }).serverUrl).toBe(serverUrl);
    }
  });

  test("pending approvals, clarification and worker digests use the expected POST levels and privacy guard", async () => {
    const { notifications, toolGateway, sessionId, runtime, message, pushes, audits } = fixture();
    notifications.updateSettings({ enabled: true, deviceKey: KEY, serverUrl: "https://example.org/bark/", group: "Inbox" });
    const approval = toolGateway.ledger.createApproval({ sessionId, kind: "tool_approval", title: "请确认", summary: "details", details: {}, bindingHash: "test" });
    const event = { type: "tool.completed", sessionId, messageId: "m1", callId: "c1", toolName: "test", status: "awaiting_approval", approval } as const;
    runtime.emit(event);
    runtime.emit(event);
    runtime.emit({ ...event, approval: { ...approval, status: "approved", id: "resolved" } });
    message("a");
    for (const state of ["completed", "paused", "unknown", "failed"]) message("work", state, state);
    message("b", "completed", "private text", "restricted");
    message("c", "", "sk-proj-abcdefghijklmnopqrstuv");
    runtime.emit({ ...event, approval: { ...approval, id: "sensitive", details: { contextDataClass: "restricted" } } });
    expect(pushes).toHaveLength(9);
    for (const req of pushes) {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("https://example.org/bark/push");
      expect(req.headers.get("content-type")).toBe("application/json; charset=utf-8");
    }
    const bodies = await Promise.all(pushes.map((req) => req.json()));
    expect(bodies[0]).toMatchObject({
      device_key: KEY, group: "Inbox", title: expect.any(String), body: "请确认", level: "timeSensitive",
      url: `personalagent://inbox?approvalId=${encodeURIComponent(approval.id)}`,
    });
    expect(bodies.slice(1, 6).map((p) => [p.body, p.level, p.url])).toEqual([
      ["需要细节", "timeSensitive", expect.stringMatching(/^personalagent:\/\/chat\?messageId=msg_/)],
      ["completed", "active", expect.stringMatching(/^personalagent:\/\/chat\?messageId=msg_/)],
      ["paused", "timeSensitive", "personalagent://inbox?workId=work"],
      ["unknown", "timeSensitive", "personalagent://inbox?workId=work"],
      ["failed", "timeSensitive", "personalagent://inbox?workId=work"],
    ]);
    for (const item of bodies.slice(6)) {
      expect(item).toMatchObject({ title: "Personal Agent · 隐私事务提醒", body: "有一条受限隐私事务或审批需要你在 App 内查看。" });
      expect(item.url).toMatch(/^personalagent:\/\/(?:chat|inbox)$/);
    }
    expect(bodies[6].url).toBe("personalagent://chat");
    expect(bodies[7].url).toBe("personalagent://chat");
    expect(bodies[8].url).toBe("personalagent://inbox");
    expect(audits("notification.bark_sent")).toHaveLength(9);
  });

  test("long push bodies are clipped for APNs while still scanning full text for secrets", async () => {
    const { notifications, message, pushes } = fixture();
    notifications.updateSettings({ enabled: true, deviceKey: KEY });
    message("long", "completed", "报告".repeat(200));
    message("late-secret", "completed", `${"摘要".repeat(160)} sk-proj-abcdefghijklmnopqrstuv`);
    const bodies = await Promise.all(pushes.map((req) => req.json()));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].body.length).toBeLessThanOrEqual(280);
    expect(bodies[0].body.endsWith("…")).toBe(true);
    expect(bodies[1]).toMatchObject({ title: "Personal Agent · 隐私事务提醒", body: "有一条受限隐私事务或审批需要你在 App 内查看。" });
  });

  test("quiet hours, toggles, 60s cooldown and sliding limit apply only to automatic pushes", async () => {
    const f = fixture();
    f.notifications.dispose();
    const now = new Date(2026, 11, 12, 23, 0);
    const manager = new NotificationManager({ ...f, now: () => now });
    manager.updateSettings({ deviceKey: KEY, quietHoursStart: "23:00", quietHoursEnd: "08:00" });
    f.message("off");
    manager.updateSettings({ enabled: true });
    f.message("quiet");
    expect(manager.isInQuietHours()).toBe(true);
    now.setHours(7, 59);
    expect(manager.isInQuietHours()).toBe(true);
    now.setHours(8, 0);
    expect(manager.isInQuietHours()).toBe(false);
    manager.updateSettings({ notifyOnClarification: false, quietHoursStart: "13:00", quietHoursEnd: "14:00" });
    expect(manager.isInQuietHours(new Date(2026, 11, 12, 13, 30))).toBe(true);
    f.message("muted");
    expect(f.pushes).toHaveLength(0);
    f.message("one", "completed");
    now.setSeconds(59);
    f.message("one", "completed");
    expect(f.pushes).toHaveLength(1);
    now.setSeconds(60);
    f.message("one", "completed");
    expect(f.pushes).toHaveLength(2);
    for (let i = 0; i < 9; i++) f.message(String(i), "paused");
    expect(f.pushes).toHaveLength(10);
    await manager.sendTestPush();
    now.setMinutes(10);
    f.message("next", "completed");
    f.message("too soon", "completed");
    expect(f.pushes).toHaveLength(12);
    expect(f.audits("notification.bark_suppressed").map((p) => p.reason)).toEqual(["rate_limit", "rate_limit", "dedupe", "event_disabled", "quiet_hours", "disabled"]);
    manager.dispose();
  });

  test("automatic delivery failures are isolated from runtime subscribers and only log safe reasons", async () => {
    const { notifications, runtime, message, setStatus, audits } = fixture();
    notifications.updateSettings({ deviceKey: KEY, enabled: true });
    const received: string[] = [];
    runtime.subscribe((event) => received.push(event.type));
    setStatus(0);
    message("network");
    setStatus(500);
    message("server");
    await Promise.resolve();
    expect(received).toEqual(["message.created", "message.created"]);
    expect(audits("notification.bark_failed")).toEqual([
      { kind: "clarification", reason: "HTTP 500" }, { kind: "clarification", reason: "network" },
    ]);
  });

  test("REST settings and manual test bypass disabled/quiet; network and HTTP errors never echo credentials", async () => {
    const { api, db, pushes, setStatus, audits, notifications } = fixture();
    const url = "/api/settings/notifications";
    expect((await api("POST", `${url}/test`)).status).toBe(400);
    const saved = await api("PUT", url, { deviceKey: KEY, quietHoursStart: "00:00", quietHoursEnd: "23:59" });
    expect(await saved.text()).not.toContain(KEY);
    expect(db.getState("bark_settings_v1")).not.toContain(KEY);
    expect((await (await api("GET", url)).json()).bark).toMatchObject({ deviceKeyMasked: "bark••••1234", deviceKeyPresent: true, enabled: false });
    expect(await (await api("POST", `${url}/test`)).json()).toMatchObject({ ok: true });
    expect(await pushes[0]!.json()).toEqual({
      device_key: KEY, title: "Personal Agent · 测试推送", body: "Bark 移动端推送通道已连通。",
      group: "PersonalAgent", level: "active", url: "personalagent://settings",
    });
    for (const status of [403, 0]) {
      setStatus(status);
      const response = await api("POST", `${url}/test`);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(KEY);
    }
    expect(audits("notification.bark_failed")).toHaveLength(2);
    expect(JSON.stringify(db.listAuditEvents())).not.toContain(KEY);
    expect(notifications.updateSettings({ clearDeviceKey: true }).deviceKeyPresent).toBe(false);
  });
});

const morning = "rtn_morning_brief";
const today = new Date(2026, 11, 12, 8, 30);
const input = { title: "日报", goal: "汇总今日计划", schedule: { kind: "daily", time: "08:30" } } as const;

describe("Phase 3 routines", () => {
  test("fresh template is disabled; daily/weekly/interval claims survive concurrent ticks and reload", async () => {
    const f = fixture();
    const { routines, db, audits } = f;
    const file = path.join(f.dataDir, "routines.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(routines.listRoutines()).toMatchObject([{ id: morning, title: "每日晨间简报", enabled: false, schedule: input.schedule, dataClass: "personal" }]);
    await routines.tick(today);
    expect(db.listSessions("work")).toHaveLength(0);
    routines.updateRoutine(morning, { enabled: true });
    const weekly = routines.createRoutine({ ...input, enabled: true, schedule: { kind: "weekly", weekday: today.getDay(), time: "08:30" } });
    expect(computeRunKey(weekly.schedule, new Date(2026, 11, 13, 10))).toBeNull();
    await routines.tick(new Date(2026, 11, 12, 8, 29));
    expect(db.listSessions("work")).toHaveLength(0);
    routines.createRoutine({ ...input, enabled: true, schedule: { kind: "interval", everyMinutes: 15 } });
    await Promise.all([routines.tick(today), routines.tick(today)]);
    const records: RoutineRecord[] = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(records.map((r) => r.lastRunKey)).toEqual(["2026-12-12", "2026-12-12", `int:${Math.floor(+today / 900_000)}`]);
    for (const r of records) {
      expect(db.getSession(r.lastWorkSessionId!)?.kind).toBe("work");
      expect(audits("routine.triggered")).toContainEqual({ routineId: r.id, runKey: r.lastRunKey, title: r.title, workSessionId: r.lastWorkSessionId, trigger: "schedule" });
    }
    await f.workSessions.quiesce();
    for (const r of records) db.updateSessionStatus(r.lastWorkSessionId!, "completed");
    const reopened = new RoutineManager(f);
    expect(reopened.computeRunKey(records[2]!.schedule, today, new Date(+today - 1000).toISOString())).toBeNull();
    await reopened.tick(today);
    await reopened.tick(new Date(+today + 899_999));
    expect(db.listSessions("work")).toHaveLength(3);
    await reopened.tick(new Date(+today + 900_000));
    expect(db.listSessions("work")).toHaveLength(4);
  });

  for (const flag of ["restore_paused", "pause_all_background"]) {
    test(`${flag} blocks manual runs and audits a due slot just once until unpaused`, async () => {
      const { db, routines, audits } = fixture();
      routines.updateRoutine(morning, { enabled: true });
      db.setState(flag, "true");
      await routines.tick(today);
      await routines.tick(today);
      await expect(routines.runNow(morning, today)).rejects.toThrow("暂停");
      expect(routines.getRoutine(morning)).toMatchObject({ lastRunKey: null, lastStatus: "skipped" });
      expect(audits("routine.skipped")).toHaveLength(1);
      expect(db.listSessions("work")).toHaveLength(0);
      db.setState(flag, "false");
      await routines.tick(today);
      expect(db.listSessions("work")).toHaveLength(1);
    });
  }

  test("early manual run preserves the daily slot, and active work cannot overlap", async () => {
    const f = fixture();
    const routines = new RoutineManager({ ...f, workSessions: { spawnWorkSession(params) {
      const workSession = f.db.createSession({ ...params, kind: "work" });
      return { workSession, completion: Promise.resolve() };
    } } });
    routines.updateRoutine(morning, { enabled: true });
    const early = await routines.runNow(morning, new Date(+today - 60_000));
    expect(early.routine.lastRunKey).toBeNull();
    await expect(routines.runNow(morning, today)).rejects.toThrow("运行");
    await routines.tick(today);
    expect(f.audits("routine.skipped")).toHaveLength(1);
    f.db.updateSessionStatus(early.workSession.id, "completed");
    expect((await routines.runNow(morning, today)).routine.lastRunKey).toBe("2026-12-12");
    await routines.tick(today);
    expect(f.audits("routine.triggered").map((a) => a.trigger)).toEqual(["manual", "manual"]);
  });

  test("a failed atomic rename cannot start an unclaimed worker or leave temporary files", async () => {
    const { routines, db, dataDir, audits } = fixture();
    routines.updateRoutine(morning, { enabled: true });
    const file = path.join(dataDir, "routines.json");
    fs.renameSync(file, `${file}.bak`);
    fs.mkdirSync(file);
    await routines.tick(today);
    expect(db.listSessions("work")).toHaveLength(0);
    expect(audits("routine.failed")).toHaveLength(1);
    expect(fs.readdirSync(dataDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(routines.getRoutine(morning).lastRunKey).toBeNull();
  });

  test("slot is on disk before spawn and remains consumed if launch fails", async () => {
    const f = fixture();
    let claim: RoutineRecord | undefined;
    const manager = new RoutineManager({ ...f, workSessions: { spawnWorkSession() {
      claim = new RoutineManager(f).getRoutine(morning);
      throw new Error("launch failed");
    } } });
    manager.updateRoutine(morning, { enabled: true });
    await manager.tick(today);
    expect(claim).toMatchObject({ lastStatus: "triggered", lastRunAt: today.toISOString(), lastRunKey: "2026-12-12" });
    expect(manager.getRoutine(morning)).toMatchObject({ lastStatus: "failed", lastError: "launch failed" });
    await new RoutineManager(f).tick(today);
    expect(f.audits("routine.failed")).toHaveLength(1);
    expect(f.db.listSessions("work")).toHaveLength(0);
  });

  test("REST CRUD validates writable fields and returns 202 with a real manual work session", async () => {
    const { api, db } = fixture();
    for (const patch of [{ title: " " }, { title: "x".repeat(81) }, { goal: "x".repeat(2001) }, { dataClass: "restricted" },
      { schedule: { kind: "daily", time: "24:00" } }, { schedule: { kind: "weekly", time: "10:00", weekday: 7 } },
      { schedule: { kind: "interval", everyMinutes: 14 } }, { schedule: { kind: "interval", everyMinutes: 10081 } }]) {
      expect((await api("POST", "/api/routines", { ...input, ...patch })).status).toBe(400);
    }
    const response = await api("POST", "/api/routines", input);
    expect(response.status).toBe(201);
    const { routine } = await response.json();
    const url = `/api/routines/${routine.id}`;
    const updated = await (await api("PUT", url, { enabled: true, lastRunKey: "tamper", dataClass: "public" })).json();
    expect(updated.routine).toMatchObject({ enabled: true, lastRunKey: null, dataClass: "public" });
    const run = await api("POST", `${url}/run`);
    expect(run.status).toBe(202);
    const { workSession, routine: result } = await run.json();
    expect(result.lastWorkSessionId).toBe(workSession.id);
    expect(JSON.parse(db.getSession(workSession.id)!.taskSpecJson!)).toMatchObject({ goal: input.goal, parentSessionId: db.getOrCreatePrimaryBotSession().id });
    expect(await (await api("DELETE", url)).json()).toEqual({ deleted: true });
    expect((await (await api("GET", "/api/routines")).json()).routines).toHaveLength(1);
    expect((await api("POST", `${url}/run`)).status).toBe(400);
  });
});
