import crypto from "node:crypto";
import type { KernelDatabase } from "../../kernel/db.ts";
import type { AssistantRuntime } from "../runtime.ts";

export interface TelegramAdapterConfig {
  botToken: string;
  allowedUserIds: string[];
  webBaseUrl: string;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: { id: number; username?: string; first_name?: string };
    chat: { id: number; type: string };
    text?: string;
  };
}

/**
 * Thin Telegram Adapter (v5.4 Sections 6, 8.1, 9.3 & Freeze Note #4):
 * - Active only while Mac is online (long polling, zero external npm dependencies).
 * - Strict user ID allowlist + SQLite `update_id` deduplication (prevents duplicate execution).
 * - Conservative privacy boundary:
 *   - Restricted tasks NEVER send content or sensitive titles to Telegram (only `受限任务 #ID` + signed Web link).
 *   - High-risk approvals NEVER occur in Telegram (always redirected to self-controlled Web Inbox via app-layer auth token).
 */
export class TelegramAdapter {
  private readonly apiBase: string;
  private readonly allowedSet: Set<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private running = false;
  private offset = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeWorkEvents: (() => void) | null = null;
  private readonly lastNotifiedWorkStatus = new Map<string, string>();
  private readonly chatSessionMap = new Map<string, string>();

  constructor(
    private readonly config: TelegramAdapterConfig,
    private readonly db: KernelDatabase,
    private readonly runtime: AssistantRuntime
  ) {
    this.apiBase = `https://api.telegram.org/bot${config.botToken}`;
    this.allowedSet = new Set(config.allowedUserIds.map((id) => id.trim()).filter(Boolean));
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.pollIntervalMs = config.pollIntervalMs ?? 2500;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNextPoll(100);
  }

  public stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.unsubscribeWorkEvents) {
      this.unsubscribeWorkEvents();
      this.unsubscribeWorkEvents = null;
    }
  }

  /**
   * Subscribes to Work Session terminal/paused updates and pushes privacy-safe notifications to allowed Telegram users.
   */
  public attachWorkNotifications(): void {
    if (this.unsubscribeWorkEvents || this.allowedSet.size === 0) return;
    this.unsubscribeWorkEvents = this.runtime.subscribe((event) => {
      if (event.type !== "work.updated") return;
      const ws = this.db.getSession(event.workSessionId);
      if (!ws || ws.kind !== "work") return;
      if (ws.status !== "completed" && ws.status !== "paused" && ws.status !== "failed") return;
      if (this.lastNotifiedWorkStatus.get(ws.id) === ws.status) return;
      this.lastNotifiedWorkStatus.set(ws.id, ws.status);
      const text = this.formatSafeTaskNotification({
        id: ws.id,
        title: ws.title,
        status: ws.status,
        dataClass: ws.dataClass,
      });
      for (const chatId of this.allowedSet) {
        void this.sendTelegramMessage(chatId, text).catch(() => undefined);
      }
    });
  }

  public isRunning(): boolean {
    return this.running;
  }

  /**
   * Generates a short-lived, single-scope app-layer Web deep-link token (stored hashed in SQLite).
   */
  public issueSignedWebLink(params: { sessionId?: string | null; scope: string; ttlSeconds?: number }): {
    url: string;
    token: string;
    expiresAt: string;
  } {
    const token = crypto.randomBytes(24).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + (params.ttlSeconds ?? 900) * 1000).toISOString();

    this.db.raw
      .query(
        `INSERT INTO web_auth_tokens (token_hash, session_id, scope, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`
      )
      .run(tokenHash, params.sessionId ?? null, params.scope, expiresAt, now.toISOString());

    const base = this.config.webBaseUrl.replace(/\/+$/, "");
    const query = new URLSearchParams({ auth_token: token });
    if (params.sessionId) query.set("session", params.sessionId);
    if (params.scope === "inbox") query.set("view", "inbox");
    return { url: `${base}/?${query.toString()}`, token, expiresAt };
  }

  public static verifyWebAuthToken(
    db: KernelDatabase,
    token: string,
    options: { consume?: boolean } = {}
  ): { valid: boolean; sessionId: string | null; scope: string | null; reason?: string } {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const row = db.raw
      .query<{ session_id: string | null; scope: string; expires_at: string; used_at: string | null }, [string]>(
        "SELECT session_id, scope, expires_at, used_at FROM web_auth_tokens WHERE token_hash = ?"
      )
      .get(tokenHash);
    if (!row) return { valid: false, sessionId: null, scope: null, reason: "Invalid token" };
    if (row.used_at) return { valid: false, sessionId: null, scope: null, reason: "Token already used" };
    if (Date.parse(row.expires_at) < Date.now()) {
      return { valid: false, sessionId: null, scope: null, reason: "Token expired" };
    }
    if (options.consume !== false) {
      const updated = db.raw
        .query("UPDATE web_auth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
        .run(new Date().toISOString(), tokenHash);
      if (updated.changes === 0) {
        return { valid: false, sessionId: null, scope: null, reason: "Token already used" };
      }
    }
    return { valid: true, sessionId: row.session_id, scope: row.scope };
  }

  /**
   * Formats a conservative task status notification for Telegram.
   * Restricted tasks NEVER expose title or details (Freeze Note #4).
   */
  public formatSafeTaskNotification(session: {
    id: string;
    title: string;
    status: string;
    dataClass: string;
  }): string {
    const isRestricted = session.dataClass === "restricted";
    const safeTitle = isRestricted ? `受限任务 #${session.id.slice(-4)}` : session.title;
    const link = this.issueSignedWebLink({ sessionId: session.id, scope: "task_view" });
    if (isRestricted) {
      return `[任务状态更新] ${safeTitle}（当前：${session.status}）\n因涉及受限隐私数据，具体详情请通过鉴权链接在自控 Web 控制台查看：\n${link.url}`;
    }
    return `[任务状态更新] ${safeTitle}（当前：${session.status}）\n查看完整工作台：\n${link.url}`;
  }

  /**
   * Processes a single Telegram update with strict allowlist + SQLite `update_id` deduplication.
   */
  public async handleUpdate(update: TelegramUpdate): Promise<{
    processed: boolean;
    reason?: string;
    replyText?: string;
  }> {
    const msg = update.message;
    if (!msg || !msg.text?.trim()) {
      return { processed: false, reason: "non_text_update" };
    }

    const fromId = msg.from ? String(msg.from.id) : "";
    const chatId = String(msg.chat.id);

    // 1. User ID allowlist check (fail-closed: never accept messages if allowlist is unconfigured)
    if (this.allowedSet.size === 0) {
      this.db.appendAuditEvent({
        eventType: "telegram.allowlist_empty_blocked",
        actor: "kernel",
        dataClass: "public",
        payload: { updateId: update.update_id, fromId, chatId },
      });
      return { processed: false, reason: "allowlist_not_configured" };
    }
    if (!this.allowedSet.has(fromId)) {
      this.db.appendAuditEvent({
        eventType: "telegram.unauthorized_blocked",
        actor: "kernel",
        dataClass: "public",
        payload: { updateId: update.update_id, fromId, chatId },
      });
      return { processed: false, reason: "unauthorized_user" };
    }

    // 2. Atomic SQLite update_id deduplication (prevents duplicate execution)
    const inserted = this.db.raw
      .query("INSERT OR IGNORE INTO telegram_updates (update_id, chat_id, session_id, processed_at) VALUES (?, ?, NULL, ?)")
      .run(update.update_id, chatId, new Date().toISOString());

    if (inserted.changes === 0) {
      return { processed: false, reason: "duplicate_update" };
    }

    const text = msg.text.trim();

    // Quick status command (non-sensitive summary + safe task index)
    if (text === "/status" || text === "/tasks") {
      const workSessions = this.db.listSessions("work").slice(0, 5);
      const lines = ["[助理在线 · 本机 Mac 运行中]"];
      if (workSessions.length === 0) {
        lines.push("当前暂无运行中的复杂事务。");
      } else {
        for (const ws of workSessions) {
          const safeTitle = ws.dataClass === "restricted" ? `受限任务 #${ws.id.slice(-4)}` : ws.title;
          lines.push(`- ${safeTitle} [${ws.status}] (ID: ${ws.id.slice(-6)})`);
        }
      }
      const replyText = lines.join("\n");
      await this.sendTelegramMessage(chatId, replyText);
      return { processed: true, replyText };
    }

    // Standard low-sensitivity chat routed through unified Runtime
    let sessionId = this.chatSessionMap.get(chatId);
    if (!sessionId || !this.db.getSession(sessionId)) {
      const existingTg = this.db
        .listSessions("bot")
        .find((s) => s.channel === `telegram:${chatId}` && s.dataClass !== "restricted");
      if (existingTg) {
        sessionId = existingTg.id;
      } else {
        const created = this.db.createSession({
          kind: "bot",
          title: "Telegram 随身对话",
          channel: `telegram:${chatId}`,
          dataClass: "personal",
        });
        sessionId = created.id;
      }
      this.chatSessionMap.set(chatId, sessionId);
    }

    this.db.raw
      .query("UPDATE telegram_updates SET session_id = ? WHERE update_id = ?")
      .run(sessionId, update.update_id);

    const turn = this.runtime.sendMessage({
      sessionId,
      content: text,
      dataClass: "personal",
    });
    const result = await turn.completion;

    // Never leak restricted outputs back to Telegram
    let replyText: string;
    if (result.assistantMessage.dataClass === "restricted") {
      const link = this.issueSignedWebLink({ sessionId, scope: "session_view" });
      replyText = `本次回复涉及受限隐私内容，已保存在本地 Web 控制台，不在 Telegram 展开。\n查看链接：${link.url}`;
    } else {
      replyText = result.assistantMessage.content.slice(0, 3800);
    }

    await this.sendTelegramMessage(chatId, replyText);
    return { processed: true, replyText };
  }

  public async sendTelegramMessage(chatId: string, text: string): Promise<void> {
    const res = await this.fetchImpl(`${this.apiBase}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    if (!res.ok) {
      throw new Error(`Telegram sendMessage failed with HTTP ${res.status}`);
    }
  }

  private scheduleNextPoll(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.pollOnce()
        .catch(() => undefined)
        .finally(() => this.scheduleNextPoll(this.pollIntervalMs));
    }, delayMs);
  }

  private async pollOnce(): Promise<void> {
    if (!this.running) return;
    const res = await this.fetchImpl(`${this.apiBase}/getUpdates?offset=${this.offset}&timeout=10`, {
      method: "GET",
    });
    if (!res.ok) return;
    const body = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
    if (!body.ok || !Array.isArray(body.result)) return;

    for (const update of body.result) {
      this.offset = Math.max(this.offset, update.update_id + 1);
      await this.handleUpdate(update).catch(() => undefined);
    }
  }
}
