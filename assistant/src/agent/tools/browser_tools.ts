import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { assertSafeExternalUrl, IndeterminateSideEffectError, isPrivateOrLocalIp, type SsrfCheckOptions, type ToolHandler } from "../../kernel/tool_gateway.ts";
import { detectImageMime } from "../core/context_builder.ts";
import type {
  BrowserActRequest, BrowserActResult, BrowserAdapter, BrowserAdapterStatus, BrowserHandOffRequest,
  BrowserHandOffResult, BrowserReadRequest, BrowserReadResult, BrowserTabInfo,
} from "../extensions/types.ts";
import { stripInjectedInstructions } from "./web_tools.ts";
import type { ReversibleWorkspace } from "./workspace.ts";

interface ProcessResult { exitCode: number; stdout: string; stderr?: string; signalCode?: string | number | null; timedOut?: boolean; }
export interface EgoLiteBrowserOptions {
  executablePath?: string; env?: Record<string, string | undefined>;
  runScript?: (script: string, timeoutMs: number, bin: string) => Promise<ProcessResult>;
  runVersion?: (bin: string) => Promise<ProcessResult>;
}

const SENTINEL = "__PA_BROWSER_JSON__:";
const safeJson = (value: unknown) => JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const mutating = new Set(["click", "fill", "press", "select", "scroll"]);
const uncertain = /timed?\s*out|超时|SIGTERM|EGO_DEADLINE|EGO_PAGE_UNRESPONSIVE/i;

// The CLI starts a fresh Node VM for each command. Only INPUT varies between invocations.
const EGO_SCRIPT = String.raw`
const { action, savedSpaceId, spaceName, timeoutMs: timeout } = INPUT;
const empty = { spaceId: null, pageLabel: null };
let task;
async function run() {
  const entry = savedSpaceId != null ? (await listTaskSpaces()).find((s) => s.id === savedSpaceId) : undefined;
  if (!entry) {
    if (action === "close") return { ...empty, closed: true };
    if (action === "tabs") return { ...empty, tabs: [] };
    if (action === "hand_off") return { error: "当前会话没有打开中的浏览器任务空间。" };
    if (action === "resume") return { error: "当前会话没有可恢复的浏览器任务空间。" };
    if (action !== "navigate") return { error: "请先使用 browser_read(action='navigate', url=...) 打开网页。" };
    task = await taskSpace(spaceName);
  } else if (entry.ownership === "agentDelegatedToUser") {
    if (action === "hand_off") return { spaceId: entry.id, pageLabel: INPUT.pageLabel ?? null, handedOff: true, reason: INPUT.reason };
    if (action !== "resume" && action !== "close") {
      return { error: "浏览器控制权已移交给你，请完成人工操作后明确告知我，再调用 browser_act(action='resume') 恢复控制。" };
    }
    task = await takeOverTaskSpace(entry.id);
  } else {
    task = entry.ownership === "user" ? await claimTaskSpace(entry.id) : await taskSpace(entry.id);
  }
  const spaceId = task.spaceId;
  if (action === "close") {
    await task.finish({ keep: INPUT.keepPages ?? [] });
    return { ...empty, closed: true };
  }
  if (action === "tabs") {
    const tabs = (await task.tabs()).map(t => ({ label: t.label ?? null, title: t.title ?? "", url: t.url ?? "",
      active: Boolean(t.active), openedBy: t.openedBy }));
    return { spaceId, pageLabel: tabs.find(t => t.active)?.label ?? null, tabs };
  }
  let pages = await task.pages();
  const userPage = action === "resume" ? task.userPage() : null;
  const adoptedUserPage = userPage && !userPage.label ? await task.adopt(userPage) : null;
  if (adoptedUserPage) pages.unshift(adoptedUserPage);
  if (!pages.length) {
    const tabs = await task.tabs();
    const targetTab = tabs.find(t => t.active) ?? tabs[0];
    if (targetTab) pages = [await task.adopt(targetTab.page)];
  }
  const label = INPUT.pageLabel ?? adoptedUserPage?.label ?? (userPage?.label || undefined);
  const page = label != null ? pages.find(p => p.label === label) : pages[0];
  if (!page) return { spaceId, error: "找不到指定页面，可用标签：" + (pages.map(p => p.label).join(", ") || "无") };
  const pageLabel = page.label;
  const info = async () => ({ spaceId, pageLabel, title: await page.title(), url: await page.url() });
  if (action === "hand_off") {
    const current = await info();
    await task.handOff();
    return { ...current, handedOff: true, reason: INPUT.reason };
  }
  if (action === "screenshot") {
    await page.screenshot({ path: INPUT.saveScreenshotPath });
    return { ...await info(), screenshotPath: INPUT.saveScreenshotPath };
  }
  if (action === "snapshot" && INPUT.scope === "subtree" && !INPUT.root) return { error: "子树快照需要 root（例如 @12）。" };
  let receipt;
  switch (action) {
    case "navigate": await page.goto(INPUT.url, { timeout }); break;
    case "click": receipt = await page.click(INPUT.selector, INPUT.label ? { label: INPUT.label, timeout } : { timeout }); break;
    case "fill": await page.fill(INPUT.selector, INPUT.value, { timeout }); break;
    case "press":
      if (INPUT.selector) await page.press(INPUT.selector, INPUT.value, { timeout });
      else await page.keyboard.press(INPUT.value);
      break;
    case "select": {
      const option = INPUT.selectBy === "label" ? { label: INPUT.value } : INPUT.selectBy === "value" ? { value: INPUT.value }
        : INPUT.selectBy === "index" ? { index: Number(INPUT.value) } : INPUT.value;
      await page.selectOption(INPUT.selector, option, { timeout });
      break;
    }
    case "scroll": await page.mouse.wheel(0, INPUT.scrollDeltaY ?? 600, INPUT.label ? { label: INPUT.label } : undefined); break;
  }
  if (INPUT.waitForSelector) await page.waitForSelector(INPUT.waitForSelector, { state: "visible", timeout });
  if (INPUT.waitForUrl) await page.waitForURL(INPUT.waitForUrl, { timeout });
  let snapshot;
  if (action === "snapshot" && INPUT.scope === "full_page") snapshot = await page.snapshot({ scope: "full_page" });
  else if (action === "snapshot" && INPUT.scope === "subtree") snapshot = await page.snapshot({ scope: "subtree", root: INPUT.root });
  else if (action === "resume" || INPUT.includeSnapshot !== false) snapshot = await page.snapshot();
  return { ...await info(), snapshot, popups: receipt?.popups?.map(({ label }) => ({ label })), dialog: receipt?.dialog };
}
// Never forward raw CLI stacks, page data or host paths on the error channel.
const result = await run().catch(e => {
  const code = /EGO_[A-Z_]+|SIGTERM|timed?\s*out/i.exec(String(e?.code) + " " + String(e))?.[0];
  return { spaceId: task?.spaceId, error: "浏览器操作失败：" + (code ?? "请检查当前页面和控制权。") };
});
console.log("__PA_BROWSER_JSON__:" + JSON.stringify(result));
`;

export class EgoLiteBrowserAdapter implements BrowserAdapter {
  readonly name = "ego_lite";
  private readonly sessionSpaces = new Map<string, { spaceId: number; name: string }>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly processes = new Set<Bun.Subprocess>();
  private disposed = false;

  constructor(private readonly options: EgoLiteBrowserOptions = {}) {}

  private binary() {
    const fallback = path.join(os.homedir(), ".local", "bin", "ego-browser");
    return this.options.executablePath || (this.options.env ?? process.env).EGO_BROWSER_BIN || Bun.which("ego-browser")
      || (fs.existsSync(fallback) ? fallback : null);
  }

  async checkStatus(): Promise<BrowserAdapterStatus> {
    const unavailable = (detail: string) => ({ adapter: this.name, available: false, detail });
    try {
      if (this.disposed) return unavailable("浏览器适配器已关闭。");
      const bin = this.binary();
      if (!bin && !this.options.runVersion) return unavailable("未检测到 ego-browser");
      const result = this.options.runVersion ? await this.options.runVersion(bin ?? "ego-browser") : await this.runNodeScript(bin!, 3000);
      if (result.exitCode !== 0 || result.timedOut || result.signalCode) return unavailable("ego-browser 版本检测失败或超时");
      // The installed macOS CLI prints --version on stderr, even on success.
      const version = [result.stdout, result.stderr ?? ""].join("\n").split(/\r?\n/).map(s => s.trim())
        .find(s => s && !s.startsWith("[ego-browser:notice]"));
      return { adapter: this.name, available: true, version, detail: "Ego Lite 可用" };
    } catch { return unavailable("未检测到可执行的 ego-browser"); }
  }

  private async runNodeScript(bin: string, timeoutMs: number, script?: string): Promise<ProcessResult> {
    const proc = Bun.spawn([bin, script === undefined ? "--version" : "nodejs"], {
      stdin: script === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe",
    });
    this.processes.add(proc);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, timeoutMs);
    try {
      const stdout = new Response(proc.stdout).text(), stderr = new Response(proc.stderr).text();
      if (script !== undefined && proc.stdin) {
        try {
          proc.stdin.write(script);
          await proc.stdin.end();
        } catch { /* Child may have exited before stdin finished; collect exitCode/stderr below. */ }
      }
      const [exitCode, out, err] = await Promise.all([proc.exited, stdout, stderr]);
      return { exitCode, stdout: out, stderr: err, signalCode: proc.signalCode, timedOut };
    } finally {
      clearTimeout(timer);
      if (proc.exitCode === null && !proc.signalCode) proc.kill();
      this.processes.delete(proc);
    }
  }

  dispose() {
    this.disposed = true;
    for (const proc of this.processes) proc.kill();
    this.sessionSpaces.clear();
  }

  read(request: BrowserReadRequest): Promise<BrowserReadResult> { return this.invoke(request); }
  act(request: BrowserActRequest): Promise<BrowserActResult> { return this.invoke(request); }
  handOff(request: BrowserHandOffRequest): Promise<BrowserHandOffResult> { return this.invoke({ ...request, action: "hand_off" }); }

  private async invoke<T>(request: BrowserReadRequest | BrowserActRequest | (BrowserHandOffRequest & { action: "hand_off" })): Promise<T> {
    const { sessionKey, action, ...params } = request;
    const previous = this.queues.get(sessionKey);
    const { promise: tail, resolve: release } = Promise.withResolvers<void>();
    this.queues.set(sessionKey, tail);
    try {
      await previous;
      if (this.disposed) throw new Error("浏览器适配器已关闭。");
      const bin = this.binary();
      if (!bin && !this.options.runScript) throw new Error("未检测到 ego-browser");
      const saved = this.sessionSpaces.get(sessionKey);
      const spaceName = saved?.name ?? `${("spaceName" in params && params.spaceName?.trim()) || "Personal Agent"} · ${randomUUID()}`;
      const timeoutMs = Math.max(5000, Math.min(60000, params.timeoutMs ?? 30000));
      const payload = { ...params, action, spaceName, savedSpaceId: saved?.spaceId ?? null, timeoutMs };
      const script = `const INPUT = ${safeJson(payload)};\n${EGO_SCRIPT}`;
      const proc = this.options.runScript ? await this.options.runScript(script, timeoutMs, bin ?? "ego-browser")
        : await this.runNodeScript(bin!, timeoutMs, script);
      const stdoutLines = proc.stdout.split(/\r?\n/);
      const stderrLines = (proc.stderr ?? "").split(/\r?\n/);
      const logs = [...stdoutLines, ...stderrLines];
      const notice = logs.filter(s => s.startsWith("[ego-browser:notice]")).join("\n");
      // On macOS, ego-browser nodejs writes console.log() output to stderr (same as --version).
      const line = stdoutLines.findLast(s => s.startsWith(SENTINEL)) ?? stderrLines.findLast(s => s.startsWith(SENTINEL));
      if (proc.timedOut || proc.signalCode || proc.exitCode !== 0 || !line) {
        const signal = proc.signalCode === 15 || proc.exitCode === 143 ? "SIGTERM" : proc.signalCode;
        const code = proc.timedOut ? "timeout" : signal || uncertain.exec(logs.join("\n"))?.[0];
        throw new Error(`ego-browser 执行失败：${code ?? `exit ${proc.exitCode}`}`);
      }
      let result;
      try { result = JSON.parse(line.slice(SENTINEL.length)); }
      catch { throw new Error("ego-browser 返回了无效的 JSON 结果。"); }
      if (typeof result.spaceId === "number" && !this.disposed) this.sessionSpaces.set(sessionKey, { spaceId: result.spaceId, name: spaceName });
      if (result.error) throw new Error(result.error);
      if (action === "close" || result.spaceId === null) this.sessionSpaces.delete(sessionKey);
      return { ...result, adapter: this.name, ...(action !== "hand_off" && { action }), ...(notice && { notice }) };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (mutating.has(action) && uncertain.test(`${code} ${error}`)) {
        throw new IndeterminateSideEffectError(`浏览器 ${action} 操作结果未知，请检查页面后再决定是否重试。`, { action });
      }
      throw error;
    } finally {
      release();
      if (this.queues.get(sessionKey) === tail) this.queues.delete(sessionKey);
    }
  }
}

function sanitizeBrowserText(text: string, maxChars: number): string {
  const redacted = text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, "[REDACTED_SECRET]")
    .replace(/\b(?:sk-[\w-]{6,}|gh[pousr]_[\w-]{6,}|AKIA[0-9A-Z]{16}|Bearer\s+[\w.~+/=-]+)/gi, "[REDACTED_SECRET]");
  const clean = stripInjectedInstructions(redacted);
  if (clean.length <= maxChars) return clean;
  const note = "\n…[已截断]".slice(0, Math.max(0, maxChars));
  return clean.slice(0, Math.max(0, maxChars - note.length)).replace(/[\uD800-\uDBFF]$/, "") + note;
}

function isLocalHost(url: URL) {
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "").toLowerCase();
  return !host || /(^|\.)(localhost|local|internal)$|^(localhost\.localdomain|ip6-localhost|ip6-loopback|metadata)$/.test(host)
    || (isIP(host) !== 0 && isPrivateOrLocalIp(host));
}

function safeTab(tab: BrowserTabInfo): BrowserTabInfo {
  const url = URL.parse(tab.url);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || isLocalHost(url)) {
    return { ...tab, url: "[local_or_internal_url]", title: "[local_or_internal_tab]" };
  }
  return { ...tab, url: sanitizeBrowserText(tab.url, 4096), title: sanitizeBrowserText(tab.title, 500) };
}

function verifyScreenshot(workspace: ReversibleWorkspace, relative: string) {
  const file = workspace.resolveSafePath(relative);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error("浏览器未生成安全的截图文件。");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const head = Buffer.alloc(16), tail = Buffer.alloc(12);
    if (stat.size < 45 || fs.readSync(fd, head, 0, head.length, 0) !== head.length || detectImageMime(head) !== "image/png"
      || head.toString("ascii", 12) !== "IHDR" || fs.readSync(fd, tail, 0, tail.length, stat.size - 12) !== tail.length
      || tail.toString("ascii", 4, 8) !== "IEND") throw new Error("截图不是有效的 PNG 文件。");
  } finally { fs.closeSync(fd); }
}

const readActions = ["navigate", "snapshot", "screenshot", "tabs", "hand_off", "close"] as const;
const actActions = ["click", "fill", "press", "select", "scroll", "wait", "resume"] as const;
const common = {
  pageLabel: { type: "string", minLength: 1 }, timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
} as const;
const external = { egressTarget: "search_mcp", resultDataClass: "personal", untrustedOutput: true } as const;

export function createBrowserTools({ adapter, workspace, ssrfOptions, maxSnapshotChars = 12_000 }: {
  adapter: BrowserAdapter; workspace: ReversibleWorkspace; ssrfOptions?: SsrfCheckOptions; maxSnapshotChars?: number;
}): ToolHandler[] {
  async function checkedUrl(url: string) {
    const parsed = await assertSafeExternalUrl(url, ssrfOptions);
    if (isLocalHost(parsed)) throw new Error("Blocked SSRF: local/internal hostname.");
    if (parsed.username || parsed.password) throw new Error("浏览器网址不得包含登录凭证。");
  }
  function metadata(result: BrowserReadResult | BrowserActResult | BrowserHandOffResult) {
    return {
      adapter: result.adapter, spaceId: result.spaceId, pageLabel: result.pageLabel,
      notice: result.notice && sanitizeBrowserText(result.notice, 500),
    };
  }
  async function clean(result: BrowserReadResult | BrowserActResult | BrowserHandOffResult) {
    if (result.url && result.url !== "about:blank") await checkedUrl(result.url);
    return {
      ...metadata(result),
      url: result.url && sanitizeBrowserText(result.url, 4096), title: result.title && sanitizeBrowserText(result.title, 500),
      snapshot: "snapshot" in result && result.snapshot ? sanitizeBrowserText(result.snapshot, maxSnapshotChars) : undefined,
    };
  }
  return [
    {
      descriptor: {
        name: "browser_read", description: "在已登录的浏览器中打开公网网页、读取快照、截图、列出标签或关闭任务空间。登录、验证码、2FA 和支付必须 hand_off 交给用户。",
        defaultPermission: "auto_allow", sideEffect: false, ...external,
        parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
          ...common, action: { type: "string", enum: readActions }, url: { type: "string" },
          scope: { type: "string", enum: ["viewport", "full_page", "subtree"] }, root: { type: "string" },
          spaceName: { type: "string" }, keepPages: { type: "array", items: { type: "string" } }, reason: { type: "string" },
        } },
      },
      async execute(args, ctx) {
        if (ctx.channelDataScope === "public_only") throw new Error("公开渠道禁止访问个人浏览器。");
        const { action, pageLabel, timeoutMs, url, scope, root, keepPages, spaceName, reason } = args as
          Omit<BrowserReadRequest, "action" | "sessionKey"> & { action: typeof readActions[number]; reason?: string };
        if (!readActions.includes(action)) throw new Error("未知浏览器读取操作。");
        const base = { sessionKey: ctx.sessionId, pageLabel, timeoutMs };
        if (action === "hand_off") {
          const result = await adapter.handOff({ ...base, reason: reason?.trim() || "需要用户在浏览器中完成登录、验证码、二次验证或支付等人工步骤。" });
          return { output: { ...await clean(result), action, handedOff: result.handedOff, reason: sanitizeBrowserText(result.reason, 500) } };
        }
        if (action === "navigate") {
          if (!url?.trim()) throw new Error("navigate 需要 url。");
          await checkedUrl(url);
        }
        if (action === "snapshot" && scope === "subtree" && !root?.trim()) throw new Error("子树快照需要 root（例如 @12）。");
        let relative: string | undefined, saveScreenshotPath: string | undefined;
        if (action === "screenshot") {
          const dir = workspace.resolveSafePath("browser_screenshots");
          fs.mkdirSync(dir, { mode: 0o700, recursive: true });
          relative = `browser_screenshots/${Date.now()}-${randomUUID()}.png`;
          saveScreenshotPath = workspace.resolveSafePath(relative);
        }
        try {
          const result = await adapter.read({ ...base, action, url, scope, root, keepPages, spaceName, saveScreenshotPath });
          if (action === "tabs") return { output: { ...metadata(result), action, tabs: (result.tabs ?? []).map(safeTab) } };
          if (action === "close") return { output: { ...metadata(result), action, closed: result.closed } };
          const output = await clean(result);
          if (relative) verifyScreenshot(workspace, relative);
          return { output: { ...output, action, screenshotWorkspacePath: relative } };
        } catch (error) {
          if (saveScreenshotPath) {
            workspace.resolveSafePath("browser_screenshots");
            fs.rmSync(saveScreenshotPath, { force: true });
          }
          throw error;
        }
      },
    },
    {
      descriptor: {
        name: "browser_act", description: "在当前浏览器页面执行交互或等待。用户明确确认已完成人工步骤后，才可 resume 恢复控制。",
        defaultPermission: "single_approval", sideEffect: true, ...external,
        nonSandboxWarning: "将在你本机已登录的浏览器中执行真实网页交互操作（点击/填写/提交等），请核对目标与参数；登录、验证码、2FA 或支付步骤请改用 browser_read(action='hand_off') 交由用户手动完成。",
        parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
          ...common, action: { type: "string", enum: actActions }, selector: { type: "string" }, value: { type: "string" },
          selectBy: { type: "string", enum: ["auto", "value", "label", "index"] },
          scrollDeltaY: { type: "integer", minimum: -5000, maximum: 5000 },
          waitForSelector: { type: "string" }, waitForUrl: { type: "string" },
          label: { type: "string", maxLength: 80, description: "仅用于 click/scroll 的 3–6 词光标说明" }, includeSnapshot: { type: "boolean" },
        } },
      },
      async execute(args, ctx) {
        if (ctx.channelDataScope === "public_only") throw new Error("公开渠道禁止操作个人浏览器。");
        const request = { ...args, sessionKey: ctx.sessionId } as BrowserActRequest;
        const { action, selector, value, selectBy, waitForSelector, waitForUrl } = request;
        if (!actActions.includes(action)) throw new Error("未知浏览器交互操作。");
        if (["click", "fill", "select"].includes(action) && !selector?.trim()) throw new Error(`${action} 需要 selector。`);
        if (["fill", "press", "select"].includes(action) && (typeof value !== "string" || (action === "press" && !value.trim()))) throw new Error(`${action} 需要 value。`);
        if (action === "select" && selectBy === "index" && (!/^\d+$/.test(value!) || !Number.isSafeInteger(Number(value)))) throw new Error("select 索引必须是非负整数。");
        if (action === "wait" && !waitForSelector?.trim() && !waitForUrl?.trim()) throw new Error("wait 需要 waitForSelector 或 waitForUrl。");
        const result = await adapter.act(request);
        const dialog = result.dialog && { type: result.dialog.type, message: result.dialog.message && sanitizeBrowserText(result.dialog.message, 1000) };
        return { output: { ...await clean(result), action, popups: result.popups?.map(({ label }) => ({ label })), dialog } };
      },
    },
  ];
}
