import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { loadConfig } from "../src/config.ts";
import { LocalFileSecretStore } from "../src/kernel/cred_broker.ts";
import { type BootstrappedAssistant, bootstrapAssistant } from "../src/main.ts";

const tempDirs: string[] = [];
const runningApps: BootstrappedAssistant[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (runningApps.length > 0) {
    runningApps.pop()!.shutdown();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("End-to-end HTTP + WebSocket Slice 01 acceptance", () => {
  test("Streams chat over WebSocket, updates persona, creates & verifies backup, and serves Web Console", async () => {
    const dataDir = makeTempDir("pa-e2e-");
    const config = loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {});
    const app = bootstrapAssistant(config, {
      provider: new MockModelProvider({ chunkDelayMs: 5 }),
      pimBackend: new InMemoryPimBackend(),
      secretStore: new LocalFileSecretStore(dataDir),
      disableBackgroundTimers: true,
    });
    runningApps.push(app);

    const baseUrl = app.server.url;
    const wsUrl = `${baseUrl.replace(/^http/, "ws")}/ws`;

    // 1. Serves responsive Web Console HTML cleanly
    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("Personal Agent");

    // 2. Status endpoint reports honest provider & migrations
    const statusRes = await fetch(`${baseUrl}/api/status`);
    const statusData = (await statusRes.json()) as {
      online: boolean;
      provider: { isMock: boolean };
      migrations: Array<{ version: number }>;
    };
    expect(statusData.online).toBe(true);
    expect(statusData.provider.isMock).toBe(true);
    expect(statusData.migrations.length).toBeGreaterThanOrEqual(1);

    // 3. Connect WebSocket & stream a real turn
    const receivedEvents: Array<{ type: string; delta?: string }> = [];
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", (err) => reject(err), { once: true });
    });

    const completedPromise = new Promise<void>((resolve) => {
      ws.addEventListener("message", (ev) => {
        const parsed = JSON.parse(String(ev.data)) as { type: string; delta?: string };
        receivedEvents.push(parsed);
        if (parsed.type === "message.completed") {
          resolve();
        }
      });
    });

    const sessionsRes = await fetch(`${baseUrl}/api/sessions?kind=bot`);
    const { sessions } = (await sessionsRes.json()) as { sessions: Array<{ id: string }> };
    const sessionId = sessions[0]!.id;

    const sendRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "你好，验证端到端流式对话" }),
    });
    expect(sendRes.status).toBe(202);

    await completedPromise;
    ws.close();

    expect(receivedEvents.some((e) => e.type === "message.delta")).toBe(true);
    expect(receivedEvents.some((e) => e.type === "message.completed")).toBe(true);

    // 4. Update & rollback Persona via REST
    const updateRes = await fetch(`${baseUrl}/api/persona`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "晨汐",
        tagline: "清爽利落的日常助理",
        traits: ["清爽", "可靠"],
        stylePrompt: "简洁自然。",
      }),
    });
    expect(updateRes.status).toBe(200);
    const updatedPersona = (await updateRes.json()) as { active: { version: number; name: string } };
    expect(updatedPersona.active.version).toBe(2);
    expect(updatedPersona.active.name).toBe("晨汐");

    const rollbackRes = await fetch(`${baseUrl}/api/persona/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    expect(rollbackRes.status).toBe(200);
    const rolled = (await rollbackRes.json()) as { active: { version: number } };
    expect(rolled.active.version).toBe(1);

    // 5. Consistent backup + verify via REST
    const backupRes = await fetch(`${baseUrl}/api/backups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "e2e" }),
    });
    expect(backupRes.status).toBe(201);
    const { backup } = (await backupRes.json()) as { backup: { filename: string } };

    const verifyRes = await fetch(`${baseUrl}/api/backups/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: backup.filename }),
    });
    const verifyData = (await verifyRes.json()) as { verification: { ok: boolean } };
    expect(verifyData.verification.ok).toBe(true);

    // 6. Audit events recorded
    const auditRes = await fetch(`${baseUrl}/api/audit?limit=30`);
    const { events } = (await auditRes.json()) as { events: Array<{ eventType: string }> };
    expect(events.some((e) => e.eventType === "gateway.model_completed")).toBe(true);
    expect(events.some((e) => e.eventType === "db.backup_created")).toBe(true);

    // 7. Slices 02–05 E2E: Work session spawn, Memory correction, Routines & Global Kill Switch
    const workRes = await fetch(`${baseUrl}/api/work/spawn?sync=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentSessionId: sessionId, title: "端到端调研", goal: "输出调研摘要" }),
    });
    expect(workRes.status).toBe(201);
    const workData = (await workRes.json()) as { detail: { session: { status: string }; artifacts: unknown[] } };
    expect(workData.detail.session.status).toBe("completed");
    expect(workData.detail.artifacts.length).toBe(1);

    const memAdd = await fetch(`${baseUrl}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "preference", content: "输出优先使用列表要点" }),
    });
    expect(memAdd.status).toBe(201);

    const routinesRes = await fetch(`${baseUrl}/api/routines`);
    const { routines } = (await routinesRes.json()) as { routines: Array<{ id: string; category: string }> };
    const brief = routines.find((r) => r.category === "daily_brief")!;
    const runBrief = await fetch(`${baseUrl}/api/routines/${brief.id}/run-now`, { method: "POST" });
    expect(runBrief.status).toBe(200);

    const pauseRes = await fetch(`${baseUrl}/api/system/background-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    expect((await pauseRes.json() as { pauseAllBackground: boolean }).pauseAllBackground).toBe(true);

    // 8. In-app persistent credentials: save once -> hot-reload to OpenAI -> never leak plaintext -> clear reverts to Mock
    const fakeSecret = "sk-proj-testsecretvalue987654321";
    const saveConnRes = await fetch(`${baseUrl}/api/settings/connections`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        openaiApiKey: fakeSecret,
        openaiModel: "gpt-5",
      }),
    });
    expect(saveConnRes.status).toBe(200);
    const savedConnText = await saveConnRes.text();
    expect(savedConnText).not.toContain(fakeSecret);
    const savedConn = JSON.parse(savedConnText) as {
      connections: { provider: { name: string; model: string; isMock: boolean }; openai: { present: boolean; maskedPreview: string } };
    };
    expect(savedConn.connections.provider.name).toBe("openai");
    expect(savedConn.connections.provider.model).toBe("gpt-5");
    expect(savedConn.connections.provider.isMock).toBe(false);
    expect(savedConn.connections.openai.present).toBe(true);
    expect(savedConn.connections.openai.maskedPreview).toBe("sk-p••••4321");

    // Audit log must NEVER contain plaintext secret
    const auditAfterText = await (await fetch(`${baseUrl}/api/audit?limit=10`)).text();
    expect(auditAfterText).not.toContain(fakeSecret);

    // Clear secret -> hot-reverts to Mock
    const clearRes = await fetch(`${baseUrl}/api/settings/connections/secret/OPENAI_API_KEY`, { method: "DELETE" });
    const cleared = (await clearRes.json()) as { connections: { provider: { isMock: boolean }; openai: { present: boolean } } };
    expect(cleared.connections.openai.present).toBe(false);
    expect(cleared.connections.provider.isMock).toBe(true);
  });
});
