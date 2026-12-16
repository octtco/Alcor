import type { CognitiveScope } from "../../types.ts";

export interface ExtractedEntityClue {
  entityKey: string;
  slug: string;
  title: string;
  nextStatus: "owned" | "using" | "lost" | "unknown" | "retired";
  nextCurrentSummary: string;
  historyNoteForPrevious?: string;
  category: "entities" | "decisions" | "general";
  domain: string;
}

export interface ExtractedPreferenceCandidateClue {
  title: string;
  body: string;
  domain: string;
  scope: CognitiveScope;
}

export interface NaturalLearningExtraction {
  entityTransitions: ExtractedEntityClue[];
  preferenceCandidates: ExtractedPreferenceCandidateClue[];
}

const OWNERSHIP_RE = /(?:我(?:刚|新|最近|之前)?(?:买了|入手了|购入了|换了|添了|配了|开始用|在用|正在用)|(?:刚买了|入手了|买了)|I\s+(?:just\s+)?(?:bought|got|picked\s+up|switched\s+to|use))\s*(?:一把|一台|一个|一部|一只|一套|辆|款|a|an|the)?\s*([^\n，。！？,.;!?]{2,48})/i;

const LOSS_OR_UNKNOWN_RE = /(?:我的|我那(?:把|台|个|部|只|套)?|my\s+)?([^\n，。！？,.;!?]{2,42}?)\s*(?:(好像|可能|似乎)?(?:丢了|弄丢了|找不到了|不见了|遗失了|lost|missing)|(坏了|卖了|退了|不用了|换掉了|出掉了|broke|sold|returned))/i;

const PREFERENCE_RE = /(?:我(?:最|很|比较|更|一直|平时)?(?:喜欢|偏好|偏爱|习惯用|习惯)|最喜欢|偏好|prefer|favorite(?:\s+part)?\s+is)\s*([^\n。！？!?]{2,120})/i;

const EXPLICIT_HABIT_RE = /(?:以后|之后|平时|默认|每次).{0,16}(?:请|尽量|都|用|按|保持|不要|别)([^\n。！？!?]{3,100})/;

const DOMAIN_HINTS: Array<{ re: RegExp; domain: string; label: string }> = [
  { re: /键盘|轴体|键帽|keyboard|keycap|switch/i, domain: "hardware/keyboard", label: "键盘" },
  { re: /鼠标|trackpad|mouse/i, domain: "hardware/mouse", label: "鼠标" },
  { re: /耳机|音响|headphone|earbud|airpods/i, domain: "hardware/audio", label: "音频设备" },
  { re: /电脑|笔记本|macbook|mac\b|iphone|ipad|手机|手表|watch|显示器|monitor/i, domain: "hardware/device", label: "数码设备" },
  { re: /咖啡|茶|拿铁|美式|饮品|喝|coffee|tea/i, domain: "lifestyle/drink", label: "饮品" },
  { re: /代码|编程|开发|架构|周报|发版|文档|写作|报告|总结|code|report|release/i, domain: "workflow/writing", label: "工作与写作" },
];

function inferDomain(text: string, fallback = "general"): string {
  for (const hint of DOMAIN_HINTS) {
    if (hint.re.test(text)) return hint.domain;
  }
  return fallback;
}

function normalizeEntityIdentity(rawName: string): { title: string; slug: string; entityKey: string } | null {
  const cleaned = rawName
    .replace(/^(?:一把|一台|一个|一部|一只|一套|辆|款|这个|那个|我的|the|a|an)\s*/i, "")
    .replace(/[，。！？,.;!?].*$/, "")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 48) return null;
  // Prefer stable alphanumeric model token (e.g. "Nut75" -> "nut75") so "Nut75 键盘" and "Nut75" map to the SAME entityKey!
  const modelToken = cleaned.match(/[a-zA-Z][a-zA-Z0-9_-]{1,24}/)?.[0]?.toLowerCase() ?? null;
  const hanSlug = cleaned.replace(/[^a-zA-Z0-9\p{Script=Han}_-]+/gu, "_").replace(/^_+|_+$/g, "").toLowerCase();
  const slugBase = modelToken ?? (hanSlug.slice(0, 32) || "entity");
  const slug = slugBase.replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || `ent_${Buffer.from(cleaned).toString("hex").slice(0, 10)}`;
  const entityKey = `entity:${slug}`;
  return { title: cleaned, slug, entityKey };
}

/**
 * Fast, deterministic pre-filter deciding whether a committed natural user message carries
 * personal entity/fact/preference signal worth enqueueing for asynchronous learning.
 * Trivial greetings/pings ("你好 1", "好的", "谢谢") return false to avoid outbox noise.
 */
export function hasNaturalLearningSignal(rawText: string): boolean {
  const text = rawText.trim();
  if (text.length < 6 || text.length > 4000) return false;
  if (OWNERSHIP_RE.test(text)) return true;
  if (LOSS_OR_UNKNOWN_RE.test(text)) return true;
  if (PREFERENCE_RE.test(text)) return true;
  if (EXPLICIT_HABIT_RE.test(text)) return true;
  return false;
}

/**
 * Extracts revocable, domain-bounded cognitive clues (Wiki entity episodes + inferred preference candidates)
 * directly from natural user utterances without fabricating facts or over-generalizing across unrelated domains (R02/R03).
 */
export function extractNaturalLearningClues(
  rawText: string,
  context: { projectId?: string | null; taskKind?: string | null } = {},
): NaturalLearningExtraction {
  const text = rawText.trim();
  const entityTransitions: ExtractedEntityClue[] = [];
  const preferenceCandidates: ExtractedPreferenceCandidateClue[] = [];
  if (!text || text.length < 6) return { entityTransitions, preferenceCandidates };

  const seenEntityKeys = new Set<string>();
  let primaryEntityTitle: string | null = null;
  let primaryDomain = inferDomain(text, context.projectId ? `project/${context.projectId}` : "general");

  // 1. Check loss / retired / unknown transition FIRST (takes precedence if user mentions losing/replacing an owned item)
  const lossMatch = LOSS_OR_UNKNOWN_RE.exec(text);
  if (lossMatch?.[1]) {
    const id = normalizeEntityIdentity(lossMatch[1]);
    if (id && !seenEntityKeys.has(id.entityKey)) {
      const uncertain = Boolean(lossMatch[2]) || /找不到了|missing/i.test(lossMatch[0]);
      const retired = Boolean(lossMatch[3]);
      const nextStatus: ExtractedEntityClue["nextStatus"] = retired ? "retired" : uncertain ? "unknown" : "lost";
      const domain = inferDomain(id.title, primaryDomain);
      primaryEntityTitle = id.title;
      primaryDomain = domain;
      seenEntityKeys.add(id.entityKey);
      entityTransitions.push({
        entityKey: id.entityKey,
        slug: id.slug,
        title: id.title,
        nextStatus,
        nextCurrentSummary: `${id.title} 当前状态更新为 ${nextStatus}（用户原话：${text.slice(0, 160)}）`,
        historyNoteForPrevious: `此前状态已更新（原话：${text.slice(0, 120)}）`,
        category: "entities",
        domain,
      });
    }
  }

  // 2. Ownership / acquisition / active usage
  const ownMatch = OWNERSHIP_RE.exec(text);
  if (ownMatch?.[1]) {
    const id = normalizeEntityIdentity(ownMatch[1]);
    if (id && !seenEntityKeys.has(id.entityKey)) {
      const domain = inferDomain(id.title, primaryDomain);
      primaryEntityTitle = primaryEntityTitle ?? id.title;
      primaryDomain = domain;
      seenEntityKeys.add(id.entityKey);
      entityTransitions.push({
        entityKey: id.entityKey,
        slug: id.slug,
        title: id.title,
        nextStatus: "owned",
        nextCurrentSummary: `用户拥有/使用 ${id.title}（原话：${text.slice(0, 160)}）`,
        category: "entities",
        domain,
      });
    }
  }

  // 3. Domain-scoped single-observation preference candidate (R02 anti-overgeneralization: ALWAYS bound to narrow domain!)
  const prefMatch = PREFERENCE_RE.exec(text);
  if (prefMatch?.[1]) {
    const detail = prefMatch[1].trim().replace(/[。！？!?]+$/, "");
    if (detail.length >= 2) {
      const scopedDomain = primaryDomain !== "general" ? primaryDomain : inferDomain(detail, "personal/preference");
      const subjectPrefix = primaryEntityTitle ? `关于 ${primaryEntityTitle}：` : "";
      preferenceCandidates.push({
        title: primaryEntityTitle ? `${primaryEntityTitle} 偏好观察` : `偏好观察 · ${detail.slice(0, 24)}`,
        body: `${subjectPrefix}用户提到偏好「${detail}」（单次对话观察，限定领域 ${scopedDomain}，不外推到无关场景）。`,
        domain: scopedDomain,
        scope: {
          domain: scopedDomain,
          ...(context.projectId ? { projectId: context.projectId } : {}),
          ...(context.taskKind ? { taskKind: context.taskKind } : {}),
        },
      });
    }
  } else {
    const habitMatch = EXPLICIT_HABIT_RE.exec(text);
    if (habitMatch?.[1]) {
      const detail = habitMatch[0].trim();
      const scopedDomain = inferDomain(detail, context.taskKind ? `task/${context.taskKind}` : "workflow/preference");
      preferenceCandidates.push({
        title: `习惯候选 · ${detail.slice(0, 24)}`,
        body: `用户在对话中表达偏好/习惯：${detail}`,
        domain: scopedDomain,
        scope: {
          domain: scopedDomain,
          ...(context.projectId ? { projectId: context.projectId } : {}),
          ...(context.taskKind ? { taskKind: context.taskKind } : {}),
        },
      });
    }
  }

  return { entityTransitions, preferenceCandidates };
}
