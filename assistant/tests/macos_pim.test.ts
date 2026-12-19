import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPimTools, InMemoryPimBackend, MacOSPimBackend, normalizeLocalIsoTimestamp, type PimCommandRunner } from "../src/agent/tools/macos_pim.ts";
import { KernelDatabase } from "../src/kernel/db.ts";
import { IndeterminateSideEffectError, KernelToolGateway, PermissionPolicyStore, SideEffectLedger } from "../src/kernel/tool_gateway.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("macOS PIM (EventKit helper, JXA fallback & read-only timeout semantics)", () => {
  test("read-only calendar_list_events timeout NEVER throws IndeterminateSideEffectError or creates unknown_side_effect card", async () => {
    const dataDir = makeTempDir("alcor-pim-ro-timeout-");
    const db = new KernelDatabase({
      dataDir,
      migrationsDir: path.resolve(import.meta.dir, "../migrations"),
      maxBackups: 3,
    });
    try {
      const ledger = new SideEffectLedger(db);
      const policies = new PermissionPolicyStore(db);
      const gateway = new KernelToolGateway(db, policies, ledger);
      const session = db.getOrCreatePrimaryBotSession();

      const timeoutRunner: PimCommandRunner = async () => ({
        exitCode: null,
        signalCode: "SIGTERM",
        stdout: "",
        stderr: "",
        timedOut: true,
      });

      const backend = new MacOSPimBackend({
        disableEventKit: true,
        readTimeoutMs: 250,
        commandRunner: timeoutRunner,
      });
      for (const t of createPimTools(backend)) gateway.registerTool(t);

      // Direct backend call must reject with regular Error, NOT IndeterminateSideEffectError
      let directErr: unknown = null;
      try {
        await backend.listUpcomingEvents(2);
      } catch (err) {
        directErr = err;
      }
      expect(directErr).toBeInstanceOf(Error);
      expect(directErr).not.toBeInstanceOf(IndeterminateSideEffectError);

      // Through KernelToolGateway: status must be `failed`, zero pending `unknown_side_effect` approvals!
      const outcome = await gateway.invoke("calendar_list_events", { daysAhead: 2 }, {
        sessionId: session.id,
        channel: "native",
        contextDataClasses: ["personal"],
      });
      expect(outcome.execution.status).toBe("failed");
      expect(outcome.approval).toBeUndefined();
      expect(ledger.listUnknownExecutions()).toHaveLength(0);
      expect(ledger.listApprovals("pending")).toHaveLength(0);
    } finally {
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("KernelToolGateway refuses to turn a read-only tool (sideEffect=false) into unknown_side_effect even if it throws IndeterminateSideEffectError", async () => {
    const dataDir = makeTempDir("alcor-pim-kernel-ro-");
    const db = new KernelDatabase({
      dataDir,
      migrationsDir: path.resolve(import.meta.dir, "../migrations"),
      maxBackups: 3,
    });
    try {
      const ledger = new SideEffectLedger(db);
      const policies = new PermissionPolicyStore(db);
      const gateway = new KernelToolGateway(db, policies, ledger);
      const session = db.getOrCreatePrimaryBotSession();

      gateway.registerTool({
        descriptor: {
          name: "buggy_readonly_tool",
          description: "Read-only tool that mistakenly throws IndeterminateSideEffectError",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          defaultPermission: "auto_allow",
          sideEffect: false,
          egressTarget: "local",
          resultDataClass: "personal",
        },
        async execute() {
          throw new IndeterminateSideEffectError("Mistaken read-only indeterminate error");
        },
      });

      const outcome = await gateway.invoke("buggy_readonly_tool", {}, {
        sessionId: session.id,
        channel: "native",
        contextDataClasses: ["personal"],
      });
      expect(outcome.execution.status).toBe("failed");
      expect(outcome.approval).toBeUndefined();
      expect(ledger.listUnknownExecutions()).toHaveLength(0);
    } finally {
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("mutating write timeout STILL throws IndeterminateSideEffectError", async () => {
    const timeoutRunner: PimCommandRunner = async () => ({
      exitCode: null,
      signalCode: "SIGTERM",
      stdout: "",
      stderr: "",
      timedOut: true,
    });
    const backend = new MacOSPimBackend({
      disableEventKit: true,
      writeTimeoutMs: 250,
      commandRunner: timeoutRunner,
    });

    await expect(backend.createCalendarEvent({
      calendarName: "个人",
      title: "Test Event",
      startIso: "2026-12-20T09:00:00Z",
      endIso: "2026-12-20T10:00:00Z",
    })).rejects.toBeInstanceOf(IndeterminateSideEffectError);
  });

  test("EventKit helper parses structured events, fast-fails on permission_denied without JXA fallback, and falls back to JXA only when swiftc is unavailable", async () => {
    const tmpDir = makeTempDir("alcor-pim-ek-mock-");
    try {
      const appPath = path.join(tmpDir, "AlcorPimHelper.app");
      const srcPath = path.join(tmpDir, "helper.swift");
      fs.writeFileSync(srcPath, "// mock swift source\n", "utf8");

      const calls: string[][] = [];
      let mode: "ok" | "denied" | "no_swiftc" = "ok";

      const mockRunner: PimCommandRunner = async (cmd) => {
        calls.push(cmd);
        if (cmd[0] === "/usr/bin/swiftc") {
          if (mode === "no_swiftc") {
            return { exitCode: 127, signalCode: null, stdout: "", stderr: "swiftc not found", timedOut: false };
          }
          const outIdx = cmd.indexOf("-o");
          if (outIdx >= 0 && cmd[outIdx + 1]) {
            fs.writeFileSync(cmd[outIdx + 1]!, "#!/bin/sh\nexit 0\n", "utf8");
          }
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "/usr/bin/security") {
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "/usr/bin/codesign") {
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "/usr/bin/open") {
          const outIdx = cmd.indexOf("--out");
          const outPath = outIdx >= 0 ? cmd[outIdx + 1]! : "";
          if (mode === "ok") {
            fs.writeFileSync(outPath, JSON.stringify({
              ok: true,
              data: [{ id: "ev_1", calendarName: "工作", title: "站会", startIso: "2026-12-20T01:00:00Z", endIso: "2026-12-20T01:30:00Z", notes: "" }],
            }), "utf8");
          } else if (mode === "denied") {
            fs.writeFileSync(outPath, JSON.stringify({
              ok: false,
              errorCode: "permission_denied",
              authStatus: "denied",
              error: "macOS 日历完全访问权限未授予（当前状态：denied）。",
            }), "utf8");
          }
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "osascript") {
          return {
            exitCode: 0,
            signalCode: null,
            stdout: JSON.stringify([{ id: "jxa_1", calendarName: "个人", title: "JXA Fallback", startIso: "2026-12-20T02:00:00Z", endIso: "2026-12-20T03:00:00Z", notes: "" }]),
            stderr: "",
            timedOut: false,
          };
        }
        return { exitCode: 1, signalCode: null, stdout: "", stderr: "unexpected", timedOut: false };
      };

      // 1) Happy path compiles helper once and returns EventKit events without touching osascript
      const backend = new MacOSPimBackend({ helperAppPath: appPath, helperSourcePath: srcPath, commandRunner: mockRunner });
      const events = await backend.listUpcomingEvents(3);
      expect(events).toHaveLength(1);
      expect(events[0]!.title).toBe("站会");
      expect(calls.some((c) => c[0] === "osascript")).toBe(false);

      // 2) permission_denied fast-fails cleanly without falling back to slow JXA
      mode = "denied";
      let deniedErr: unknown = null;
      try {
        await backend.listUpcomingEvents(3);
      } catch (err) {
        deniedErr = err;
      }
      expect(deniedErr).toBeInstanceOf(Error);
      expect(deniedErr).not.toBeInstanceOf(IndeterminateSideEffectError);
      expect(String(deniedErr)).toContain("权限未授予");
      expect(calls.some((c) => c[0] === "osascript")).toBe(false);

      // 3) When swiftc is unavailable, falls back cleanly to JXA
      mode = "no_swiftc";
      const fallbackBackend = new MacOSPimBackend({
        helperAppPath: path.join(tmpDir, "MissingHelper.app"),
        helperSourcePath: srcPath,
        commandRunner: mockRunner,
      });
      const fallbackEvents = await fallbackBackend.listUpcomingEvents(2);
      expect(fallbackEvents).toHaveLength(1);
      expect(fallbackEvents[0]!.title).toBe("JXA Fallback");
      expect(calls.some((c) => c[0] === "osascript")).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("normalizeLocalIsoTimestamp fills local timezone offset when missing and preserves explicit offsets", () => {
    expect(normalizeLocalIsoTimestamp("2026-12-20T18:00:00+08:00")).toBe("2026-12-20T18:00:00+08:00");
    expect(normalizeLocalIsoTimestamp("2026-12-20T18:00:00Z")).toBe("2026-12-20T18:00:00Z");
    const norm1 = normalizeLocalIsoTimestamp("2026-12-20T18:00:00");
    expect(norm1).toMatch(/^2026-12-20T18:00:00[+-]\d{2}:\d{2}$/);
    const norm2 = normalizeLocalIsoTimestamp("2026-12-20 18:00");
    expect(norm2).toMatch(/^2026-12-20T18:00:00[+-]\d{2}:\d{2}$/);
  });

  test("P1-4 & P2-1: EventKit timeout terminates lingering helper PID via --pid-file, and calendar_create_event accepts omitted calendarName while surfacing calendar_not_found", async () => {
    const tmpDir = makeTempDir("alcor-pim-p14-p21-");
    const sleepers: Array<ReturnType<typeof Bun.spawn>> = [];
    try {
      const appPath = path.join(tmpDir, "AlcorPimHelper.app");
      const srcPath = path.join(tmpDir, "helper.swift");
      fs.writeFileSync(srcPath, "// mock swift source\n", "utf8");

      let mode: "timeout_with_pid" | "calendar_not_found" = "timeout_with_pid";
      const mockRunner: PimCommandRunner = async (cmd) => {
        if (cmd[0] === "/usr/bin/swiftc") {
          const outIdx = cmd.indexOf("-o");
          if (outIdx >= 0 && cmd[outIdx + 1]) fs.writeFileSync(cmd[outIdx + 1]!, "#!/bin/sh\nexit 0\n", "utf8");
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "/usr/bin/security" || cmd[0] === "/usr/bin/codesign") {
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd[0] === "/usr/bin/open") {
          const pidIdx = cmd.indexOf("--pid-file");
          const outIdx = cmd.indexOf("--out");
          expect(pidIdx).toBeGreaterThan(-1);
          const pidPath = cmd[pidIdx + 1]!;
          const outPath = cmd[outIdx + 1]!;
          if (mode === "timeout_with_pid") {
            const proc = Bun.spawn(["/bin/sleep", "30"], { stdout: "ignore", stderr: "ignore" });
            sleepers.push(proc);
            fs.writeFileSync(pidPath, `${proc.pid}\n`, "utf8");
            return { exitCode: null, signalCode: "SIGTERM", stdout: "", stderr: "", timedOut: true };
          }
          fs.writeFileSync(outPath, JSON.stringify({
            ok: false,
            errorCode: "calendar_not_found",
            error: "Calendar '不存在的日历' not found among writable macOS calendars. Available calendars: 家庭, 工作",
          }), "utf8");
          return { exitCode: 0, signalCode: null, stdout: "", stderr: "", timedOut: false };
        }
        return { exitCode: 1, signalCode: null, stdout: "", stderr: "unexpected", timedOut: false };
      };

      const backend = new MacOSPimBackend({ helperAppPath: appPath, helperSourcePath: srcPath, commandRunner: mockRunner });
      await expect(backend.listUpcomingEvents(2)).rejects.toThrow("timed out");
      expect(sleepers).toHaveLength(1);
      // Confirm lingering helper PID was actually terminated before returning!
      const exitCode = await Promise.race([sleepers[0]!.exited, Bun.sleep(1000).then(() => "STILL_ALIVE")]);
      expect(exitCode).not.toBe("STILL_ALIVE");

      // Explicit missing calendar surfaces calendar_not_found cleanly
      mode = "calendar_not_found";
      await expect(backend.createCalendarEvent({
        calendarName: "不存在的日历",
        title: "测试会议",
        startIso: "2026-12-20T10:00:00+08:00",
        endIso: "2026-12-20T11:00:00+08:00",
      })).rejects.toThrow("Available calendars");

      // Optional calendarName works through calendar_create_event tool schema
      const mem = new InMemoryPimBackend();
      const createTool = createPimTools(mem).find((t) => t.descriptor.name === "calendar_create_event")!;
      expect(createTool.descriptor.parameters.required).toEqual(["title", "startIso", "endIso"]);
      const created = await createTool.execute(
        { title: "无日历名测试", startIso: "2026-12-20T18:00:00", endIso: "2026-12-20T19:00:00" },
        { sessionId: "sess_1", idempotencyKey: "k_opt_cal", contextDataClass: "personal" },
      );
      expect((created.output as { calendarName: string }).calendarName).toBe("Default");
    } finally {
      for (const proc of sleepers) {
        try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  if (process.platform === "darwin" && fs.existsSync("/usr/bin/swiftc")) {
    test("real macos_pim_helper.swift compiles cleanly on macOS, writes --pid-file, and reports non-prompting status", async () => {
      const tmpDir = makeTempDir("alcor-pim-swift-smoke-");
      try {
        const appPath = path.join(tmpDir, "AlcorPimHelperSmoke.app");
        const backend = new MacOSPimBackend({ helperAppPath: appPath, signIdentity: "-" });
        const builtPath = await backend.ensureEventKitHelper();
        expect(builtPath).toBe(appPath);
        const binPath = path.join(appPath, "Contents", "MacOS", "AlcorPimHelper");
        expect(fs.existsSync(binPath)).toBe(true);
        const outFile = path.join(tmpDir, "status.json");
        const pidFile = path.join(tmpDir, "helper.pid");
        const proc = Bun.spawnSync(["/usr/bin/open", "-W", "-g", "-j", "-n", appPath, "--args", "--cmd", "status", "--out", outFile, "--pid-file", pidFile], {
          stdout: "pipe",
          stderr: "pipe",
          timeout: 15_000,
        });
        expect(proc.exitCode).toBe(0);
        const recordedPid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
        expect(recordedPid).toBeGreaterThan(1);
        const status = JSON.parse(fs.readFileSync(outFile, "utf8")) as { ok: boolean; data?: { eventStatus: string; reminderStatus: string } };
        expect(status.ok).toBe(true);
        expect(typeof status.data?.eventStatus).toBe("string");
        expect(typeof status.data?.reminderStatus).toBe("string");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }, 30_000);
  }
});
