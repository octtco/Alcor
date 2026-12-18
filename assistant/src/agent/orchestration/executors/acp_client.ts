import type { ChildProcess } from "node:child_process";
import { buildSanitizedChildEnv, spawnManagedProcess, terminateProcessGroup } from "../../../kernel/process_control.ts";
import type { AcpRawFrameEvent } from "../../observability/acp_frame_recorder.ts";

export interface AcpMcpServerConfig {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export interface AcpClientCapabilities {
  fs?: { readTextFile?: boolean; writeTextFile?: boolean };
  terminal?: boolean;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: { name?: string; title?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    mcpCapabilities?: { http?: boolean; sse?: boolean };
    sessionCapabilities?: { resume?: Record<string, unknown>; fork?: Record<string, unknown>; list?: Record<string, unknown> };
  };
  authMethods?: Array<{ id: string; name?: string; description?: string }>;
}

export interface AcpSessionModeOption {
  id: string;
  name?: string;
  description?: string;
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes?: { currentModeId?: string; availableModes?: AcpSessionModeOption[] };
  models?: { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string }> };
  configOptions?: Array<{ id: string; name?: string; currentValue?: string; options?: Array<{ value: string; name?: string }> }>;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
}

export interface AcpToolCallInfo {
  toolCallId?: string;
  title?: string;
  name?: string;
  kind?: string;
  status?: string;
  rawInput?: Record<string, unknown>;
  rawOutput?: unknown;
  locations?: Array<{ path?: string; line?: number }>;
  content?: Array<{ type?: string; path?: string; oldText?: string; newText?: string; text?: string; content?: { type?: string; text?: string } }>;
}

export interface AcpPermissionRequest {
  requestId: string | number;
  sessionId: string;
  title?: string;
  description?: string;
  toolCall?: AcpToolCallInfo;
  options: AcpPermissionOption[];
}

export type AcpPermissionResponse = {
  outcome:
    | { outcome: "selected"; optionId: string }
    | { outcome: "cancelled" };
};

export interface AcpSessionUpdatePayload {
  sessionUpdate: string;
  content?: { type?: string; text?: string } | Array<{ type?: string; path?: string; oldText?: string; newText?: string; text?: string; content?: { type?: string; text?: string } }>;
  toolCallId?: string;
  title?: string;
  name?: string;
  kind?: string;
  status?: string;
  rawInput?: Record<string, unknown>;
  rawOutput?: unknown;
  locations?: Array<{ path?: string; line?: number }>;
  entries?: Array<{ content?: string; status?: string; priority?: string }>;
  currentModeId?: string;
  [key: string]: unknown;
}

export interface AcpSessionUpdateEvent {
  sessionId: string;
  update: AcpSessionUpdatePayload;
}

export interface AcpUsageMetrics {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cacheReadTokens?: number;
  totalTokens?: number;
}

export interface AcpPromptResult {
  stopReason: string;
  usage?: AcpUsageMetrics;
}

export interface AcpClientOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  baseEnv?: NodeJS.ProcessEnv;
  extraEnv?: Record<string, string | undefined>;
  allowGeminiApiKey?: boolean;
  onSessionUpdate?: (event: AcpSessionUpdateEvent) => void;
  onPermissionRequest?: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>;
  onFrame?: (event: AcpRawFrameEvent) => void;
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void;
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export class AcpRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown,
  ) {
    super(`ACP RPC error (${code}): ${message}`);
    this.name = "AcpRpcError";
  }
}

/**
 * Pure 0-dependency Agent Client Protocol (ACP v1) JSON-RPC 2.0 over stdio client.
 * Runs child agents inside isolated POSIX process groups via L0 `kernel/process_control.ts`.
 */
export class AcpStdioClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<string, PendingRpc>();
  private readonly stderrChunks: string[] = [];
  private nextId = 1;
  private stdoutBuf = "";
  private closed = false;
  private initialized = false;
  private exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  private updateHandler?: (event: AcpSessionUpdateEvent) => void;
  private permissionHandler?: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>;
  private frameHandler?: (event: AcpRawFrameEvent) => void;
  public agentCapabilities: AcpInitializeResult["agentCapabilities"] = undefined;
  public agentInfo: AcpInitializeResult["agentInfo"] = undefined;

  constructor(private readonly options: AcpClientOptions) {
    this.updateHandler = options.onSessionUpdate;
    this.permissionHandler = options.onPermissionRequest;
    this.frameHandler = options.onFrame;
    const env = buildSanitizedChildEnv({
      baseEnv: options.baseEnv,
      extraEnv: options.extraEnv,
      allowGeminiApiKey: options.allowGeminiApiKey,
    });
    this.child = spawnManagedProcess(options.command, options.args, { cwd: options.cwd, env });
    this.bindStreams();
  }

  public get pid(): number | undefined { return this.child.pid; }

  public isAlive(): boolean {
    return !this.closed && this.exitInfo === null && this.child.exitCode === null && !this.child.killed;
  }

  public isInitialized(): boolean { return this.initialized && this.isAlive(); }

  public getStderrTail(): string { return this.stderrChunks.join("").trim().slice(-2000); }
  public getExitInfo(): { code: number | null; signal: NodeJS.Signals | null } | null { return this.exitInfo; }

  public setHandlers(handlers: {
    onSessionUpdate?: (event: AcpSessionUpdateEvent) => void;
    onPermissionRequest?: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>;
    onFrame?: (event: AcpRawFrameEvent) => void;
  }): void {
    if ("onSessionUpdate" in handlers) this.updateHandler = handlers.onSessionUpdate;
    if ("onPermissionRequest" in handlers) this.permissionHandler = handlers.onPermissionRequest;
    if ("onFrame" in handlers) this.frameHandler = handlers.onFrame;
  }

  private emitFrame(event: AcpRawFrameEvent): void {
    if (!this.frameHandler) return;
    try { this.frameHandler(event); } catch { /* frame recording is strictly fail-open */ }
  }

  private bindStreams(): void {
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      let idx = this.stdoutBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.stdoutBuf.slice(0, idx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        if (line) this.handleLine(line);
        idx = this.stdoutBuf.indexOf("\n");
      }
    });

    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderrChunks.push(chunk);
      while (this.stderrChunks.length > 60) this.stderrChunks.shift();
    });

    this.child.on("error", (err) => {
      this.failAllPending(new Error(`ACP process spawn/IO error: ${err.message}`));
    });

    this.child.on("close", (code, signal) => {
      this.exitInfo = { code, signal };
      const tail = this.getStderrTail();
      this.emitFrame({
        direction: "meta",
        eventKind: "process_exit",
        method: "process/exit",
        payload: { pid: this.child.pid ?? null, code, signal, stderrTail: tail.slice(-1000) },
      });
      const suffix = tail ? ` (${tail.slice(-300)})` : "";
      this.failAllPending(new Error(`ACP process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${suffix}`));
      this.options.onExit?.({ code, signal, stderr: tail });
    });
  }

  private failAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
  }

  private writeFrame(payload: Record<string, unknown>, eventKind?: string): void {
    if (!this.isAlive() || !this.child.stdin || this.child.stdin.destroyed) {
      throw new Error("ACP stdin is closed.");
    }
    this.emitFrame({
      direction: "outbound",
      rpcId: (typeof payload.id === "string" || typeof payload.id === "number") ? payload.id : null,
      method: typeof payload.method === "string" ? payload.method : (eventKind ?? null),
      eventKind,
      payload,
    });
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      this.emitFrame({
        direction: "inbound",
        eventKind: "stdout_non_json",
        method: "stdout/non_json",
        payload: { line: line.slice(0, 500) },
      });
      return; // Ignore non-JSON banner/noise on stdout
    }
    if (!msg || typeof msg !== "object") return;

    // 1. Response to an outgoing client request
    if (msg.id !== undefined && msg.method === undefined) {
      const key = String(msg.id);
      const entry = this.pending.get(key);
      this.emitFrame({
        direction: "inbound",
        rpcId: msg.id,
        method: entry?.method ?? null,
        eventKind: msg.error ? "rpc_error" : "rpc_response",
        payload: msg,
      });
      if (!entry) return;
      this.pending.delete(key);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new AcpRpcError(
          typeof msg.error.code === "number" ? msg.error.code : -32000,
          String(msg.error.message ?? "Unknown ACP RPC error"),
          msg.error.data,
        ));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Notification from Agent -> Client
    if (msg.method && msg.id === undefined) {
      this.emitFrame({
        direction: "inbound",
        rpcId: null,
        method: msg.method,
        eventKind: "notification",
        payload: msg.params ?? {},
      });
      if (msg.method === "session/update" && msg.params) {
        const sessionId = typeof msg.params.sessionId === "string" ? msg.params.sessionId : "";
        const update = (msg.params.update && typeof msg.params.update === "object")
          ? (msg.params.update as AcpSessionUpdatePayload)
          : null;
        if (update && typeof update.sessionUpdate === "string") {
          try { this.updateHandler?.({ sessionId, update }); } catch { /* isolate callback errors */ }
        }
      }
      return;
    }

    // 3. Incoming Request from Agent -> Client (requires JSON-RPC response!)
    if (msg.method && msg.id !== undefined) {
      this.emitFrame({
        direction: "inbound",
        rpcId: msg.id,
        method: msg.method,
        eventKind: msg.method === "session/request_permission" ? "permission_request" : "agent_request",
        payload: msg.params ?? {},
      });
      void this.handleAgentRequest(msg.id, msg.method, msg.params ?? {});
    }
  }

  private async handleAgentRequest(id: string | number, method: string, params: Record<string, unknown>): Promise<void> {
    if (method === "session/request_permission") {
      const rawOptions = Array.isArray(params.options) ? params.options : [];
      const options: AcpPermissionOption[] = rawOptions
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
        .map((o) => ({
          optionId: String(o.optionId ?? o.id ?? ""),
          name: String(o.name ?? o.label ?? o.optionId ?? "Option"),
          kind: String(o.kind ?? "allow_once"),
        }))
        .filter((o) => Boolean(o.optionId));

      const request: AcpPermissionRequest = {
        requestId: id,
        sessionId: typeof params.sessionId === "string" ? params.sessionId : "",
        title: typeof params.title === "string" ? params.title : undefined,
        description: typeof params.description === "string" ? params.description : undefined,
        toolCall: (params.toolCall && typeof params.toolCall === "object") ? (params.toolCall as AcpToolCallInfo) : undefined,
        options,
      };

      try {
        const response: AcpPermissionResponse = this.permissionHandler
          ? await this.permissionHandler(request)
          : { outcome: { outcome: "cancelled" } };
        if (this.isAlive()) {
          this.writeFrame({ jsonrpc: "2.0", id, result: response }, "permission_response");
        }
      } catch (err) {
        if (this.isAlive()) {
          this.writeFrame({
            jsonrpc: "2.0",
            id,
            result: { outcome: { outcome: "cancelled" } },
          }, "permission_response");
        }
        void err;
      }
      return;
    }

    // Unimplemented client methods (e.g. fs/* or terminal/* when capabilities are false) return standard JSON-RPC -32601
    if (this.isAlive()) {
      this.writeFrame({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Client method not supported: ${method}` },
      });
    }
  }

  public request<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    if (!this.isAlive()) return Promise.reject(new Error(`ACP client is not alive for ${method}.`));
    const id = this.nextId++;
    const key = String(id);
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pending.delete(key);
            this.emitFrame({
              direction: "meta",
              rpcId: id,
              method,
              eventKind: "rpc_timeout",
              payload: { method, timeoutMs },
            });
            reject(new Error(`ACP request '${method}' timed out after ${timeoutMs}ms.`));
          }, timeoutMs)
        : null;
      this.pending.set(key, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        this.writeFrame({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(key);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public notify(method: string, params: Record<string, unknown> = {}): void {
    if (!this.isAlive()) return;
    try {
      this.writeFrame({ jsonrpc: "2.0", method, params });
    } catch { /* best-effort notification */ }
  }

  public async initialize(options: {
    clientCapabilities?: AcpClientCapabilities;
    clientInfo?: { name: string; title?: string; version: string };
    timeoutMs?: number;
  } = {}): Promise<AcpInitializeResult> {
    const res = await this.request<AcpInitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: options.clientCapabilities ?? {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: options.clientInfo ?? { name: "alcor", title: "Alcor Personal Agent", version: "1.0.0" },
      },
      options.timeoutMs ?? 20_000,
    );
    this.initialized = true;
    this.agentCapabilities = res.agentCapabilities;
    this.agentInfo = res.agentInfo;
    return res;
  }

  public async newSession(params: {
    cwd: string;
    mcpServers?: readonly AcpMcpServerConfig[];
    timeoutMs?: number;
  }): Promise<AcpSessionNewResult> {
    return this.request<AcpSessionNewResult>(
      "session/new",
      { cwd: params.cwd, mcpServers: params.mcpServers ?? [] },
      params.timeoutMs ?? 25_000,
    );
  }

  public async loadSession(params: {
    sessionId: string;
    cwd: string;
    mcpServers?: readonly AcpMcpServerConfig[];
    timeoutMs?: number;
  }): Promise<AcpSessionNewResult> {
    const res = await this.request<Partial<AcpSessionNewResult> | null>(
      "session/load",
      { sessionId: params.sessionId, cwd: params.cwd, mcpServers: params.mcpServers ?? [] },
      params.timeoutMs ?? 25_000,
    );
    return {
      sessionId: res?.sessionId ?? params.sessionId,
      modes: res?.modes,
      models: res?.models,
      configOptions: res?.configOptions,
    };
  }

  public async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId }, 10_000);
  }

  public async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    await this.request("session/set_config_option", { sessionId, configId, value }, 10_000);
  }

  public async prompt(
    sessionId: string,
    promptBlocks: ReadonlyArray<{ type: "text"; text: string }>,
    options: { timeoutMs?: number } = {},
  ): Promise<AcpPromptResult> {
    return this.request<AcpPromptResult>(
      "session/prompt",
      { sessionId, prompt: promptBlocks },
      options.timeoutMs ?? 900_000,
    );
  }

  public cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  public async close(waitMs = 1500): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { this.child.stdin?.end(); } catch { /* ignore */ }
    this.failAllPending(new Error("ACP client closed."));
    await terminateProcessGroup(this.child, waitMs);
  }
}
