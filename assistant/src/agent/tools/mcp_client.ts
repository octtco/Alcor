import type { Subprocess } from "bun";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { KernelToolGateway, ToolHandler } from "../../kernel/tool_gateway.ts";
import type { ToolJsonSchema } from "../../types.ts";

export type McpTrustLevel = "audited_local" | "untrusted_third_party";

export interface McpServerRecord {
  id: string;
  name: string;
  command: string;
  args: string[];
  envKeys: string[];
  enabled: boolean;
  trustLevel: McpTrustLevel;
  hostPermissionsNote: string;
  createdAt: string;
  updatedAt: string;
}

interface RawMcpServerRow {
  id: string;
  name: string;
  command: string;
  args_json: string;
  env_keys_json: string;
  enabled: number;
  trust_level: McpTrustLevel;
  host_permissions_note: string;
  created_at: string;
  updated_at: string;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Lightweight stdio JSON-RPC 2.0 MCP connection using native Bun.spawn (zero npm dependencies).
 */
class StdioMcpConnection {
  private proc: Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private closed = false;

  constructor(
    private readonly server: McpServerRecord,
    private readonly envLookup: Record<string, string | undefined> = process.env,
    private readonly onDisconnect?: () => void
  ) {}

  public async connect(): Promise<Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>> {
    const childEnv: Record<string, string> = {
      PATH: this.envLookup.PATH ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
      HOME: this.envLookup.HOME ?? "",
    };
    for (const key of this.server.envKeys) {
      if (this.envLookup[key] !== undefined) {
        childEnv[key] = this.envLookup[key]!;
      }
    }

    this.proc = Bun.spawn([this.server.command, ...this.server.args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: childEnv,
    });

    this.startReadLoop();

    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "personal-agent", version: "0.1.0" },
    });
    this.notify("notifications/initialized", {});

    const listRes = (await this.request("tools/list", {})) as {
      tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
    };
    return Array.isArray(listRes?.tools) ? listRes.tools : [];
  }

  public async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request("tools/call", { name: toolName, arguments: args });
  }

  public close(): void {
    this.closed = true;
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error("MCP server connection closed."));
      this.pending.delete(id);
    }
    try {
      this.proc?.kill();
    } catch {
      // ignore
    }
    this.proc = null;
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc || this.closed) return;
    const msg = `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`;
    this.proc.stdin.write(msg);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 10_000): Promise<unknown> {
    if (!this.proc || this.closed) {
      return Promise.reject(new Error(`MCP server '${this.server.name}' is not connected.`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const msg = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
      this.proc!.stdin.write(msg);
    });
  }

  private startReadLoop(): void {
    const stdout = this.proc?.stdout;
    if (!stdout) return;

    (async () => {
      const reader = stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!this.closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (typeof parsed.id === "number") {
              const p = this.pending.get(parsed.id);
              if (p) {
                clearTimeout(p.timer);
                this.pending.delete(parsed.id);
                if (parsed.error) {
                  const errMsg =
                    typeof (parsed.error as Record<string, unknown>).message === "string"
                      ? String((parsed.error as Record<string, unknown>).message)
                      : JSON.stringify(parsed.error);
                  p.reject(new Error(errMsg));
                } else {
                  p.resolve(parsed.result);
                }
              }
            }
          }
        }
      } catch {
        // Stream terminated
      } finally {
        reader.releaseLock();
        if (!this.closed) {
          this.closed = true;
          for (const [id, p] of this.pending.entries()) {
            clearTimeout(p.timer);
            p.reject(new Error(`MCP server '${this.server.name}' process exited unexpectedly.`));
            this.pending.delete(id);
          }
          this.proc = null;
          this.onDisconnect?.();
        }
      }
    })();
  }
}

function sanitizeMcpSchema(raw?: Record<string, unknown>): ToolJsonSchema {
  const properties: ToolJsonSchema["properties"] = {};
  const rawProps = raw?.properties;
  if (rawProps && typeof rawProps === "object" && !Array.isArray(rawProps)) {
    for (const [key, val] of Object.entries(rawProps as Record<string, unknown>)) {
      if (val && typeof val === "object") {
        const t = (val as Record<string, unknown>).type;
        const safeType =
          t === "string" || t === "number" || t === "integer" || t === "boolean" || t === "array" || t === "object"
            ? t
            : "string";
        properties[key] = {
          type: safeType,
          description:
            typeof (val as Record<string, unknown>).description === "string"
              ? String((val as Record<string, unknown>).description).slice(0, 240)
              : undefined,
        };
      }
    }
  }
  const required = Array.isArray(raw?.required) ? raw.required.map(String) : undefined;
  return { type: "object", properties, required };
}

/**
 * Two-Tier Trust MCP Manager (v5.4 Section 9.3):
 * - Tier 1 (Server Trust): Servers register DISABLED by default; unknown third-party servers stay disabled
 *   until explicitly enabled by the user with clear host-permission disclosure.
 * - Tier 2 (Tool Policy): Discovered tools enter `KernelToolGateway` with `single_approval` default &
 *   `untrustedOutput: true` so MCP responses can NEVER alter Kernel permissions.
 */
export class McpManager {
  private readonly connections = new Map<string, StdioMcpConnection>();
  private readonly discoveredTools = new Map<string, string[]>();

  constructor(
    private readonly db: KernelDatabase,
    private readonly toolGateway: KernelToolGateway
  ) {}

  public listServers(): Array<McpServerRecord & { connected: boolean; tools: string[] }> {
    const rows = this.db.raw
      .query<RawMcpServerRow, []>("SELECT * FROM mcp_servers ORDER BY name ASC")
      .all();
    return rows.map((r) => {
      const rec = this.mapRow(r);
      return {
        ...rec,
        connected: this.connections.has(rec.id),
        tools: this.discoveredTools.get(rec.id) ?? [],
      };
    });
  }

  public getServer(id: string): McpServerRecord | null {
    const row = this.db.raw
      .query<RawMcpServerRow, [string]>("SELECT * FROM mcp_servers WHERE id = ?")
      .get(id);
    return row ? this.mapRow(row) : null;
  }

  public registerServer(input: {
    name: string;
    command: string;
    args?: string[];
    envKeys?: string[];
    trustLevel?: McpTrustLevel;
    hostPermissionsNote?: string;
  }): McpServerRecord {
    const cleanName = input.name.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!cleanName) throw new Error("MCP server name is required.");
    if (!input.command.trim()) throw new Error("MCP server command is required.");

    const now = new Date().toISOString();
    const id = `mcp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const trustLevel: McpTrustLevel = input.trustLevel ?? "untrusted_third_party";
    const note =
      input.hostPermissionsNote?.trim() ||
      "该本地 MCP Server 启动后将继承当前 macOS 用户的宿主机权限；所有工具返回内容均按不可信数据处理。";

    // Always inserted DISABLED (`enabled = 0`) — never auto-run on registration
    this.db.raw
      .query(
        `INSERT INTO mcp_servers (id, name, command, args_json, env_keys_json, enabled, trust_level, host_permissions_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        id,
        cleanName,
        input.command.trim(),
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.envKeys ?? []),
        trustLevel,
        note,
        now,
        now
      );

    this.db.appendAuditEvent({
      eventType: "mcp.server_registered",
      actor: "user",
      dataClass: "public",
      payload: { id, name: cleanName, trustLevel, enabled: false },
    });

    return this.getServer(id)!;
  }

  public async enableServer(id: string): Promise<{ server: McpServerRecord; registeredTools: string[] }> {
    const server = this.getServer(id);
    if (!server) throw new Error(`MCP server not found: ${id}`);

    // Disconnect previous handle if any
    this.disconnectServer(id);

    const conn = new StdioMcpConnection(server, process.env, () => {
      if (this.connections.get(id) === conn) {
        this.connections.delete(id);
        this.discoveredTools.delete(id);
        this.db.appendAuditEvent({
          eventType: "mcp.server_disconnected",
          actor: "kernel",
          dataClass: "public",
          payload: { id, name: server.name, reason: "process_exited" },
        });
      }
    });
    const tools = await conn.connect();
    this.connections.set(id, conn);

    const registeredTools: string[] = [];
    const prefix = `mcp_${server.name}_`;
    this.toolGateway.unregisterToolsByPrefix(prefix);

    for (const tool of tools) {
      const safeToolName = `${prefix}${tool.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const handler: ToolHandler = {
        descriptor: {
          name: safeToolName,
          description: `[MCP:${server.name} · 不可信外部工具] ${(tool.description ?? "").slice(0, 240)}`,
          parameters: sanitizeMcpSchema(tool.inputSchema),
          defaultPermission: "single_approval",
          sideEffect: true,
          egressTarget: "search_mcp",
          resultDataClass: "public",
          untrustedOutput: true,
        },
        async execute(args) {
          const result = await conn.callTool(tool.name, args);
          return { output: result, dataClass: "public" };
        },
      };
      this.toolGateway.registerTool(handler);
      registeredTools.push(safeToolName);
    }

    this.discoveredTools.set(id, registeredTools);
    this.db.raw
      .query("UPDATE mcp_servers SET enabled = 1, updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);

    this.db.appendAuditEvent({
      eventType: "mcp.server_enabled",
      actor: "user",
      dataClass: "public",
      payload: { id, name: server.name, toolCount: registeredTools.length },
    });

    return { server: this.getServer(id)!, registeredTools };
  }

  public disableServer(id: string): McpServerRecord {
    const server = this.getServer(id);
    if (!server) throw new Error(`MCP server not found: ${id}`);

    this.disconnectServer(id);
    this.toolGateway.unregisterToolsByPrefix(`mcp_${server.name}_`);
    this.db.raw
      .query("UPDATE mcp_servers SET enabled = 0, updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);

    this.db.appendAuditEvent({
      eventType: "mcp.server_disabled",
      actor: "user",
      dataClass: "public",
      payload: { id, name: server.name },
    });

    return this.getServer(id)!;
  }

  public deleteServer(id: string): void {
    const server = this.getServer(id);
    if (!server) return;
    this.disableServer(id);
    this.db.raw.query("DELETE FROM mcp_servers WHERE id = ?").run(id);
  }

  public async connectEnabledOnStartup(): Promise<void> {
    const rows = this.db.raw
      .query<RawMcpServerRow, []>("SELECT * FROM mcp_servers WHERE enabled = 1")
      .all();
    for (const r of rows) {
      try {
        await this.enableServer(r.id);
      } catch (err) {
        this.db.appendAuditEvent({
          eventType: "mcp.startup_connect_failed",
          actor: "kernel",
          dataClass: "public",
          payload: { id: r.id, name: r.name, error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  }

  public closeAll(): void {
    for (const id of Array.from(this.connections.keys())) {
      this.disconnectServer(id);
    }
  }

  private disconnectServer(id: string): void {
    const conn = this.connections.get(id);
    if (conn) {
      conn.close();
      this.connections.delete(id);
    }
    this.discoveredTools.delete(id);
  }

  private mapRow(row: RawMcpServerRow): McpServerRecord {
    const parseArr = (raw: string): string[] => {
      try {
        const p = JSON.parse(raw);
        return Array.isArray(p) ? p.map(String) : [];
      } catch {
        return [];
      }
    };
    return {
      id: row.id,
      name: row.name,
      command: row.command,
      args: parseArr(row.args_json),
      envKeys: parseArr(row.env_keys_json),
      enabled: row.enabled === 1,
      trustLevel: row.trust_level,
      hostPermissionsNote: row.host_permissions_note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
