import type { DataClass } from "../types.ts";
import { detectInlineSecretPattern } from "./egress.ts";

export interface LocalSensitivityResult {
  level: DataClass;
  matchedSignals: string[];
  summary: string | null;
}

const EXTRA_SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "GitHub Token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Bearer Token", regex: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/ },
  { label: "明文口令赋值", regex: /(?:密码|口令|password|passcode)\s*[:：=]\s*[^\s，。；,;"']{6,}/i },
];

const RESTRICTED_SIGNAL_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "病历/医疗隐私", regex: /(?:病历|体检报告|诊断结果|化验单|处方药|门诊记录|住院记录|病理报告|确诊)/ },
  { label: "财务/账户隐私", regex: /(?:银行卡号|工资条|个税申报|税单|银行流水|账户余额|信用卡号|社保卡号|医保卡号)/ },
  { label: "显式私密声明", regex: /(?:绝对私密|高度机密|仅限本地|不要外传|切勿外发)/ },
];

const CN_PHONE_REGEX = /(?<!\d)1[3-9]\d{9}(?!\d)/;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const CN_ID_CANDIDATE_REGEX = /(?<!\d)(\d{17}[\dXx])(?!\d)/g;
const BANK_CARD_CANDIDATE_REGEX = /(?<!\d)(\d{16,19})(?!\d)/g;

/**
 * Validates Chinese 18-digit Resident ID checksum (GB 11643-1999) to prevent false positives on order IDs.
 */
export function isValidChineseIdNumber(candidate: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(candidate)) return false;
  const year = Number(candidate.slice(6, 10));
  const month = Number(candidate.slice(10, 12));
  const day = Number(candidate.slice(12, 14));
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;

  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkChars = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    sum += Number(candidate[i]) * weights[i]!;
  }
  return checkChars[sum % 11] === candidate[17]!.toUpperCase();
}

/**
 * Validates Luhn checksum for 16–19 digit payment card candidates.
 */
export function passesLuhnCheck(digits: string): boolean {
  if (!/^\d{16,19}$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (doubleNext) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/**
 * Pure, zero-overhead (<1ms, 0 MB model RAM, zero cloud egress) local sensitivity classifier.
 * Replaces manual user data-class dropdowns for everyday conversations.
 */
export function classifyLocalSensitivity(text: string): LocalSensitivityResult {
  const secretSignals: string[] = [];
  if (detectInlineSecretPattern([text])) {
    secretSignals.push("API 密钥或私钥");
  }
  for (const rule of EXTRA_SECRET_PATTERNS) {
    if (rule.regex.test(text)) {
      secretSignals.push(rule.label);
    }
  }
  if (secretSignals.length > 0) {
    return {
      level: "secret",
      matchedSignals: secretSignals,
      summary: `检测到疑似凭证/密钥（${secretSignals.join("、")}），已由本机内核直接拦截，禁止外发。`,
    };
  }

  const restrictedSignals: string[] = [];

  for (const match of text.matchAll(CN_ID_CANDIDATE_REGEX)) {
    if (isValidChineseIdNumber(match[1]!)) {
      restrictedSignals.push("身份证号");
      break;
    }
  }

  const hasFinanceHint = /(?:卡号|银行|支付|信用卡|储蓄卡|card)/i.test(text);
  if (hasFinanceHint) {
    for (const match of text.matchAll(BANK_CARD_CANDIDATE_REGEX)) {
      if (passesLuhnCheck(match[1]!)) {
        restrictedSignals.push("银行卡号");
        break;
      }
    }
  }

  for (const rule of RESTRICTED_SIGNAL_PATTERNS) {
    if (rule.regex.test(text)) {
      restrictedSignals.push(rule.label);
    }
  }

  // Phone number combined with home address cue indicates personal PII
  if (CN_PHONE_REGEX.test(text) && /(?:住址|地址|小区|门牌|身份证)/.test(text)) {
    restrictedSignals.push("手机号与住址组合");
  }

  if (restrictedSignals.length > 0) {
    const unique = Array.from(new Set(restrictedSignals));
    return {
      level: "restricted",
      matchedSignals: unique,
      summary: `检测到疑似私密内容（${unique.join("、")}），默认不外发至云端模型或搜索服务。`,
    };
  }

  return {
    level: "personal",
    matchedSignals: [],
    summary: null,
  };
}

/**
 * Inspects outbound arguments (e.g. `web_search` query or `web_fetch` URL) before external egress.
 * Allows clean everyday public queries from normal chats while blocking PII/secret leakage.
 */
export function inspectOutboundSearchArg(argText: string): {
  safeForExternalSearch: boolean;
  matchedSignals: string[];
  reason?: string;
} {
  const base = classifyLocalSensitivity(argText);
  if (base.level === "secret" || base.level === "restricted") {
    return {
      safeForExternalSearch: false,
      matchedSignals: base.matchedSignals,
      reason: base.summary ?? "Outbound search argument contains sensitive data.",
    };
  }

  const piiSignals: string[] = [];
  if (CN_PHONE_REGEX.test(argText)) piiSignals.push("手机号");
  if (EMAIL_REGEX.test(argText)) piiSignals.push("电子邮箱");

  if (piiSignals.length > 0) {
    return {
      safeForExternalSearch: false,
      matchedSignals: piiSignals,
      reason: `搜索或抓取参数包含个人联系方式（${piiSignals.join("、")}），已阻止自动外发。`,
    };
  }

  return { safeForExternalSearch: true, matchedSignals: [] };
}
