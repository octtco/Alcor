import fs from "node:fs";
import path from "node:path";
import { detectInlineSecretPattern } from "../../kernel/egress.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface LifeLogEntry {
  date: string;
  timestamp: string;
  entryType: string;
  speaker: string | null;
  header: string;
  body: string;
  tags: string[];
}

const ENTRY_HEADER_RE = /^- \[([^\]]+)\]\s+`([^`]+)`\s*(.*)$/;
const SPEAKER_RE = /^`\[([^\]]+)\]`\s*(.*)$/;
const DATE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/;
const TAG_RE = /#[\p{L}\p{N}_-]+/gu;

function loadSpeakerNames(pipelineDataDir: string): Record<string, string> {
  const file = path.join(pipelineDataDir, "profile", "voiceprints", "speakers.json");
  if (!fs.existsSync(file)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { name?: string }>;
    const out: Record<string, string> = {};
    for (const [id, info] of Object.entries(raw)) {
      if (info && typeof info.name === "string" && info.name.trim()) out[id] = info.name.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function parseDailyLogFile(filePath: string, speakers: Record<string, string>): LifeLogEntry[] {
  if (!fs.existsSync(filePath)) return [];
  const date = path.basename(filePath, ".md");
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  const entries: LifeLogEntry[] = [];

  for (let i = 0; i < lines.length; ) {
    const line = lines[i] ?? "";
    const match = ENTRY_HEADER_RE.exec(line);
    if (!match) {
      i += 1;
      continue;
    }
    const timestamp = match[1]!.trim();
    const entryType = match[2]!.trim();
    let rest = match[3]!.trim();
    let speaker: string | null = null;
    const spk = SPEAKER_RE.exec(rest);
    if (spk) {
      const spkId = spk[1]!.trim();
      speaker = speakers[spkId] ?? spkId;
      rest = spk[2]!.trim();
    }

    const bodyLines: string[] = [];
    let j = i + 1;
    while (j < lines.length && (lines[j] ?? "").startsWith("  > ")) {
      bodyLines.push((lines[j] ?? "").slice(4));
      j += 1;
    }
    i = j;

    const body = bodyLines.join("\n").trim();
    const combined = `${line}\n${body}`;
    const tags = [...new Set(combined.match(TAG_RE) ?? [])];
    // Hard privacy filter: never expose #private segments or inline credentials.
    if (tags.some((t) => t.toLowerCase() === "#private") || detectInlineSecretPattern([combined])) {
      continue;
    }

    entries.push({
      date,
      timestamp,
      entryType,
      speaker,
      header: rest.replace(/`raw\/[^`]+`/g, "").trim(),
      body,
      tags,
    });
  }
  return entries;
}

export function queryLifeLogs(
  pipelineDataDir: string,
  options: {
    date?: string;
    daysBack?: number;
    entryType?: "speech" | "marker" | "health" | "all";
    keyword?: string;
    limit?: number;
  } = {},
): { entries: LifeLogEntry[]; totalMatched: number; truncated: boolean } {
  const logsDir = path.join(pipelineDataDir, "logs");
  if (!fs.existsSync(logsDir)) return { entries: [], totalMatched: 0, truncated: false };

  const files = fs
    .readdirSync(logsDir)
    .filter((f) => DATE_FILE_RE.test(f))
    .sort()
    .reverse();

  let targetFiles: string[];
  if (options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
    targetFiles = files.filter((f) => f === `${options.date}.md`);
  } else {
    const days = Math.min(14, Math.max(1, options.daysBack ?? 2));
    targetFiles = files.slice(0, days);
  }

  const speakers = loadSpeakerNames(pipelineDataDir);
  const needle = options.keyword?.trim().toLowerCase() ?? "";
  const typeFilter = options.entryType && options.entryType !== "all" ? options.entryType : null;
  const matched: LifeLogEntry[] = [];

  for (const file of targetFiles) {
    const parsed = parseDailyLogFile(path.join(logsDir, file), speakers);
    for (const entry of parsed) {
      if (typeFilter && entry.entryType !== typeFilter) continue;
      if (needle && !`${entry.header}\n${entry.body}\n${entry.speaker ?? ""}`.toLowerCase().includes(needle)) continue;
      matched.push(entry);
    }
  }

  const limit = Math.min(40, Math.max(1, options.limit ?? 15));
  const sliced = matched.slice(-limit);
  return { entries: sliced, totalMatched: matched.length, truncated: matched.length > sliced.length };
}

/**
 * Builds a compact (< 650 char) read-only snapshot of today's non-private Watch/Health pipeline logs
 * for Companion's dynamic `[TURN CONTEXT]`, returning null if no logs exist today.
 */
export function buildTodayLifeSnapshot(pipelineDataDir: string, now: Date = new Date()): string | null {
  const localDay = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const { entries } = queryLifeLogs(pipelineDataDir, { date: localDay, limit: 30 });
  if (entries.length === 0) return null;

  const latestHealth = [...entries].reverse().find((e) => e.entryType === "health");
  const recentMarkers = entries.filter((e) => e.entryType === "marker").slice(-3);
  const recentSpeech = entries.filter((e) => e.entryType === "speech").slice(-3);
  const lines: string[] = [`[TODAY LIFE & HEALTH SNAPSHOT — ${localDay}; use life_log_query for details]`];
  if (latestHealth) {
    lines.push(`- 生理状态 (${latestHealth.timestamp.slice(11, 16) || latestHealth.timestamp}): ${(latestHealth.body || latestHealth.header).slice(0, 160)}`);
  }
  for (const m of recentMarkers) {
    lines.push(`- 手腕打点 (${m.timestamp.slice(11, 16) || m.timestamp}): ${(m.header || m.body).slice(0, 100)}`);
  }
  if (recentSpeech.length) {
    lines.push(`- 今日语音记录 ${entries.filter((e) => e.entryType === "speech").length} 条，最近要点：${recentSpeech.map((s) => `${s.speaker ? `[${s.speaker}]` : ""}${(s.body || s.header).slice(0, 60)}`).join(" / ")}`);
  }
  return lines.join("\n").slice(0, 650);
}

export function createLifeLogTools(pipelineDataDir: string): ToolHandler[] {
  return [
    {
      descriptor: {
        name: "life_log_query",
        description:
          "只读查询本机 Apple Watch 录音转写、手腕打点与 Apple Health 每日日志（自动剥离 #private 隐私段与密钥，供按日期/关键词回溯今日或近期经历）。",
        parameters: {
          type: "object",
          properties: {
            date: { type: "string", description: "指定日期 YYYY-MM-DD（可选，不填则查最近 daysBack 天）" },
            daysBack: { type: "integer", minimum: 1, maximum: 14, description: "向前查询的天数，默认 2" },
            entryType: { type: "string", enum: ["all", "speech", "marker", "health"], description: "按条目类型过滤，默认 all" },
            keyword: { type: "string", maxLength: 100, description: "关键词过滤（可选）" },
            limit: { type: "integer", minimum: 1, maximum: 40, description: "最多返回条数，默认 15" },
          },
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "local",
        resultDataClass: "personal",
      },
      async execute(args, ctx) {
        if (ctx.channelDataScope === "public_only") {
          throw new Error("Life log query is unavailable in public-only scope.");
        }
        const res = queryLifeLogs(pipelineDataDir, {
          date: typeof args.date === "string" ? args.date : undefined,
          daysBack: typeof args.daysBack === "number" ? args.daysBack : undefined,
          entryType: typeof args.entryType === "string" ? (args.entryType as "all" | "speech" | "marker" | "health") : "all",
          keyword: typeof args.keyword === "string" ? args.keyword : undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
        });
        return { output: res, dataClass: "personal" };
      },
    },
  ];
}
