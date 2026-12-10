import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { InMemoryPimBackend } from "../src/agent/tools/macos_pim.ts";
import { createWebTools } from "../src/agent/tools/web_tools.ts";
import { loadConfig } from "../src/config.ts";
import { classifyLocalSensitivity, inspectOutboundSearchArg } from "../src/kernel/tool_gateway.ts";
import { LocalFileSecretStore } from "../src/kernel/cred_broker.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { PermissionPolicyStore } from "../src/kernel/tool_gateway.ts";
import { SideEffectLedger } from "../src/kernel/tool_gateway.ts";
import { KernelToolGateway } from "../src/kernel/tool_gateway.ts";
import { type BootstrappedAssistant, bootstrapAssistant } from "../src/main.ts";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../migrations");
const tempDirs: string[] = [];
const apps: BootstrappedAssistant[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (apps.length > 0) apps.pop()!.shutdown();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("Zero-overhead local sensitivity classifier & automatic search egress", () => {
  test("Classifies everyday chat as personal, medical/ID/card as restricted, and API keys/passwords as secret", () => {
    expect(classifyLocalSensitivity("帮我查一下今天 Bun 1.4 的更新说明").level).toBe("personal");
    expect(classifyLocalSensitivity("我的订单号是 123456789012345678").level).toBe("personal");

    // Valid GB 11643-1999 test ID checksum (11010519491231002X)
    const idRes = classifyLocalSensitivity("我的身份证是 11010519491231002X");
    expect(idRes.level).toBe("restricted");
    expect(idRes.matchedSignals).toContain("身份证号");

    const medRes = classifyLocalSensitivity("帮我看看这份体检报告的诊断结果");
    expect(medRes.level).toBe("restricted");

    const secRes = classifyLocalSensitivity("我的 key 是 sk-proj-abcdefghijklmnopqrstuvwxyz9999");
    expect(secRes.level).toBe("secret");

    // Outbound search query check: clean public query passes; PII query blocked
    expect(inspectOutboundSearchArg(JSON.stringify({ query: "Bun 1.4 release notes" })).safeForExternalSearch).toBe(true);
    expect(inspectOutboundSearchArg(JSON.stringify({ query: "查一下 13812345678 是谁" })).safeForExternalSearch).toBe(false);
  });

  test("Normal personal chat allows clean web_search automatically while blocking PII queries and restricted sessions", async () => {
    const dataDir = makeTempDir("pa-auto-search-");
    const db = new KernelDatabase({ dataDir, migrationsDir: MIGRATIONS_DIR });
    const toolGw = new KernelToolGateway(db, new PermissionPolicyStore(db), new SideEffectLedger(db));
    const fakeFetch = (async () =>
      new Response('<a class="result__a" href="https://bun.sh">Bun Docs</a>', {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })) as unknown as typeof fetch;

    for (const t of createWebTools({
      fetchImpl: fakeFetch,
      ssrfOptions: { resolveDns: async () => ["93.184.216.34"] },
    })) {
      toolGw.registerTool(t);
    }

    const sess = db.createSession({ kind: "bot", title: "日常", dataClass: "personal" });

    // Clean public query inside normal `personal` chat -> auto-allowed!
    const ok = await toolGw.invoke(
      "web_search",
      { query: "Bun 1.4 new features" },
      { sessionId: sess.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(ok.execution.status).toBe("completed");

    // Query leaking phone number -> blocked automatically!
    const blockedPii = await toolGw.invoke(
      "web_search",
      { query: "13812345678 手机号归属地" },
      { sessionId: sess.id, channel: "web", contextDataClasses: ["personal"] }
    );
    expect(blockedPii.execution.status).toBe("failed");

    // Session already tainted `restricted` -> blocked even for clean query!
    const blockedRestricted = await toolGw.invoke(
      "web_search",
      { query: "Bun 1.4 new features" },
      { sessionId: sess.id, channel: "web", contextDataClasses: ["restricted"] }
    );
    expect(blockedRestricted.execution.status).toBe("failed");
    db.close();
  });

  test("HTTP autoClassify prompts lightweight confirmation on restricted messages and hard-blocks secrets pre-send", async () => {
    const dataDir = makeTempDir("pa-auto-http-");
    const config = loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {});
    const app = bootstrapAssistant(config, {
      provider: new MockModelProvider({ chunkDelayMs: 0 }),
      pimBackend: new InMemoryPimBackend(),
      secretStore: new LocalFileSecretStore(dataDir),
      disableBackgroundTimers: true,
    });
    apps.push(app);

    const sessionId = app.db.listSessions("bot")[0]!.id;

    // 1. Secret blocked pre-send (never hits model)
    const secRes = await fetch(`${app.server.url}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "password=MySuperSecret12345", autoClassify: true }),
    });
    expect(secRes.status).toBe(400);
    const secData = (await secRes.json()) as { blockedSecret: boolean };
    expect(secData.blockedSecret).toBe(true);

    // 2. Restricted triggers lightweight confirmation instead of sending immediately
    const restRes = await fetch(`${app.server.url}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "帮我解读一下我的体检报告和病历", autoClassify: true }),
    });
    expect(restRes.status).toBe(200);
    const restData = (await restRes.json()) as { needsRestrictedConfirm: boolean; matchedSignals: string[] };
    expect(restData.needsRestrictedConfirm).toBe(true);
    expect(restData.matchedSignals.length).toBeGreaterThan(0);

    // 3. After one-click confirmation, proceeds cleanly
    const confirmedRes = await fetch(`${app.server.url}/api/sessions/${sessionId}/messages?sync=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "帮我解读一下我的体检报告和病历",
        autoClassify: true,
        allowRestrictedModelEgress: true,
      }),
    });
    expect(confirmedRes.status).toBe(200);
    const confData = (await confirmedRes.json()) as { assistantMessage: { status: string; dataClass: string } };
    expect(confData.assistantMessage.status).toBe("committed");
    expect(confData.assistantMessage.dataClass).toBe("restricted");
  });
});
