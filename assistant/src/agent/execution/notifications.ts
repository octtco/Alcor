import { isIPv4 } from "node:net";
import type { CredentialBroker, CredentialLookupResult } from "../../kernel/cred_broker.ts";
import type { KernelDatabase } from "../../kernel/db.ts";
import { detectInlineSecretPattern } from "../../kernel/gateway.ts";
import type { RuntimeEvent, StoredDataClass } from "../../types.ts";
import type { AssistantRuntime } from "../core/turn_loop.ts";

export interface BarkNotificationSettings {
  enabled: boolean; serverUrl: string; group: string;
  notifyOnWorkCompleted: boolean; notifyOnWorkPaused: boolean;
  notifyOnApprovalRequired: boolean; notifyOnClarification: boolean;
  quietHoursStart: string | null; quietHoursEnd: string | null;
}
export type BarkSettingsSnapshot = BarkNotificationSettings & {
  deviceKeyPresent: boolean; deviceKeySource: CredentialLookupResult["source"]; deviceKeyMasked: string | null;
};
const DEFAULTS: BarkNotificationSettings = {
  enabled: false, serverUrl: "https://api.day.app", group: "PersonalAgent",
  notifyOnWorkCompleted: true, notifyOnWorkPaused: true, notifyOnApprovalRequired: true, notifyOnClarification: true,
  quietHoursStart: null, quietHoursEnd: null,
};
const TOGGLES = {
  work_completed: "notifyOnWorkCompleted", work_paused: "notifyOnWorkPaused",
  approval_required: "notifyOnApprovalRequired", clarification: "notifyOnClarification",
} as const;
type Kind = keyof typeof TOGGLES;
const STATE_KEY = "bark_settings_v1";

function isLocalHost(host: string): boolean {
  if (host === "localhost" || host === "[::1]") return true;
  if (!isIPv4(host)) return false;
  const [a, b = 0] = host.split(".").map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

function serverUrl(value: string): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url?.hostname || url.username || url.password) throw new Error("Bark 服务地址无效或含登录凭据。");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalHost(url.hostname))) {
    throw new Error("Bark 仅允许 HTTPS 或本机及内网 HTTP 地址。");
  }
  return url.href.replace(/\/+$/, "");
}

const APP_URL_SCHEME = "personalagent";

function buildAppDeepLink(kind: Kind | "test", target: { approvalId?: string; messageId?: string; workSessionId?: string } | undefined, redacted: boolean): string {
  if (kind === "test") return `${APP_URL_SCHEME}://settings`;
  if (kind === "approval_required") {
    return !redacted && target?.approvalId
      ? `${APP_URL_SCHEME}://inbox?approvalId=${encodeURIComponent(target.approvalId)}`
      : `${APP_URL_SCHEME}://inbox`;
  }
  if (kind === "work_paused") {
    return !redacted && target?.workSessionId
      ? `${APP_URL_SCHEME}://inbox?workId=${encodeURIComponent(target.workSessionId)}`
      : `${APP_URL_SCHEME}://inbox`;
  }
  return !redacted && target?.messageId
    ? `${APP_URL_SCHEME}://chat?messageId=${encodeURIComponent(target.messageId)}`
    : `${APP_URL_SCHEME}://chat`;
}

function clipPushText(text: string, maxChars: number): string {
  const clean = text.trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1).trimEnd()}…` : clean;
}

function quietTime(value: string | null): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error("免打扰时间须为 HH:MM。");
  return value;
}

function settingsFrom(patch: Partial<BarkNotificationSettings>, base = DEFAULTS): BarkNotificationSettings {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("无效的 Bark 设置。");
  const next = { ...base };
  for (const key of ["enabled", ...Object.values(TOGGLES)] as const) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== "boolean") throw new Error(`Invalid ${key}.`);
    next[key] = patch[key];
  }
  if (patch.serverUrl !== undefined) next.serverUrl = serverUrl(patch.serverUrl);
  if (patch.group !== undefined) {
    if (typeof patch.group !== "string") throw new Error("无效的 Bark 分组。");
    next.group = patch.group.trim() || DEFAULTS.group;
  }
  if (patch.quietHoursStart !== undefined) next.quietHoursStart = quietTime(patch.quietHoursStart);
  if (patch.quietHoursEnd !== undefined) next.quietHoursEnd = quietTime(patch.quietHoursEnd);
  return next;
}

export class NotificationManager {
  private readonly now: () => Date;
  private readonly recent = new Map<string, number>();
  private attempts: number[] = [];
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: {
    db: KernelDatabase; credBroker: CredentialBroker; runtime: Pick<AssistantRuntime, "subscribe">;
    fetchImpl?: typeof fetch; now?: () => Date;
  }) {
    this.now = deps.now ?? (() => new Date());
    this.unsubscribe = deps.runtime.subscribe((event) => {
      void this.onEvent(event).catch(() => undefined);
    });
  }

  public dispose(): void { this.unsubscribe(); }

  private settings(): BarkNotificationSettings {
    return settingsFrom(JSON.parse(this.deps.db.getState(STATE_KEY) ?? "{}"));
  }

  public getSnapshot(): BarkSettingsSnapshot {
    const key = this.deps.credBroker.getSecretStatus("BARK_DEVICE_KEY");
    return { ...this.settings(), deviceKeyPresent: key.present, deviceKeySource: key.source, deviceKeyMasked: key.maskedPreview };
  }

  public updateSettings(patch: Partial<BarkNotificationSettings> & { deviceKey?: string; clearDeviceKey?: boolean }): BarkSettingsSnapshot {
    const next = settingsFrom(patch, this.settings());
    if (patch.clearDeviceKey !== undefined && typeof patch.clearDeviceKey !== "boolean") throw new Error("无效的密钥清除选项。");
    if (patch.deviceKey !== undefined && typeof patch.deviceKey !== "string") throw new Error("Device Key 无效。");
    try {
      if (patch.clearDeviceKey === true) this.deps.credBroker.deleteManagedSecret("BARK_DEVICE_KEY");
      else if (patch.deviceKey?.trim()) this.deps.credBroker.setManagedSecret("BARK_DEVICE_KEY", patch.deviceKey);
    } catch { throw new Error("无法更新 Bark Device Key。"); }
    this.deps.db.setState(STATE_KEY, JSON.stringify(next));
    return this.getSnapshot();
  }

  public isInQuietHours(now = this.now(), settings = this.settings()): boolean {
    const { quietHoursStart: start, quietHoursEnd: end } = settings;
    if (!start || !end) return false;
    const time = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
    return start <= end ? time >= start && time < end : time >= start || time < end;
  }

  private async onEvent(event: RuntimeEvent) {
    if (event.type === "tool.completed" && event.approval?.status === "pending") {
      const a = event.approval;
      const restricted = [a.details?.contextDataClass, a.details?.dataClass].some((dc) => dc === "restricted" || dc === "secret") ||
        this.deps.db.getSession(a.sessionId)?.dataClass === "restricted" || this.deps.db.getMessage(event.messageId)?.dataClass === "restricted";
      return this.automatic("approval_required", `approval:${a.id}`, "需要你审批受控操作", a.title, restricted ? "restricted" : "personal", { approvalId: a.id });
    }
    if (event.type !== "message.created") return;
    const { id, content, metadata, dataClass } = event.message;
    if (metadata.workClarification) return this.automatic("clarification", `clarification:${id}`, "后台事务需要你澄清", content, dataClass, { messageId: id });
    const digest = metadata.workerDigest as { workSessionId?: string; finalStatus?: string } | undefined;
    const status = digest?.finalStatus;
    if (!status || !["completed", "paused", "unknown", "failed"].includes(status)) return;
    const completed = status === "completed";
    return this.automatic(completed ? "work_completed" : "work_paused", `work:${digest?.workSessionId ?? id}:${status}`,
      completed ? "后台事务已完成" : "后台事务暂停或异常", content, dataClass,
      completed ? { messageId: id } : { workSessionId: digest?.workSessionId });
  }

  private audit(outcome: "sent" | "failed" | "suppressed", kind: Kind | "test", reason?: string) {
    this.deps.db.appendAuditEvent({ eventType: `notification.bark_${outcome}`, actor: "system", payload: { kind, reason } });
  }

  private async automatic(kind: Kind, key: string, title: string, body: string, dataClass: StoredDataClass, target?: { approvalId?: string; messageId?: string; workSessionId?: string }) {
    const settings = this.settings(), now = this.now(), time = now.getTime();
    const suppress = (reason: string) => this.audit("suppressed", kind, reason);
    if (!settings.enabled) return suppress("disabled");
    if (!settings[TOGGLES[kind]]) return suppress("event_disabled");
    if (this.isInQuietHours(now, settings)) return suppress("quiet_hours");
    if (!this.deps.credBroker.getSecretStatus("BARK_DEVICE_KEY").present) return suppress("missing_key");
    for (const [id, at] of this.recent) if (time - at >= 60_000) this.recent.delete(id);
    if (this.recent.has(key)) return suppress("dedupe");
    this.attempts = this.attempts.filter((at) => time - at < 600_000);
    if (this.attempts.length >= 10) return suppress("rate_limit");
    // Reserve before awaiting fetch so bursts cannot bypass either limit.
    this.recent.set(key, time);
    this.attempts.push(time);
    await this.deliver(settings, kind, title, body, dataClass, target);
  }

  public sendTestPush() {
    return this.deliver(this.settings(), "test", "Personal Agent · 测试推送", "Bark 移动端推送通道已连通。", "public");
  }

  private async deliver(settings: BarkNotificationSettings, kind: Kind | "test", title: string, body: string, dataClass: StoredDataClass, target?: { approvalId?: string; messageId?: string; workSessionId?: string }) {
    const deviceKey = this.deps.credBroker.getManagedSecret("BARK_DEVICE_KEY");
    if (!deviceKey) throw new Error("请先设置 Bark Device Key。");
    const url = new URL(settings.serverUrl);
    url.pathname = url.pathname.replace(/\/+$/, "") + "/push";
    const redacted = dataClass === "restricted" || detectInlineSecretPattern([title, body]);
    if (redacted) {
      title = "Personal Agent · 隐私事务提醒";
      body = "有一条受限隐私事务或审批需要你在 App 内查看。";
    } else {
      title = clipPushText(title, 100);
      body = clipPushText(body, 280);
    }
    const appUrl = buildAppDeepLink(kind, target, redacted);
    const level = kind === "test" || kind === "work_completed" ? "active" : "timeSensitive";
    let response: Response;
    try {
      response = await (this.deps.fetchImpl ?? fetch)(url.href, {
        method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ device_key: deviceKey, title, body, group: settings.group, level, url: appUrl }),
        signal: AbortSignal.timeout(10_000), redirect: "error",
      });
    } catch {
      this.audit("failed", kind, "network");
      throw new Error("Bark 推送失败，请检查网络和服务地址。");
    }
    if (!response.ok) {
      this.audit("failed", kind, `HTTP ${response.status}`);
      throw new Error(`Bark 推送失败 (HTTP ${response.status})。`);
    }
    this.audit("sent", kind);
    return { sent: true };
  }
}
