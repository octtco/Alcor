import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KernelDatabase } from "../src/kernel/db.ts";
import { IndeterminateSideEffectError } from "../src/kernel/tool_gateway.ts";
import { DEFAULT_BOT_ID, type SessionRecord } from "../src/types.ts";
import {
  DeviceNodeHub,
  isLoopbackAddress,
  RemotePimError,
  type NodeSocketLike,
} from "../src/agent/orchestration/device_node_hub.ts";
import {
  ALCOR_NODE_PROTOCOL_VERSION,
  MAX_NODE_FRAME_BYTES,
  parseHubToNodeFrame,
  parseNodeToHubFrame,
  sanitizeNodeCapabilities,
  validateRemoteNodeId,
} from "../src/agent/orchestration/device_node_protocol.ts";
import { RemoteNodeExecutor } from "../src/agent/orchestration/executors/remote_node_executor.ts";
import { HubPimBackend } from "../src/agent/orchestration/remote_pim_backend.ts";
import { createPimTools, InMemoryPimBackend, MacOSPimBackend, type PimBackend } from "../src/agent/tools/macos_pim.ts";
import { AlcorNodeDaemon, buildNodeWebSocketUrl } from "../src/node/alcor_node_daemon.ts";
import { formatAlcorNodeCliHelp, parseAlcorNodeCliArgs } from "../src/node/alcor_node_cli.ts";

const migrationsDir = path.resolve(import.meta.dir, "..", "migrations");

interface TestContext {
  tmpDir: string;
  db: KernelDatabase;
  hub: DeviceNodeHub;
  cleanup: Array<() => void>;
}

const activeContexts: TestContext[] = [];

function createTestHub(options?: { staleTimeoutMs?: number; heartbeatIntervalMs?: number; now?: () => Date }): TestContext {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcor-p3-nodes-"));
  const db = new KernelDatabase({ dataDir: tmpDir, migrationsDir });
  const hub = new DeviceNodeHub(db, {
    heartbeatIntervalMs: options?.heartbeatIntervalMs ?? 5_000,
    staleTimeoutMs: options?.staleTimeoutMs ?? 15_000,
    now: options?.now,
  });
  const ctx: TestContext = { tmpDir, db, hub, cleanup: [] };
  activeContexts.push(ctx);
  return ctx;
}

class MockNodeSocket implements NodeSocketLike {
  public readonly sent: string[] = [];
  public closedCode: number | null = null;
  public closedReason: string | null = null;
  public closed = false;

  public send(data: string): void {
    if (this.closed) throw new Error("Socket is closed");
    this.sent.push(data);
  }

  public close(code?: number, reason?: string): void {
    this.closed = true;
    this.closedCode = code ?? 1000;
    this.closedReason = reason ?? "";
  }

  public parsedFrames(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

function makeWorkSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  const nowIso = new Date().toISOString();
  return {
    id: overrides.id ?? "sess_work_001",
    botId: DEFAULT_BOT_ID,
    kind: "work",
    title: overrides.title ?? "Implement Phase 3",
    status: "active",
    channel: "web",
    dataClass: overrides.dataClass ?? "personal",
    revision: 1,
    taskRevision: 1,
    taskSpecJson: overrides.taskSpecJson ?? JSON.stringify({ goal: "Test task", nodeId: "mac-studio", nodePolicy: "pinned_node", acpAgentId: "agy" }),
    lockedSlot: null,
    lockedProvider: null,
    lockedModel: null,
    spaceId: null,
    isPrimary: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

function startHubWsServer(
  hub: DeviceNodeHub,
  opts: { hubApiToken?: string } = {},
): {
  url: string;
  observedUpgradeRequests: Array<{ url: string; authHeader: string | null }>;
  stop: () => void;
} {
  const observedUpgradeRequests: Array<{ url: string; authHeader: string | null }> = [];
  let connCounter = 0;

  interface NodeWsData {
    connectionId: string;
    auth: { authKind: "hub_token" | "node_token" | "open_local"; boundNodeId: string | null };
  }

  const server = Bun.serve<NodeWsData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname !== "/ws/node") return new Response("Not Found", { status: 404 });
      if (url.searchParams.has("token")) {
        return Response.json(
          { error: "Node bearer token must be sent in the Authorization: Bearer header, not URL query string." },
          { status: 400 },
        );
      }
      const authHeader = req.headers.get("Authorization");
      observedUpgradeRequests.push({ url: req.url, authHeader });
      const bearerToken = authHeader?.startsWith("Bearer ")
        ? authHeader.slice(7).trim() || null
        : null;
      const nodeIdHint = url.searchParams.get("nodeId");
      const remoteAddress = srv.requestIP(req)?.address ?? null;
      const isProxied =
        req.headers.has("x-forwarded-for")
        || req.headers.has("forwarded")
        || req.headers.has("x-real-ip");
      const auth = hub.authenticateConnection({
        bearerToken,
        nodeIdHint,
        hubApiToken: opts.hubApiToken ?? null,
        remoteAddress,
        isProxied,
      });
      if (!auth.ok) {
        return Response.json({ error: auth.error }, { status: auth.status });
      }
      const connectionId = `ws_node_${++connCounter}`;
      const ok = srv.upgrade(req, {
        data: {
          connectionId,
          auth: { authKind: auth.authKind, boundNodeId: auth.boundNodeId },
        },
      });
      return ok ? undefined : new Response("Upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        hub.attachSocket(ws.data.connectionId, ws, ws.data.auth);
      },
      message(ws, msg) {
        const raw = typeof msg === "string" ? msg : Buffer.from(msg).toString("utf8");
        hub.handleMessage(ws.data.connectionId, raw);
      },
      close(ws, _code, reason) {
        hub.detachSocket(ws.data.connectionId, reason || "WebSocket closed");
      },
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    observedUpgradeRequests,
    stop: () => server.stop(true),
  };
}

afterEach(() => {
  while (activeContexts.length > 0) {
    const ctx = activeContexts.pop()!;
    for (const fn of ctx.cleanup.reverse()) {
      try {
        fn();
      } catch {
        // Ignore teardown errors during test cleanup.
      }
    }
    try {
      ctx.hub.dispose();
    } catch {
      // Ignore hub dispose errors during test cleanup.
    }
    try {
      ctx.db.close();
    } catch {
      // Ignore db close errors during test cleanup.
    }
    try {
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp dir removal errors.
    }
  }
});

describe("Phase 3 Device Node Protocol", () => {
  test("validateRemoteNodeId enforces character rules and blocks 'local' spoofing case-insensitively", () => {
    expect(validateRemoteNodeId("mac-studio")).toEqual({ ok: true, nodeId: "mac-studio" });
    expect(validateRemoteNodeId("linux_gpu.01")).toEqual({ ok: true, nodeId: "linux_gpu.01" });
    expect(validateRemoteNodeId("local").ok).toBe(false);
    expect(validateRemoteNodeId("LOCAL").ok).toBe(false);
    expect(validateRemoteNodeId(" LoCaL ").ok).toBe(false);
    expect(validateRemoteNodeId("").ok).toBe(false);
    expect(validateRemoteNodeId("-leading-dash").ok).toBe(false);
    expect(validateRemoteNodeId("../escape").ok).toBe(false);
    expect(validateRemoteNodeId("a".repeat(81)).ok).toBe(false);
    expect(validateRemoteNodeId(123).ok).toBe(false);
  });

  test("sanitizeNodeCapabilities filters valid agents, deduplicates, and strips inline secrets", () => {
    const fakeOpenAiKey = `sk-proj-${"A".repeat(28)}`;
    const fakeNodeTok = `alcor_node_${"ab".repeat(24)}`;
    const cap = sanitizeNodeCapabilities({
      pim: true,
      worktree: true,
      workspaceRoot: `/Users/dev/project\nBearer ${fakeNodeTok}`,
      acpAgents: [
        {
          agentId: "agy",
          available: true,
          authenticated: true,
          version: `1.2.3 ${fakeOpenAiKey}`,
          binaryPath: "/opt/homebrew/bin/agy",
          detail: `ready\n-----BEGIN RSA PRIVATE KEY-----\nsecret`,
        },
        {
          agentId: "agy", // duplicate should be skipped
          available: false,
          authenticated: false,
          version: "9.9.9",
        },
        {
          agentId: "unknown_evil_agent", // invalid preset should be filtered
          available: true,
          authenticated: true,
          version: "1.0",
        },
        {
          agentId: "claude_code",
          available: true,
          authenticated: false,
          version: "2.0.1",
        },
      ],
    });

    expect(cap.pim).toBe(true);
    expect(cap.worktree).toBe(true);
    expect(cap.workspaceRoot).not.toContain(fakeNodeTok);
    expect(cap.workspaceRoot).not.toContain("\n");
    expect(cap.acpAgents).toHaveLength(2);
    expect(cap.acpAgents[0]?.agentId).toBe("agy");
    expect(cap.acpAgents[0]?.version).not.toContain(fakeOpenAiKey);
    expect(cap.acpAgents[0]?.detail).not.toContain("PRIVATE KEY");
    expect(cap.acpAgents[0]?.detail).not.toContain("\n");
    expect(cap.acpAgents[1]?.agentId).toBe("claude_code");
  });

  test("frame parsers enforce MAX_NODE_FRAME_BYTES and strict field validation", () => {
    const huge = JSON.stringify({ type: "node.heartbeat", ts: "x".repeat(MAX_NODE_FRAME_BYTES + 10) });
    expect(parseNodeToHubFrame(huge).ok).toBe(false);
    expect(parseHubToNodeFrame(huge).ok).toBe(false);

    const localSpoof = parseNodeToHubFrame(JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "local",
      platform: "macos",
      capabilities: { acpAgents: [], pim: true, worktree: true },
    }));
    expect(localSpoof.ok).toBe(false);

    const badPim = parseHubToNodeFrame(JSON.stringify({
      type: "hub.pim_request",
      requestId: "req_1",
      method: "deleteAllCalendars",
      params: {},
    }));
    expect(badPim.ok).toBe(false);

    const goodDispatch = parseHubToNodeFrame(JSON.stringify({
      type: "hub.task_dispatch",
      taskId: "rtask_1",
      workSessionId: "sess_1",
      prompt: "Fix bug",
      dataClass: "personal",
      agentId: "agy",
    }));
    expect(goodDispatch.ok).toBe(true);
  });
});

describe("Phase 3 DeviceNodeHub Auth, Lifecycle, Reaper & Routing", () => {
  test("per-node token issuance hashes salted tokens, never persists plaintext, and blocks spoofing & revocation", async () => {
    const { tmpDir, db, hub } = createTestHub();

    // isLoopbackAddress accepts ONLY canonical loopback addresses.
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress(" LOCALHOST ")).toBe(true);
    expect(isLoopbackAddress("192.168.1.50")).toBe(false);
    expect(isLoopbackAddress("203.0.113.10")).toBe(false);
    expect(isLoopbackAddress("127.0.0.2")).toBe(false);
    expect(isLoopbackAddress(null)).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);

    // Fresh hub with no hubApiToken and no paired nodes allows open_local ONLY for non-proxied loopback.
    expect(hub.authenticateConnection({ remoteAddress: "127.0.0.1" })).toEqual({ ok: true, authKind: "open_local", boundNodeId: null });
    expect(hub.authenticateConnection({ remoteAddress: "::1" })).toEqual({ ok: true, authKind: "open_local", boundNodeId: null });
    expect(hub.authenticateConnection({ remoteAddress: "::ffff:127.0.0.1" })).toEqual({ ok: true, authKind: "open_local", boundNodeId: null });
    expect(hub.authenticateConnection({ remoteAddress: "localhost" })).toEqual({ ok: true, authKind: "open_local", boundNodeId: null });
    // Missing, non-loopback, or proxied clients MUST fail closed with 401.
    expect(hub.authenticateConnection({})).toMatchObject({ ok: false, status: 401 });
    expect(hub.authenticateConnection({ remoteAddress: null })).toMatchObject({ ok: false, status: 401 });
    expect(hub.authenticateConnection({ remoteAddress: "192.168.1.50" })).toMatchObject({ ok: false, status: 401 });
    expect(hub.authenticateConnection({ remoteAddress: "203.0.113.10" })).toMatchObject({ ok: false, status: 401 });
    expect(hub.authenticateConnection({ remoteAddress: "127.0.0.1", isProxied: true })).toMatchObject({ ok: false, status: 401 });

    // Cannot issue or revoke reserved 'local'.
    expect(() => hub.issueNodeToken({ nodeId: "local" })).toThrow();
    expect(() => hub.issueNodeToken({ nodeId: "LOCAL" })).toThrow();
    expect(() => hub.revokeNode("local")).toThrow();

    const issuedA = hub.issueNodeToken({ nodeId: "mac-a", label: "Mac Studio A" });
    expect(issuedA.token).toMatch(/^alcor_node_[0-9a-f]{48}$/);
    expect(issuedA.tokenMasked).not.toBe(issuedA.token);

    // Zero plaintext token in state.json or audit.jsonl!
    const stateRaw = fs.readFileSync(path.join(tmpDir, "state.json"), "utf8");
    const auditRaw = fs.readFileSync(path.join(tmpDir, "audit.jsonl"), "utf8");
    expect(stateRaw).not.toContain(issuedA.token);
    expect(auditRaw).not.toContain(issuedA.token);

    // Unauthenticated connection now rejected with 401 even from loopback.
    expect(hub.authenticateConnection({ remoteAddress: "127.0.0.1" })).toMatchObject({ ok: false, status: 401 });
    expect(hub.authenticateConnection({ bearerToken: "wrong-token", remoteAddress: "127.0.0.1" })).toMatchObject({ ok: false, status: 401 });

    // Valid node token passes (including over non-loopback / reverse proxy), mismatched nodeIdHint fails 403.
    expect(hub.authenticateConnection({ bearerToken: issuedA.token, nodeIdHint: "mac-a", remoteAddress: "203.0.113.10", isProxied: true })).toEqual({
      ok: true,
      authKind: "node_token",
      boundNodeId: "mac-a",
    });
    expect(hub.authenticateConnection({ bearerToken: issuedA.token, nodeIdHint: "mac-b" })).toMatchObject({
      ok: false,
      status: 403,
    });

    // Hub API token also authenticates when provided.
    expect(hub.authenticateConnection({ bearerToken: "hub-secret-123", hubApiToken: "hub-secret-123" })).toEqual({
      ok: true,
      authKind: "hub_token",
      boundNodeId: null,
    });

    // Spoofing mac-b in node.hello while authenticated with mac-a token is fatally rejected.
    const spoofSock = new MockNodeSocket();
    hub.attachSocket("conn_spoof", spoofSock, { authKind: "node_token", boundNodeId: "mac-a" });
    hub.handleMessage("conn_spoof", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-b",
      platform: "macos",
      capabilities: { acpAgents: [], pim: true, worktree: true },
    }));
    expect(spoofSock.closed).toBe(true);
    expect(spoofSock.closedCode).toBe(4003);
    expect(spoofSock.parsedFrames()[0]).toMatchObject({ type: "hub.error", code: "NODE_ID_MISMATCH", fatal: true });
    expect(hub.isNodeOnline("mac-b")).toBe(false);

    // Connect legitimately as mac-a and dispatch an in-flight task + PIM call, then revoke!
    const sockA = new MockNodeSocket();
    hub.attachSocket("conn_a", sockA, { authKind: "node_token", boundNodeId: "mac-a" });
    hub.handleMessage("conn_a", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-a",
      platform: "macos",
      capabilities: {
        acpAgents: [{ agentId: "agy", available: true, authenticated: true, version: "1.0" }],
        pim: true,
        worktree: true,
      },
    }));
    expect(hub.isNodeOnline("mac-a")).toBe(true);

    const taskPromise = hub.dispatchTask("mac-a", {
      taskId: "task_in_flight",
      workSessionId: "sess_1",
      prompt: "run tests",
      dataClass: "personal",
    });
    const pimPromise = hub.callPimOnMacNode("listUpcomingEvents", { daysAhead: 3 });

    const revRes = hub.revokeNode("mac-a", "Lost laptop");
    expect(revRes).toEqual({ revoked: true, disconnected: true });
    expect(sockA.closed).toBe(true);
    expect(sockA.closedCode).toBe(4003);
    expect(hub.isNodeOnline("mac-a")).toBe(false);

    // In-flight task and PIM call settle cleanly immediately.
    const taskOutcome = await taskPromise;
    expect(taskOutcome.ok).toBe(false);
    expect(taskOutcome.disconnected).toBe(true);

    await expect(pimPromise).rejects.toThrow(RemotePimError);
    try {
      await pimPromise;
    } catch (err) {
      expect((err as RemotePimError).code).toBe("NODE_PIM_DISCONNECTED");
    }

    // Reconnect attempt is rejected (403 with nodeIdHint, 401 with old token, fatal 4003 via hub_token hello).
    expect(hub.authenticateConnection({ bearerToken: issuedA.token, nodeIdHint: "mac-a" })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(hub.authenticateConnection({ bearerToken: issuedA.token })).toMatchObject({
      ok: false,
      status: 401,
    });
    const hubTokSock = new MockNodeSocket();
    hub.attachSocket("conn_hub_revoked", hubTokSock, { authKind: "hub_token", boundNodeId: null });
    hub.handleMessage("conn_hub_revoked", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-a",
      platform: "macos",
      capabilities: { acpAgents: [], pim: false, worktree: false },
    }));
    expect(hubTokSock.closedCode).toBe(4003);
    expect(db.listAuditEvents(10).some((e) => e.eventType === "node.revoked")).toBe(true);
  });

  test("reconnect takeover cleanly supersedes old socket without false offline, and reapStaleNodes writes 0 times on no-op", () => {
    let nowMs = Date.parse("2026-12-20T12:00:00.000Z");
    const { db, hub } = createTestHub({
      staleTimeoutMs: 10_000,
      now: () => new Date(nowMs),
    });

    const events: string[] = [];
    hub.subscribe({
      onNodeOnline: (n) => events.push(`online:${n.nodeId}`),
      onNodeOffline: (id) => events.push(`offline:${id}`),
    });

    // Zero remote nodes -> empty prompt block.
    expect(hub.renderNodesForPrompt()).toBe("");

    const sock1 = new MockNodeSocket();
    hub.attachSocket("conn_1", sock1, { authKind: "open_local", boundNodeId: null });
    hub.handleMessage("conn_1", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-studio",
      label: "Studio",
      platform: "macos",
      capabilities: {
        acpAgents: [{ agentId: "agy", available: true, authenticated: true, version: "1.5" }],
        pim: true,
        worktree: true,
      },
    }));
    expect(hub.isNodeOnline("mac-studio")).toBe(true);
    expect(hub.renderNodesForPrompt()).toContain("[DEVICE NODES]");
    expect(hub.renderNodesForPrompt()).toContain("mac-studio");
    expect(hub.renderNodesForPrompt()).toContain("[/DEVICE NODES]");

    // Second socket takes over the same nodeId before sock1's close callback fires.
    const sock2 = new MockNodeSocket();
    hub.attachSocket("conn_2", sock2, { authKind: "open_local", boundNodeId: null });
    hub.handleMessage("conn_2", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-studio",
      label: "Studio",
      platform: "macos",
      capabilities: {
        acpAgents: [{ agentId: "agy", available: true, authenticated: true, version: "1.5" }],
        pim: true,
        worktree: true,
      },
    }));
    expect(sock1.closed).toBe(true);
    expect(sock1.closedCode).toBe(4001);

    // Late detach of superseded socket MUST NOT trigger offline.
    hub.detachSocket("conn_1", "Closed after supersede");
    expect(hub.isNodeOnline("mac-studio")).toBe(true);
    expect(events.filter((e) => e === "offline:mac-studio")).toHaveLength(0);

    // Spy on db.setState to verify 0 disk writes on heartbeat no-op and reapStaleNodes no-op.
    let setStateCalls = 0;
    const origSetState = db.setState.bind(db);
    db.setState = (key: string, value: string) => {
      setStateCalls += 1;
      origSetState(key, value);
    };

    nowMs += 5_000;
    hub.handleMessage("conn_2", JSON.stringify({ type: "node.heartbeat", ts: new Date(nowMs).toISOString() }));
    expect(hub.reapStaleNodes(new Date(nowMs))).toEqual([]);
    expect(setStateCalls).toBe(0);

    // Advance past staleTimeoutMs -> reaps mac-studio.
    nowMs += 15_000;
    const reaped = hub.reapStaleNodes(new Date(nowMs));
    expect(reaped).toEqual(["mac-studio"]);
    expect(sock2.closedCode).toBe(4002);
    expect(hub.isNodeOnline("mac-studio")).toBe(false);
    expect(events).toContain("offline:mac-studio");
  });

  test("resolveTargetNode handles local, pinned_node, and any_online policies accurately", async () => {
    const { hub } = createTestHub();

    // local policy always routes locally.
    expect(hub.resolveTargetNode({ nodePolicy: "local" })).toEqual({
      status: "ready",
      targetNodeId: "local",
      isLocal: true,
    });

    // pinned_node for offline paired node -> offline.
    hub.issueNodeToken({ nodeId: "mac-a" });
    hub.issueNodeToken({ nodeId: "mac-b" });
    hub.issueNodeToken({ nodeId: "mac-revoked" });
    hub.revokeNode("mac-revoked");

    expect(hub.resolveTargetNode({ nodeId: "mac-a", nodePolicy: "pinned_node", agentId: "agy" })).toMatchObject({
      status: "offline",
      targetNodeId: "mac-a",
    });
    expect(hub.resolveTargetNode({ nodeId: "mac-revoked", nodePolicy: "pinned_node", agentId: "agy" })).toMatchObject({
      status: "unavailable",
      targetNodeId: "mac-revoked",
    });

    // any_online with no local agent and no online remote nodes -> offline.
    expect(hub.resolveTargetNode({
      nodePolicy: "any_online",
      agentId: "agy",
      localHasAgent: () => false,
    })).toMatchObject({ status: "offline", targetNodeId: "any_online" });

    // Bring mac-a (agy only) and mac-b (agy + claude_code) online.
    const sockA = new MockNodeSocket();
    hub.attachSocket("c_a", sockA, { authKind: "node_token", boundNodeId: "mac-a" });
    hub.handleMessage("c_a", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-a",
      platform: "macos",
      capabilities: {
        acpAgents: [{ agentId: "agy", available: true, authenticated: true, version: "1.0" }],
        pim: true,
        worktree: true,
      },
    }));

    // Dispatch a genuine in-flight task to mac-a so its activeTaskCount === 1.
    const busyTask = hub.dispatchTask("mac-a", {
      taskId: "busy_task_1",
      workSessionId: "sess_busy_1",
      prompt: "Keep mac-a busy",
      dataClass: "personal",
      agentId: "agy",
    });

    const sockB = new MockNodeSocket();
    hub.attachSocket("c_b", sockB, { authKind: "node_token", boundNodeId: "mac-b" });
    hub.handleMessage("c_b", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-b",
      platform: "macos",
      capabilities: {
        acpAgents: [
          { agentId: "agy", available: true, authenticated: true, version: "1.0" },
          { agentId: "claude_code", available: true, authenticated: true, version: "2.0" },
        ],
        pim: true,
        worktree: true,
      },
    }));

    // pinned_node online without claude_code -> unavailable.
    expect(hub.resolveTargetNode({ nodeId: "mac-a", nodePolicy: "pinned_node", agentId: "claude_code" })).toMatchObject({
      status: "unavailable",
      targetNodeId: "mac-a",
    });
    // pinned_node online with claude_code -> ready.
    expect(hub.resolveTargetNode({ nodeId: "mac-b", nodePolicy: "pinned_node", agentId: "claude_code" })).toEqual({
      status: "ready",
      targetNodeId: "mac-b",
      isLocal: false,
    });

    // any_online picks lowest activeTaskCount (mac-b has 0 vs mac-a has 1).
    expect(hub.resolveTargetNode({
      nodePolicy: "any_online",
      agentId: "agy",
      localHasAgent: () => false,
    })).toEqual({
      status: "ready",
      targetNodeId: "mac-b",
      isLocal: false,
    });

    // Tie-break prefers local when localHasAgent returns true (both 0 tasks).
    expect(hub.resolveTargetNode({
      nodePolicy: "any_online",
      agentId: "agy",
      localHasAgent: () => true,
    })).toEqual({
      status: "ready",
      targetNodeId: "local",
      isLocal: true,
    });

    hub.cancelTask("busy_task_1", "Test cleanup");
    await busyTask;
  });
});

describe("Phase 3 Live AlcorNodeDaemon <-> Bun.serve + RemoteNodeExecutor + HubPimBackend", () => {
  test("live task dispatch, progress events, steer, cancel, mid-task disconnect, and V05 restricted guard", async () => {
    const ctx = createTestHub();
    const { hub } = ctx;
    const issued = hub.issueNodeToken({ nodeId: "mac-studio", label: "Mac Studio" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    const receivedSteers: string[] = [];
    const longTaskGate: { resolve: (() => void) | null } = { resolve: null };
    let longTaskAborted = false;

    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-studio",
      label: "Mac Studio",
      token: issued.token,
      platform: "macos",
      workspaceRoot: "/tmp/workspace",
      enablePim: false,
      heartbeatIntervalMs: 1_000,
      reconnectBaseMs: 100,
      probeAcpCapabilities: () => [
        { agentId: "agy", available: true, authenticated: true, version: "1.4.0", binaryPath: "/usr/local/bin/agy" },
      ],
      taskRunner: async (dispatch, runCtx) => {
        if (dispatch.prompt.includes("FAST_TASK")) {
          runCtx.emitEvent({ toolName: "edit_file", stepState: "running" });
          runCtx.emitEvent({ textDelta: "Working on patch..." });
          return {
            ok: true,
            outputText: "Patched successfully on mac-studio.",
            aborted: false,
            stopReason: "end_turn",
            agentId: dispatch.agentId ?? "agy",
            worktreePath: "/tmp/wt/mac-studio",
            worktreeBranch: "alcor/task-1",
            headSha: "deadbeef",
            changedFiles: ["src/foo.ts"],
            diffSummary: "1 file changed",
          };
        }

        if (dispatch.prompt.includes("STEER_TASK")) {
          runCtx.onSteer(async (note) => {
            receivedSteers.push(note);
            return { accepted: true, stopReason: "end_turn" };
          });
          await new Promise<void>((resolve) => {
            longTaskGate.resolve = resolve;
            runCtx.signal.addEventListener("abort", () => {
              longTaskAborted = true;
              resolve();
            }, { once: true });
          });
          return {
            ok: !runCtx.signal.aborted,
            outputText: runCtx.signal.aborted ? "" : `Steered with: ${receivedSteers.join(",")}`,
            aborted: runCtx.signal.aborted,
            agentId: "agy",
          };
        }

        // Wait until cancelled or disconnected
        await new Promise<void>((resolve) => {
          runCtx.signal.addEventListener("abort", () => {
            longTaskAborted = true;
            resolve();
          }, { once: true });
        });
        return { ok: false, outputText: "", aborted: true };
      },
    });
    ctx.cleanup.push(() => daemon.stop());

    daemon.start();
    await daemon.waitUntilConnected(5_000);
    expect(hub.isNodeOnline("mac-studio")).toBe(true);

    // Verify token was passed via Authorization header and NEVER leaked into URL query params!
    expect(srv.observedUpgradeRequests.length).toBeGreaterThanOrEqual(1);
    expect(srv.observedUpgradeRequests[0]?.authHeader).toBe(`Bearer ${issued.token}`);
    expect(srv.observedUpgradeRequests[0]?.url).not.toContain(issued.token);
    expect(srv.observedUpgradeRequests[0]?.url).toContain("nodeId=mac-studio");

    const executor = new RemoteNodeExecutor(hub);
    const progressEvents: Array<{ toolName?: string; textDelta?: string }> = [];

    // 1. V05 Restricted data guard blocks unauthorized remote dispatch without touching the node.
    const blockedRes = await executor.execute({
      workSession: makeWorkSession({ id: "sess_restricted", dataClass: "restricted" }),
      prompt: "FAST_TASK secret payload",
      dataClass: "restricted",
      nodeId: "mac-studio",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });
    expect(blockedRes.error).toContain("V05");
    expect(blockedRes.deviceOffline).toBeUndefined();

    // 2. Normal fast task succeeds with progress events and worktree metadata.
    const okRes = await executor.execute({
      workSession: makeWorkSession({ id: "sess_fast" }),
      prompt: "FAST_TASK build feature",
      dataClass: "personal",
      nodeId: "mac-studio",
      nodePolicy: "pinned_node",
      agentId: "agy",
      onProgress: (ev) => progressEvents.push(ev),
    });
    expect(okRes.error).toBeUndefined();
    expect(okRes.outputText).toBe("Patched successfully on mac-studio.");
    expect(okRes.nodeId).toBe("mac-studio");
    expect(okRes.worktreePath).toBe("/tmp/wt/mac-studio");
    expect(okRes.worktreeBranch).toBe("alcor/task-1");
    expect(okRes.headSha).toBe("deadbeef");
    expect(okRes.changedFiles).toEqual(["src/foo.ts"]);
    expect(progressEvents.some((e) => e.toolName === "edit_file")).toBe(true);
    expect(progressEvents.some((e) => e.textDelta === "Working on patch...")).toBe(true);

    // 3. Live steer awaits real node.steer_ack.
    const steerSession = makeWorkSession({ id: "sess_steer" });
    const steerExecPromise = executor.execute({
      workSession: steerSession,
      prompt: "STEER_TASK long work",
      dataClass: "personal",
      nodeId: "mac-studio",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });

    // Wait briefly until daemon registers active task.
    for (let i = 0; i < 40 && daemon.getState().activeTaskIds.length === 0; i += 1) {
      await Bun.sleep(20);
    }
    const steerAck = await executor.steer("sess_steer", "Also add unit tests");
    expect(steerAck).toEqual({ accepted: true, stopReason: "end_turn" });
    expect(await executor.steer("nonexistent_sess", "hello")).toEqual({ accepted: false });

    longTaskGate.resolve?.();
    const steerResult = await steerExecPromise;
    expect(steerResult.outputText).toContain("Also add unit tests");

    // 4. Live cancel aborts remote task cleanly.
    longTaskAborted = false;
    const cancelExecPromise = executor.execute({
      workSession: makeWorkSession({ id: "sess_cancel" }),
      prompt: "CANCEL_ME",
      dataClass: "personal",
      nodeId: "mac-studio",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });
    for (let i = 0; i < 40 && daemon.getState().activeTaskIds.length === 0; i += 1) {
      await Bun.sleep(20);
    }
    expect(executor.cancel("sess_cancel")).toBe(true);
    const cancelResult = await cancelExecPromise;
    expect(cancelResult.aborted).toBe(true);
    for (let i = 0; i < 40 && !longTaskAborted; i += 1) {
      await Bun.sleep(20);
    }
    expect(longTaskAborted).toBe(true);

    // 5. Mid-task disconnect cleanly settles with deviceOffline: true without hanging!
    const disconnectExecPromise = executor.execute({
      workSession: makeWorkSession({ id: "sess_drop" }),
      prompt: "WAIT_FOR_DROP",
      dataClass: "personal",
      nodeId: "mac-studio",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });
    for (let i = 0; i < 40 && daemon.getState().activeTaskIds.length === 0; i += 1) {
      await Bun.sleep(20);
    }
    daemon.stop();
    const droppedResult = await disconnectExecPromise;
    expect(droppedResult.deviceOffline).toBe(true);
    expect(droppedResult.waitingForNodeId).toBe("mac-studio");
    expect(droppedResult.aborted).toBe(false);
  });

  test("HubPimBackend proxies all 6 PIM methods to online macOS node, handles offline error, and throws IndeterminateSideEffectError on mid-write disconnect", async () => {
    const ctx = createTestHub();
    const { hub } = ctx;
    const hubPim = new HubPimBackend(hub);
    expect(hubPim.backendName).toBe("remote_mac_node_pim");

    // Offline Mac -> clear Chinese offline error (NOT IndeterminateSideEffectError).
    await expect(hubPim.listUpcomingEvents(7)).rejects.toThrow(/Mac 设备当前离线/);
    await expect(
      hubPim.createCalendarEvent({
        title: "Offline test",
        startIso: "2026-12-21T10:00:00Z",
        endIso: "2026-12-21T11:00:00Z",
      }),
    ).rejects.toThrow(/Mac 设备当前离线/);

    // Connect a macOS daemon backed by InMemoryPimBackend.
    const issued = hub.issueNodeToken({ nodeId: "mac-pim", label: "MacBook Pro" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    const memoryPim = new InMemoryPimBackend();
    const startIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const endIso = new Date(Date.now() + 3 * 3600_000).toISOString();

    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-pim",
      label: "MacBook Pro",
      token: issued.token,
      platform: "macos",
      pimBackend: memoryPim,
      probeAcpCapabilities: () => [],
    });
    ctx.cleanup.push(() => daemon.stop());
    daemon.start();
    await daemon.waitUntilConnected(5_000);
    expect(hub.hasOnlineMacPimNode()).toBe(true);

    // Create & list calendar events through HubPimBackend.
    const createdEvt = await hubPim.createCalendarEvent({
      calendarName: "Work",
      title: "Architecture Review",
      startIso,
      endIso,
      notes: "Phase 3",
    });
    expect(createdEvt.title).toBe("Architecture Review");
    const listedEvents = await hubPim.listUpcomingEvents(7);
    expect(listedEvents).toHaveLength(1);
    expect(listedEvents[0]?.id).toBe(createdEvt.id);

    // Upsert, list, find, and complete Agent Inbox reminders.
    const upserted = await hubPim.upsertAgentInboxReminder({
      title: "Buy coffee beans",
      notes: "Single origin",
      idempotencyKey: "rem_key_001",
    });
    expect(upserted.deduplicated).toBe(false);
    expect(upserted.item.agentTag).toBe("[PA-KEY:rem_key_001]");

    const listedRems = await hubPim.listAgentInboxReminders();
    expect(listedRems).toHaveLength(1);

    const found = await hubPim.findAgentInboxByTag("[PA-KEY:rem_key_001]");
    expect(found?.id).toBe(upserted.item.id);

    const completed = await hubPim.completeAgentInboxReminder("[PA-KEY:rem_key_001]");
    expect(completed).toEqual({ updated: true });
    expect(await hubPim.listAgentInboxReminders()).toHaveLength(0);

    // Mid-write disconnect on mutating calls MUST throw IndeterminateSideEffectError,
    // while mid-read disconnect throws a regular Error (NOT IndeterminateSideEffectError).
    const writeGate: { resolve: (() => void) | null } = { resolve: null };
    const upsertGate: { resolve: (() => void) | null } = { resolve: null };
    const completeGate: { resolve: (() => void) | null } = { resolve: null };
    const readGate: { resolve: (() => void) | null } = { resolve: null };
    const stallingPim: typeof memoryPim = Object.assign(Object.create(Object.getPrototypeOf(memoryPim)), memoryPim, {
      async createCalendarEvent() {
        await new Promise<void>((resolve) => {
          writeGate.resolve = resolve;
        });
        return createdEvt;
      },
      async upsertAgentInboxReminder() {
        await new Promise<void>((resolve) => {
          upsertGate.resolve = resolve;
        });
        return upserted;
      },
      async completeAgentInboxReminder() {
        await new Promise<void>((resolve) => {
          completeGate.resolve = resolve;
        });
        return { updated: true };
      },
      async listUpcomingEvents() {
        await new Promise<void>((resolve) => {
          readGate.resolve = resolve;
        });
        return [];
      },
    });

    daemon.stop();
    const daemon2 = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-pim",
      label: "MacBook Pro",
      token: issued.token,
      platform: "macos",
      pimBackend: stallingPim,
      probeAcpCapabilities: () => [],
    });
    ctx.cleanup.push(() => daemon2.stop());
    daemon2.start();
    await daemon2.waitUntilConnected(5_000);

    const pendingWrite = hubPim.createCalendarEvent({
      title: "Mid-disconnect write",
      startIso,
      endIso,
    });
    const pendingUpsert = hubPim.upsertAgentInboxReminder({
      title: "Mid-disconnect reminder",
      idempotencyKey: "rem_drop_1",
    });
    const pendingComplete = hubPim.completeAgentInboxReminder("[PA-KEY:rem_drop_1]");
    const pendingRead = hubPim.listUpcomingEvents(7);
    for (
      let i = 0;
      i < 40 && (!writeGate.resolve || !upsertGate.resolve || !completeGate.resolve || !readGate.resolve);
      i += 1
    ) {
      await Bun.sleep(20);
    }
    daemon2.stop();
    writeGate.resolve?.();
    upsertGate.resolve?.();
    completeGate.resolve?.();
    readGate.resolve?.();

    for (const pendingMut of [pendingWrite, pendingUpsert, pendingComplete]) {
      let caughtMut: unknown = null;
      try {
        await pendingMut;
      } catch (err) {
        caughtMut = err;
      }
      expect(caughtMut).toBeInstanceOf(IndeterminateSideEffectError);
    }

    let caughtRead: unknown = null;
    try {
      await pendingRead;
    } catch (err) {
      caughtRead = err;
    }
    expect(caughtRead).toBeInstanceOf(Error);
    expect(caughtRead).not.toBeInstanceOf(IndeterminateSideEffectError);
  });

  test("revoking a live AlcorNodeDaemon immediately disconnects with 4003 and halts reconnect loop", async () => {
    const ctx = createTestHub();
    const { hub } = ctx;
    const issued = hub.issueNodeToken({ nodeId: "mac-revoke-live" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-revoke-live",
      token: issued.token,
      platform: "macos",
      enablePim: false,
      reconnectBaseMs: 50,
      reconnectMaxMs: 100,
      probeAcpCapabilities: () => [],
    });
    ctx.cleanup.push(() => daemon.stop());
    daemon.start();
    await daemon.waitUntilConnected(5_000);

    const reqCountBefore = srv.observedUpgradeRequests.length;
    hub.revokeNode("mac-revoke-live", "Security revocation");

    for (let i = 0; i < 40 && !daemon.getState().stopped; i += 1) {
      await Bun.sleep(20);
    }
    expect(daemon.getState().stopped).toBe(true);
    expect(daemon.getState().connected).toBe(false);

    // Wait past several reconnect intervals and confirm zero reconnect attempts occurred.
    await Bun.sleep(250);
    expect(srv.observedUpgradeRequests.length).toBe(reqCountBefore);

    // Starting a brand new daemon for the already-revoked node gets HTTP 403 and stops immediately without hammering.
    const daemonRevokedReconnect = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-revoke-live",
      token: issued.token,
      platform: "macos",
      enablePim: false,
      reconnectBaseMs: 50,
      reconnectMaxMs: 100,
      probeAcpCapabilities: () => [],
    });
    ctx.cleanup.push(() => daemonRevokedReconnect.stop());
    daemonRevokedReconnect.start();
    await expect(daemonRevokedReconnect.waitUntilConnected(2_000)).rejects.toThrow(/403/);
    const reqsAfterReject = srv.observedUpgradeRequests.length;
    await Bun.sleep(250);
    expect(srv.observedUpgradeRequests.length).toBe(reqsAfterReject);
    expect(daemonRevokedReconnect.getState().stopped).toBe(true);
  });

  test("CLI argument parsing and WebSocket URL builder work cleanly", () => {
    expect(buildNodeWebSocketUrl("http://10.0.0.5:8787", "mac-studio")).toBe("ws://10.0.0.5:8787/ws/node?nodeId=mac-studio");
    expect(buildNodeWebSocketUrl("https://hub.example.com/alcor/", "mac-studio")).toBe("wss://hub.example.com/alcor/ws/node?nodeId=mac-studio");
    expect(buildNodeWebSocketUrl("wss://hub.example.com/ws/node", "mac-studio")).toBe("wss://hub.example.com/ws/node?nodeId=mac-studio");

    const parsed = parseAlcorNodeCliArgs(
      ["--hub", "https://hub.example.com", "--node-id=mac-studio", "--label", "Mac Studio", "--token", "alcor_node_abc", "--workspace", "/tmp/w", "--no-pim"],
      {},
    );
    expect(parsed).toEqual({
      hubUrl: "https://hub.example.com",
      nodeId: "mac-studio",
      label: "Mac Studio",
      token: "alcor_node_abc",
      workspaceRoot: "/tmp/w",
      enablePim: false,
      help: false,
    });

    const fromEnv = parseAlcorNodeCliArgs([], {
      ALCOR_HUB_URL: "http://127.0.0.1:8787",
      ALCOR_NODE_ID: "env-node",
      ALCOR_NODE_LABEL: "Env Node",
      ALCOR_NODE_TOKEN: "alcor_node_env",
      ALCOR_NODE_WORKSPACE: "/tmp/env-ws",
    });
    expect(fromEnv.hubUrl).toBe("http://127.0.0.1:8787");
    expect(fromEnv.nodeId).toBe("env-node");
    expect(fromEnv.enablePim).toBe(true);
    expect(formatAlcorNodeCliHelp()).toContain("--hub <url>");
  });

  test("regression: mid-task WS drop + same-daemon auto-reconnect aborts old run (maxConcurrent=1) and clears orphaned activeTaskCount", async () => {
    let nowMs = Date.parse("2026-12-20T14:00:00.000Z");
    const ctx = createTestHub({
      staleTimeoutMs: 5_000,
      heartbeatIntervalMs: 60_000,
      now: () => new Date(nowMs),
    });
    const { hub } = ctx;
    const issued = hub.issueNodeToken({ nodeId: "mac-flappy", label: "Flappy Mac" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    let activeCount = 0;
    let maxConcurrent = 0;
    let runIndex = 0;
    let firstAborted = false;

    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-flappy",
      token: issued.token,
      platform: "macos",
      enablePim: false,
      heartbeatIntervalMs: 60_000,
      reconnectBaseMs: 60,
      reconnectMaxMs: 120,
      probeAcpCapabilities: () => [
        { agentId: "agy", available: true, authenticated: true, version: "1.4.0" },
      ],
      taskRunner: async (_dispatch, runCtx) => {
        const myRun = ++runIndex;
        activeCount += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCount);
        try {
          if (myRun === 1) {
            await new Promise<void>((resolve) => {
              runCtx.signal.addEventListener("abort", () => {
                firstAborted = true;
                resolve();
              }, { once: true });
            });
            return { ok: false, outputText: "", aborted: true };
          }
          await Bun.sleep(25);
          return { ok: true, outputText: "Completed cleanly on retry.", aborted: false, agentId: "agy" };
        } finally {
          activeCount -= 1;
        }
      },
    });
    ctx.cleanup.push(() => daemon.stop());
    daemon.start();
    await daemon.waitUntilConnected(5_000);

    const executor = new RemoteNodeExecutor(hub);
    const sharedSession = makeWorkSession({
      id: "sess_flappy_shared",
      taskSpecJson: JSON.stringify({ goal: "Retry cleanly", nodeId: "mac-flappy", nodePolicy: "pinned_node", acpAgentId: "agy" }),
    });

    const firstExecPromise = executor.execute({
      workSession: sharedSession,
      prompt: "Run attempt 1",
      dataClass: "personal",
      nodeId: "mac-flappy",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });

    for (let i = 0; i < 40 && activeCount === 0; i += 1) {
      await Bun.sleep(15);
    }
    expect(activeCount).toBe(1);

    // Simulate Hub stale reap dropping the live WS mid-task.
    nowMs += 10_000;
    expect(hub.reapStaleNodes(new Date(nowMs))).toEqual(["mac-flappy"]);

    const firstRes = await firstExecPromise;
    expect(firstRes.deviceOffline).toBe(true);

    // Wait for the same daemon to auto-reconnect and complete handshake.
    for (let i = 0; i < 60 && !hub.isNodeOnline("mac-flappy"); i += 1) {
      await Bun.sleep(25);
    }
    expect(hub.isNodeOnline("mac-flappy")).toBe(true);
    expect(firstAborted).toBe(true);
    expect(hub.getNode("mac-flappy")?.activeTaskCount).toBe(0);

    // Re-dispatch same workSessionId; old run was already aborted so maxConcurrent stays strictly 1.
    const secondRes = await executor.execute({
      workSession: sharedSession,
      prompt: "Run attempt 2",
      dataClass: "personal",
      nodeId: "mac-flappy",
      nodePolicy: "pinned_node",
      agentId: "agy",
    });
    expect(secondRes.error).toBeUndefined();
    expect(secondRes.outputText).toBe("Completed cleanly on retry.");
    expect(maxConcurrent).toBe(1);
    expect(hub.getNode("mac-flappy")?.activeTaskCount).toBe(0);

    // Also verify Hub IMMEDIATELY cancels orphaned activeTaskIds on node.hello and node.heartbeat
    // while preserving genuinely tracked pending tasks.
    const orphanSock = new MockNodeSocket();
    hub.attachSocket("conn_orphan", orphanSock, { authKind: "hub_token", boundNodeId: null });
    hub.handleMessage("conn_orphan", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-orphan-check",
      platform: "macos",
      capabilities: { acpAgents: [], pim: false, worktree: true },
      activeTaskIds: ["orphan_task_1"],
    }));
    expect(hub.getNode("mac-orphan-check")?.activeTaskCount).toBe(0);
    expect(orphanSock.parsedFrames()).toContainEqual({
      type: "hub.task_cancel",
      taskId: "orphan_task_1",
      reason: "Orphaned task after Hub restart or disconnect",
    });

    // Dispatch a legitimate tracked task, then report both the tracked task and a new orphan in node.heartbeat.
    const trackedTask = hub.dispatchTask("mac-orphan-check", {
      taskId: "tracked_task_1",
      workSessionId: "sess_tracked_1",
      prompt: "legit work",
      dataClass: "personal",
    });
    expect(hub.getNode("mac-orphan-check")?.activeTaskCount).toBe(1);
    hub.handleMessage("conn_orphan", JSON.stringify({
      type: "node.heartbeat",
      ts: new Date(nowMs).toISOString(),
      activeTaskIds: ["tracked_task_1", "orphan_hb_task_2"],
    }));
    expect(hub.getNode("mac-orphan-check")?.activeTaskCount).toBe(1);
    expect(orphanSock.parsedFrames()).toContainEqual({
      type: "hub.task_cancel",
      taskId: "orphan_hb_task_2",
      reason: "Orphaned task after Hub restart or disconnect",
    });
    expect(
      orphanSock.parsedFrames().some((f) => f.type === "hub.task_cancel" && f.taskId === "tracked_task_1"),
    ).toBe(false);
    hub.cancelTask("tracked_task_1", "Test cleanup");
    await trackedTask;
    expect(hub.getNode("mac-orphan-check")?.activeTaskCount).toBe(0);
  });

  test("regression (V05): createPimTools with HubPimBackend blocks restricted, public_only, and inline secrets while allowing personal turns and preserving local behavior", async () => {
    const ctx = createTestHub();
    const { hub } = ctx;
    const hubPim = new HubPimBackend(hub);
    expect(hubPim.isRemote).toBe(true);
    const localMemPim = new InMemoryPimBackend();
    expect((localMemPim as PimBackend).isRemote).toBeUndefined();
    const localMacPim: PimBackend = new MacOSPimBackend({ disableEventKit: true });
    expect(localMacPim.isRemote).toBeUndefined();

    const issued = hub.issueNodeToken({ nodeId: "mac-pim-v05", label: "Mac V05" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    const remoteMemPim = new InMemoryPimBackend();
    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-pim-v05",
      token: issued.token,
      platform: "macos",
      pimBackend: remoteMemPim,
      probeAcpCapabilities: () => [],
    });
    ctx.cleanup.push(() => daemon.stop());
    daemon.start();
    await daemon.waitUntilConnected(5_000);

    const remoteTools = createPimTools(hubPim);
    const calList = remoteTools.find((t) => t.descriptor.name === "calendar_list_events")!;
    const calCreate = remoteTools.find((t) => t.descriptor.name === "calendar_create_event")!;
    const remInbox = remoteTools.find((t) => t.descriptor.name === "reminder_agent_inbox")!;

    const startIso = new Date(Date.now() + 3600_000).toISOString();
    const endIso = new Date(Date.now() + 7200_000).toISOString();
    const fakeSecretKey = `sk-proj-${"Z".repeat(28)}`;

    // 1. public_only blocks all 3 remote PIM tools before hitting Mac node.
    await expect(
      calList.execute({ daysAhead: 7 }, { sessionId: "s1", idempotencyKey: "k1", channelDataScope: "public_only", contextDataClass: "public" }),
    ).rejects.toThrow(/public_only/);
    await expect(
      calCreate.execute({ title: "Public Only Event", startIso, endIso }, { sessionId: "s1", idempotencyKey: "k2", channelDataScope: "public_only", contextDataClass: "public" }),
    ).rejects.toThrow(/public_only/);
    await expect(
      remInbox.execute({ action: "list" }, { sessionId: "s1", idempotencyKey: "k3", channelDataScope: "public_only", contextDataClass: "public" }),
    ).rejects.toThrow(/public_only/);

    // 2. restricted context blocks all 3 remote PIM tools (V05) before hitting Mac node.
    await expect(
      calList.execute({ daysAhead: 7 }, { sessionId: "s1", idempotencyKey: "k4", channelDataScope: "full_trust", contextDataClass: "restricted" }),
    ).rejects.toThrow(/V05|restricted/);
    await expect(
      calCreate.execute({ title: "Restricted Event", startIso, endIso }, { sessionId: "s1", idempotencyKey: "k5", channelDataScope: "full_trust", contextDataClass: "restricted" }),
    ).rejects.toThrow(/V05|restricted/);
    await expect(
      remInbox.execute({ action: "add", title: "Restricted Reminder" }, { sessionId: "s1", idempotencyKey: "k6", channelDataScope: "full_trust", contextDataClass: "restricted" }),
    ).rejects.toThrow(/V05|restricted/);

    // 3. Inline secrets in mutating fields are rejected before WebSocket dispatch.
    await expect(
      calCreate.execute({ title: "Sync", notes: `Use key ${fakeSecretKey}`, startIso, endIso }, { sessionId: "s1", idempotencyKey: "k7", channelDataScope: "full_trust", contextDataClass: "personal" }),
    ).rejects.toThrow(/V05|密钥|凭证/);
    await expect(
      calCreate.execute({ title: "Sync", calendarName: `cal ${fakeSecretKey}`, startIso, endIso }, { sessionId: "s1", idempotencyKey: "k8", channelDataScope: "full_trust", contextDataClass: "personal" }),
    ).rejects.toThrow(/V05|密钥|凭证/);
    await expect(
      remInbox.execute({ action: "add", title: `Rotate ${fakeSecretKey}` }, { sessionId: "s1", idempotencyKey: "k9", channelDataScope: "full_trust", contextDataClass: "personal" }),
    ).rejects.toThrow(/V05|密钥|凭证/);

    // Zero remote writes occurred from any blocked attempt.
    expect(remoteMemPim.events).toHaveLength(0);
    expect(remoteMemPim.reminders).toHaveLength(0);

    // 4. Normal personal context succeeds cleanly.
    const okEvt = await calCreate.execute(
      { title: "Team Planning", notes: "Roadmap discussion", startIso, endIso },
      { sessionId: "s1", idempotencyKey: "k10", channelDataScope: "full_trust", contextDataClass: "personal" },
    );
    expect((okEvt.output as { title: string }).title).toBe("Team Planning");
    const okRem = await remInbox.execute(
      { action: "add", title: "Send meeting notes" },
      { sessionId: "s1", idempotencyKey: "k11", channelDataScope: "full_trust", contextDataClass: "personal" },
    );
    expect((okRem.output as { item: { title: string } }).item.title).toBe("Send meeting notes");
    expect(remoteMemPim.events).toHaveLength(1);
    expect(remoteMemPim.reminders).toHaveLength(1);

    // 5. Local backend (isRemote unset) keeps 100% identical local behavior even with restricted context.
    const localTools = createPimTools(localMemPim);
    const localCalCreate = localTools.find((t) => t.descriptor.name === "calendar_create_event")!;
    const localRes = await localCalCreate.execute(
      { title: "Local Restricted Appointment", startIso, endIso },
      { sessionId: "s1", idempotencyKey: "k12", channelDataScope: "full_trust", contextDataClass: "restricted" },
    );
    expect((localRes.output as { title: string }).title).toBe("Local Restricted Appointment");
    expect(localMemPim.events).toHaveLength(1);
  });

  test("regression: issueNodeToken disconnects existing unauthenticated open_local socket immediately", () => {
    const { hub } = createTestHub();

    const openSock = new MockNodeSocket();
    hub.attachSocket("conn_open_local", openSock, { authKind: "open_local", boundNodeId: null });
    hub.handleMessage("conn_open_local", JSON.stringify({
      type: "node.hello",
      protocolVersion: ALCOR_NODE_PROTOCOL_VERSION,
      nodeId: "mac-open",
      platform: "macos",
      capabilities: { acpAgents: [], pim: false, worktree: true },
    }));
    expect(hub.isNodeOnline("mac-open")).toBe(true);

    const issued = hub.issueNodeToken({ nodeId: "mac-open", label: "Paired Mac" });
    expect(issued.token).toMatch(/^alcor_node_[0-9a-f]{48}$/);
    expect(openSock.closed).toBe(true);
    expect(openSock.closedCode).toBe(4001);
    expect(openSock.parsedFrames().some((f) => f.type === "hub.error" && f.code === "AUTH_REQUIRED" && f.fatal === true)).toBe(true);
    expect(hub.isNodeOnline("mac-open")).toBe(false);
  });

  test("regression: RemoteNodeExecutor routes any_online without agentId to online remote node instead of failing on local", async () => {
    const ctx = createTestHub();
    const { hub } = ctx;
    const executor = new RemoteNodeExecutor(hub);

    // With 0 remote nodes online and no agentId, returns deviceOffline cleanly (never routes to local).
    const noAgentOffline = await executor.execute({
      workSession: makeWorkSession({
        id: "sess_any_no_agent_off",
        taskSpecJson: JSON.stringify({ goal: "Run on any online node", nodePolicy: "any_online" }),
      }),
      prompt: "No explicit agentId",
      dataClass: "personal",
      nodePolicy: "any_online",
    });
    expect(noAgentOffline.deviceOffline).toBe(true);
    expect(noAgentOffline.waitingForNodeId).toBe("any_online");

    // Bring a remote node online and verify any_online without agentId dispatches to it cleanly.
    const issued = hub.issueNodeToken({ nodeId: "mac-any" });
    const srv = startHubWsServer(hub);
    ctx.cleanup.push(() => srv.stop());

    const daemon = new AlcorNodeDaemon({
      hubUrl: srv.url,
      nodeId: "mac-any",
      token: issued.token,
      platform: "macos",
      enablePim: false,
      probeAcpCapabilities: () => [],
      taskRunner: async () => ({
        ok: true,
        outputText: "Executed on mac-any without agentId.",
        aborted: false,
      }),
    });
    ctx.cleanup.push(() => daemon.stop());
    daemon.start();
    await daemon.waitUntilConnected(5_000);

    const noAgentOnline = await executor.execute({
      workSession: makeWorkSession({
        id: "sess_any_no_agent_on",
        taskSpecJson: JSON.stringify({ goal: "Run on any online node", nodePolicy: "any_online" }),
      }),
      prompt: "No explicit agentId",
      dataClass: "personal",
      nodePolicy: "any_online",
    });
    expect(noAgentOnline.error).toBeUndefined();
    expect(noAgentOnline.nodeId).toBe("mac-any");
    expect(noAgentOnline.outputText).toBe("Executed on mac-any without agentId.");
  });
});
