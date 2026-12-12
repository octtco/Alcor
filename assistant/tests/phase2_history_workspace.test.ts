import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleApiRequest } from "../src/agent/server/routes.ts";
import { bootstrapAssistant, loadConfig } from "../src/main.ts";
import type { MessageRecord } from "../src/types.ts";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "phase2-history-"));
  cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = bootstrapAssistant({ ...loadConfig([], {}), dataDir, providerMode: "mock" }, {
    disableHttpServer: true, disableBackgroundTimers: true, env: { ASSISTANT_PIM_BACKEND: "memory" },
    secretStore: { kind: "local_file", get: () => null, set: () => {}, delete: () => {} },
  });
  cleanup.push(app.shutdown);
  const sessionId = app.db.getOrCreatePrimaryBotSession().id;
  const unused = (): never => { throw new Error("Unexpected settings access"); };
  const api = (resource: string, body?: object) => {
    const url = new URL(resource, "http://phase2.test");
    return handleApiRequest(new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : {}), url, {
      ...app, startedAt: new Date().toISOString(), getConnectionSettings: unused, updateConnectionSettings: unused, clearConnectionSecret: unused,
    });
  };
  const add = (content: string, sid = sessionId, superseded = false) =>
    app.db.insertMessage({ sessionId: sid, role: "user", content, metadata: { superseded } }).id;
  return { ...app, sessionId, api, add };
}

const ids = (messages: MessageRecord[]) => messages.map((m) => m.id);

describe("Phase 2 history", () => {
  test("same timestamp pages skip replaced rows even at both edges, without gaps or false hasMore", () => {
    const { db, sessionId, add } = fixture();
    const all = Array.from({ length: 126 }, (_, i) => add(String(i), sessionId, i % 5 === 0));
    db.raw.query("UPDATE messages SET created_at = ? WHERE session_id = ?").run("2026-12-12T00:00:00.000Z", sessionId);
    const visible = all.filter((_, i) => i % 5 !== 0);
    const latest = db.listMessagesPage(sessionId);
    expect(ids(latest.messages)).toEqual(visible.slice(50));
    expect(latest).toMatchObject({ hasMore: true, oldestMessageId: visible[50], totalCount: 100 });
    const middle = db.listMessagesPage(sessionId, { beforeId: latest.oldestMessageId!, limit: 25 });
    expect(ids(middle.messages)).toEqual(visible.slice(25, 50));
    expect(middle.hasMore).toBe(true);
    const first = db.listMessagesPage(sessionId, { beforeId: middle.oldestMessageId!, limit: 25 });
    expect(ids(first.messages)).toEqual(visible.slice(0, 25));
    expect(first).toMatchObject({ hasMore: false, oldestMessageId: visible[0], totalCount: 100 });
    expect(db.listMessagesPage(sessionId, { beforeId: visible[0] }).messages).toEqual([]);
    expect(ids(db.listMessagesPage(sessionId, { beforeId: all[5] }).messages)).toEqual(visible.slice(0, 4));
    expect(ids(db.listMessagesPage(sessionId, { includeSuperseded: true, limit: 200 }).messages)).toEqual(all);
  });

  test("fromId includes every later row, clamps context and limits, and respects session boundaries", () => {
    const { db, sessionId, add } = fixture();
    const all = Array.from({ length: 220 }, (_, i) => add(String(i), sessionId, i === 10));
    const visible = ids(db.listMessages(sessionId));
    const jump = db.listMessagesPage(sessionId, { fromId: visible[12], contextBefore: 4, limit: 2 });
    expect(ids(jump.messages)).toEqual(visible.slice(8));
    expect(jump).toMatchObject({ hasMore: true, oldestMessageId: visible[8], totalCount: 219 });
    expect(db.listMessagesPage(sessionId, { fromId: visible[10] }).hasMore).toBe(false);
    expect(db.listMessagesPage(sessionId, { fromId: visible[100], contextBefore: 90 }).oldestMessageId).toBe(visible[50]!);
    expect(db.listMessagesPage(sessionId, { fromId: visible[4], contextBefore: -1 }).oldestMessageId).toBe(visible[4]!);
    expect(db.listMessagesPage(sessionId, { limit: 500 }).messages).toHaveLength(200);
    expect(db.listMessagesPage(sessionId, { limit: 0 }).messages).toHaveLength(1);
    const foreign = add("foreign", db.createSession({ kind: "bot" }).id);
    for (const beforeId of ["missing", foreign]) {
      expect(db.listMessagesPage(sessionId, { beforeId })).toEqual({ messages: [], totalCount: 219, hasMore: false, oldestMessageId: null });
    }
    for (const fromId of ["missing", foreign, all[10]]) {
      expect(ids(db.listMessagesPage(sessionId, { fromId, limit: 3 }).messages)).toEqual(visible.slice(-3));
    }
  });

  test("main and session endpoints preserve full responses and support all pagination modes", async () => {
    const { api, sessionId, add } = fixture();
    const all = Array.from({ length: 65 }, (_, i) => add(String(i)));
    for (const route of ["/api/chat/main", `/api/sessions/${sessionId}/messages`]) {
      const full = await (await api(route)).json();
      expect(ids(full.messages)).toEqual(all);
      expect(full).toMatchObject({ session: { id: sessionId }, active: false, hasMore: false, totalCount: 65, oldestMessageId: all[0] });
      const latest = await (await api(`${route}?limit=5`)).json();
      expect(ids(latest.messages)).toEqual(all.slice(-5));
      expect(latest).toMatchObject({ hasMore: true, oldestMessageId: all[60], totalCount: 65, active: false });
      expect(ids((await (await api(`${route}?beforeId=${all[60]}`)).json()).messages)).toEqual(all.slice(10, 60));
      expect(ids((await (await api(`${route}?fromId=${all[9]}&contextBefore=2`)).json()).messages)).toEqual(all.slice(7));
    }
  });

  test("search matches every term across languages, scopes side chats and returns clean newest-first snippets", async () => {
    const { db, sessionId, sideChats, add, api } = fixture();
    const side = sideChats.createSideChat({ parentSessionId: sessionId, topic: "旁聊" });
    const mainId = add("前".repeat(150) + "\n  RoadMAP\t  查询计划 " + "后".repeat(160));
    add("只包含计划");
    add("计划 roadmap", db.createSession({ kind: "bot" }).id);
    add("计划 roadmap", sessionId, true);
    const sideId = add("计划 Roadmap", side.sessionId);
    const route = `/api/sessions/${sessionId}/messages/search?q=${encodeURIComponent("计划  roadMap")}`;
    const { query, results } = await (await api(route)).json();
    expect(query).toBe("计划  roadMap");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ message: { id: sideId }, sessionId: side.sessionId, sessionTitle: "旁聊", isSideChat: true });
    expect(results[1]).toMatchObject({ message: { id: mainId }, sessionId, isSideChat: false });
    expect(results[1].snippet).toContain("RoadMAP 查询计划");
    expect(results[1].snippet).toMatch(/^…前+ RoadMAP 查询计划 后+…$/);
    expect(results[1].snippet.length).toBeLessThanOrEqual(122);
    expect((await (await api(route + "&includeSideChats=false")).json()).results).toEqual([results[1]]);
    expect((await (await api(route + "&limit=1")).json()).results).toEqual([results[0]]);
    expect(db.searchMessages(sessionId, "  \n ")).toEqual([]);
    expect((await api("/api/sessions/missing/messages/search?q=abc")).status).toBe(404);
  });
});

describe("Phase 2 workspace", () => {
  const route = (name: string, download = false) => `/api/workspace/file${download ? "/download" : ""}?path=${encodeURIComponent(name)}`;

  test("newest-first metadata, filters, text preview, and undo reflect the same snapshot", async () => {
    const { api, workspace } = fixture();
    const name = "Docs/笔记 + Draft.md";
    workspace.writeFile(name, "initial");
    workspace.writeFile(name, "修订");
    workspace.writeFile("earlier.txt", "old");
    fs.utimesSync(path.join(workspace.workspaceDir, "earlier.txt"), 1, 1);
    const { files, workspaceRoot } = await (await api("/api/workspace/files")).json();
    expect(workspaceRoot).toBe(workspace.workspaceDir);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: name, basename: "笔记 + Draft.md", mimeType: "text/markdown", sizeBytes: 6, isText: true, isImage: false, snapshotsCount: 1 });
    expect(files[0].updatedAt > files[1].updatedAt).toBe(true);
    for (const filter of ["q=dRaFt", "q=docs", "dir=Docs"]) {
      expect((await (await api(`/api/workspace/files?${filter}`)).json()).files).toEqual([files[0]]);
    }
    expect(await (await api(route(name))).json()).toEqual({ ...files[0], content: "修订", truncated: false });
    workspace.writeFile(name, "newer");
    workspace.writeFile(name, "newest");
    for (const expected of ["newer", "修订", "initial"]) {
      expect(await (await api("/api/workspace/file/undo", { path: name })).json()).toMatchObject({ restored: { path: name } });
      expect(workspace.readFile(name).content).toBe(expected);
    }
    expect(await (await api(route(name))).json()).toMatchObject({ content: "initial", snapshotsCount: 0 });
  });

  test("image and binary metadata omit content; downloads preserve bytes and attachment headers", async () => {
    const { api, workspace } = fixture();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    for (const name of ["图 + 1.png", "raw.bin"]) {
      fs.writeFileSync(path.join(workspace.workspaceDir, name), bytes);
      const image = name.endsWith("png"), mimeType = image ? "image/png" : "application/octet-stream";
      const file = await (await api(route(name))).json();
      expect(file).toMatchObject({ mimeType, isImage: image, isText: false, sizeBytes: bytes.length });
      expect(file.content).toBeUndefined();
      const download = await api(route(name, true));
      expect(download.headers.get("Content-Type")).toBe(mimeType);
      expect(download.headers.get("Content-Disposition")).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
      expect(download.headers.get("Cache-Control")).toBe("private, no-store");
      expect(download.headers.get("Vary")).toBe("Authorization");
      expect(download.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
    }
  });

  test("UTF-8 fallback and 512 KiB boundary do not corrupt preview or truncate downloads", async () => {
    const { api, workspace } = fixture();
    const text = "a".repeat(512 * 1024 - 1) + "中文";
    workspace.writeFile("README", text);
    const preview = await (await api(route("README"))).json();
    expect(preview.isText).toBe(true);
    expect(preview.truncated).toBe(true);
    expect(preview.content === text.slice(0, -2)).toBe(true);
    expect(await (await api(route("README", true))).text() === text).toBe(true);
    for (const [name, bytes] of [["nul", [65, 0]], ["invalid", [255]]] as const) {
      fs.writeFileSync(path.join(workspace.workspaceDir, name), Buffer.from(bytes));
      expect(workspace.inspectFile(name).isText).toBe(false);
    }
  });

  test("rejects traversal, absolute paths, links and oversized files, distinguishes missing files", async () => {
    const { api, workspace } = fixture();
    const root = workspace.workspaceDir, safe = path.join(root, "safe.txt");
    workspace.writeFile("safe.txt", "ok");
    fs.symlinkSync(safe, path.join(root, "link"));
    fs.symlinkSync(root, path.join(root, "linked-dir"));
    fs.symlinkSync(path.join(root, "missing"), path.join(root, "dangling"));
    fs.writeFileSync(path.join(root, "hard"), "hard");
    fs.linkSync(path.join(root, "hard"), path.join(root, "alias"));
    fs.writeFileSync(path.join(root, "big"), Buffer.alloc(2 * 1024 * 1024 + 1));
    for (const name of ["../safe.txt", "dir/../safe.txt", safe, "link", "linked-dir/safe.txt", "dangling", "alias", "big", "."]) {
      expect((await api(route(name))).status).toBe(400);
      expect((await api(route(name, true))).status).toBe(400);
    }
    expect((await api("/api/workspace/files?dir=linked-dir")).status).toBe(400);
    expect((await api("/api/workspace/file/undo", { path: "link" })).status).toBe(400);
    expect((await api(route("missing"))).status).toBe(404);
    expect((await api(route("missing", true))).status).toBe(404);
    expect(workspace.listFilesDetailed().map((f) => f.path)).toEqual(["safe.txt"]);
  });
});
