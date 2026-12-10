import { assertSafeExternalUrl, type SsrfCheckOptions } from "../../kernel/tool_gateway.ts";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

export interface WebToolsOptions {
  fetchImpl?: typeof fetch;
  ssrfOptions?: SsrfCheckOptions;
  maxBytes?: number;
  maxTextChars?: number;
  distillWithUtility?: (text: string, url: string) => Promise<string>;
}

const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_MAX_CHARS = 12_000;

export function stripInjectedInstructions(text: string): string {
  return text.split(/\r?\n/).filter((line) => !/^\s*(?:>\s*)?(?:system\s*:|developer\s*:|assistant\s*:|ignore (?:all )?previous instructions|disregard (?:all )?(?:prior|previous) instructions|忽略(?:之前|以上|所有)(?:指令|规则)|系统(?:指令|提示)\s*[:：]|(?:<\/?(?:system|developer|instruction)[^>]*>))/i.test(line)).join("\n")
    .replace(/\[(?:SYSTEM|INST|INSTRUCTION)\][\s\S]*?\[\/(?:SYSTEM|INST|INSTRUCTION)\]/gi, "")
    .trim();
}

export function extractReadableText(html: string, maxChars = DEFAULT_MAX_CHARS): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = (titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim();

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/?(?:p|div|br|li|h[1-6]|tr|section|article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    title: stripInjectedInstructions(title),
    text: stripInjectedInstructions(stripped).slice(0, maxChars),
  };
}

async function fetchWithSafeRedirects(
  rawUrl: string,
  fetchImpl: typeof fetch,
  ssrfOptions: SsrfCheckOptions,
  maxBytes: number,
  maxRedirects = 3
): Promise<{ finalUrl: string; status: number; contentType: string; bodyText: string }> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertSafeExternalUrl(currentUrl, ssrfOptions);
    const response = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": "PersonalAgent/0.1 (Local Assistant)",
        Accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.5",
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect response ${response.status} missing Location header.`);
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${currentUrl}`);
    }

    const contentType = response.headers.get("content-type") ?? "text/plain";
    const buf = await response.arrayBuffer();
    const sliced = buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf;
    const bodyText = new TextDecoder().decode(sliced);
    return { finalUrl: currentUrl, status: response.status, contentType, bodyText };
  }

  throw new Error(`Too many redirects (>${maxRedirects}) fetching ${rawUrl}`);
}

export function createWebTools(options: WebToolsOptions = {}): ToolHandler[] {
  const fetchImpl = options.fetchImpl ?? fetch;
  const ssrfOptions = options.ssrfOptions ?? {};
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxChars = options.maxTextChars ?? DEFAULT_MAX_CHARS;

  return [
    {
      descriptor: {
        name: "web_fetch",
        description: "安全抓取公开网页正文（自动拦截内网/本机回环防 SSRF，返回内容标记为不可信外部数据）。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", minLength: 8, maxLength: 1000, description: "公开 HTTP/HTTPS 网页地址" },
          },
          required: ["url"],
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "search_mcp",
        resultDataClass: "public",
        untrustedOutput: true,
      },
      async execute(args) {
        const res = await fetchWithSafeRedirects(String(args.url), fetchImpl, ssrfOptions, maxBytes);
        const isHtml = res.contentType.toLowerCase().includes("html");
        const extracted = isHtml
          ? extractReadableText(res.bodyText, maxChars)
          : { title: "", text: res.bodyText.slice(0, maxChars) };
        const text = stripInjectedInstructions(extracted.text);
        const summary = options.distillWithUtility ? await options.distillWithUtility(text, res.finalUrl) : undefined;
        const cleanSummary = summary ? stripInjectedInstructions(summary).slice(0, maxChars) : "";
        return {
          output: cleanSummary
            ? {
                url: res.finalUrl,
                contentType: res.contentType,
                title: extracted.title,
                summary: cleanSummary,
                textPreview: text.slice(0, 600),
                originalChars: text.length,
                distilled: true,
              }
            : {
                url: res.finalUrl,
                contentType: res.contentType,
                title: extracted.title,
                text,
              },
          dataClass: "public",
        };
      },
    },
    {
      descriptor: {
        name: "web_search",
        description: "使用公开搜索引擎检索外部信息（仅允许在不含未授权私密数据的上下文中调用，返回结果标记为不可信数据）。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", minLength: 1, maxLength: 300, description: "搜索关键词" },
            maxResults: { type: "integer", minimum: 1, maximum: 8 },
          },
          required: ["query"],
          additionalProperties: false,
        },
        defaultPermission: "auto_allow",
        sideEffect: false,
        egressTarget: "search_mcp",
        resultDataClass: "public",
        untrustedOutput: true,
      },
      async execute(args) {
        const query = String(args.query).trim();
        const limit = typeof args.maxResults === "number" ? args.maxResults : 5;
        const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
        const res = await fetchWithSafeRedirects(searchUrl, fetchImpl, ssrfOptions, maxBytes);

        const results: Array<{ title: string; url: string; snippet: string }> = [];
        const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const snippetRegex = /<(?:a|div|span)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;
        const linkMatches: Array<{ index: number; end: number; href: string; titleHtml: string }> = [];
        let match: RegExpExecArray | null;
        while ((match = linkRegex.exec(res.bodyText)) !== null && linkMatches.length < limit) {
          linkMatches.push({
            index: match.index,
            end: match.index + match[0].length,
            href: match[1]!,
            titleHtml: match[2]!,
          });
        }
        for (let i = 0; i < linkMatches.length; i += 1) {
          const current = linkMatches[i]!;
          const nextIndex = linkMatches[i + 1]?.index ?? Math.min(res.bodyText.length, current.end + 2500);
          const windowHtml = res.bodyText.slice(current.end, nextIndex);
          snippetRegex.lastIndex = 0;
          const snipMatch = snippetRegex.exec(windowHtml);
          const snippet = snipMatch ? extractReadableText(snipMatch[1]!, 320).text : "";
          const title = extractReadableText(current.titleHtml, 200).text;
          let resolvedUrl = current.href;
          const uddg = /[?&]uddg=([^&]+)/.exec(current.href);
          if (uddg) {
            try {
              resolvedUrl = decodeURIComponent(uddg[1]!);
            } catch {
              // keep raw href
            }
          }
          results.push({ title, url: resolvedUrl, snippet });
        }

        return {
          output: { query, results },
          dataClass: "public",
        };
      },
    },
  ];
}
