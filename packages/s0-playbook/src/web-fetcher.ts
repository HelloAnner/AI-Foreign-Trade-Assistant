import { parse as parseDomain } from "tldts";
import type { S0FileStore } from "./store.js";

export interface NormalizedTargetUrl {
  inputUrl: string;
  normalizedUrl: string;
  origin: string;
  rootDomain: string;
  hostname: string;
}

export interface FetchedPageResult {
  url: string;
  pathType: "home" | "products" | "about" | "legal_or_contact";
  status: "ok" | "cached" | "failed";
  provider: string;
  title: string;
  markdown: string;
  links: string[];
  chars: number;
  latencyMs: number;
  error?: string;
}

export function normalizeTargetUrl(rawUrl: string): NormalizedTargetUrl {
  const trimmed = rawUrl.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsedUrl = new URL(withProto);
  const tld = parseDomain(parsedUrl.hostname);
  const rootDomain = (tld.domain || parsedUrl.hostname.replace(/^www\./i, "")).toLowerCase();
  return {
    inputUrl: rawUrl,
    normalizedUrl: parsedUrl.toString(),
    origin: parsedUrl.origin,
    rootDomain,
    hostname: parsedUrl.hostname.toLowerCase(),
  };
}

/**
 * Converts raw HTML into clean, high-signal Markdown without Playwright or heavy DOM runtimes.
 */
export function htmlToCleanMarkdown(
  html: string,
  baseOrigin: string,
): { title: string; markdown: string; links: string[] } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeHtmlEntities((titleMatch?.[1] || "").replace(/\s+/g, " ").trim());

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const metaDesc = metaDescMatch?.[1] ? decodeHtmlEntities(metaDescMatch[1].trim()) : "";

  // Extract internal links before stripping markup
  const linkSet = new Set<string>();
  const hrefRegex = /href=["']([^"'#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRegex.exec(html)) !== null) {
    const href = m[1]?.trim();
    if (!href || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) {
      continue;
    }
    try {
      const abs = new URL(href, baseOrigin);
      if (abs.origin === baseOrigin && !/\.(jpg|jpeg|png|gif|svg|webp|css|js|ico|woff2?|zip)$/i.test(abs.pathname)) {
        linkSet.add(abs.toString());
      }
    } catch {
      // Ignore malformed href
    }
  }

  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<(?:p|div|section|article|br|tr|header|footer|main)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  body = decodeHtmlEntities(body)
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");

  const headerParts: string[] = [];
  if (title) headerParts.push(`# ${title}`);
  if (metaDesc) headerParts.push(`> ${metaDesc}`);

  const combined = [...headerParts, body].filter(Boolean).join("\n\n").slice(0, 14000);
  return {
    title,
    markdown: combined,
    links: Array.from(linkSet),
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&uuml;/gi, "ü")
    .replace(/&ouml;/gi, "ö")
    .replace(/&auml;/gi, "ä")
    .replace(/&szlig;/gi, "ß")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export class WebFetcher {
  constructor(private readonly store: S0FileStore) {}

  async fetchPage(
    url: string,
    pathType: FetchedPageResult["pathType"],
    options?: {
      timeoutMs?: number;
      useCache?: boolean;
      tinyfishApiKey?: string;
      jinaApiKey?: string;
    },
  ): Promise<FetchedPageResult> {
    const start = Date.now();
    const timeoutMs = options?.timeoutMs ?? 4500;
    const useCache = options?.useCache !== false;

    if (useCache) {
      const cached = await this.store.getCachedPage(url);
      if (cached && cached.markdown.length > 0) {
        return {
          url,
          pathType,
          status: "cached",
          provider: `cache:${cached.provider}`,
          title: cached.title,
          markdown: cached.markdown,
          links: [],
          chars: cached.markdown.length,
          latencyMs: Date.now() - start,
        };
      }
    }

    const parsed = normalizeTargetUrl(url);
    const tinyfishKey = options?.tinyfishApiKey || process.env.TINYFISH_API_KEY;

    // Provider 1: TinyFish TinyFetch (if configured)
    if (tinyfishKey) {
      try {
        const tfRes = await this.fetchViaTinyFetch(url, tinyfishKey, timeoutMs);
        if (tfRes.markdown.length >= 120) {
          await this.store.setCachedPage(url, tfRes.markdown, tfRes.title, "tinyfish");
          return {
            url,
            pathType,
            status: "ok",
            provider: "tinyfish",
            title: tfRes.title,
            markdown: tfRes.markdown,
            links: tfRes.links,
            chars: tfRes.markdown.length,
            latencyMs: Date.now() - start,
          };
        }
      } catch {
        // Fall through to direct fetch
      }
    }

    // Provider 2: Direct lightweight HTTP + HTML-to-Markdown (fast, zero-browser)
    let directError = "";
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: "GET",
          redirect: "follow",
          headers: {
            "user-agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "en-US,en;q=0.9,de;q=0.8",
          },
          signal: controller.signal,
        });
        if (res.ok) {
          const contentType = res.headers.get("content-type") || "";
          const rawText = await res.text();
          if (contentType.includes("text/html") || rawText.trim().startsWith("<")) {
            const cleaned = htmlToCleanMarkdown(rawText, parsed.origin);
            if (cleaned.markdown.length >= 150) {
              await this.store.setCachedPage(url, cleaned.markdown, cleaned.title, "http-clean");
              return {
                url,
                pathType,
                status: "ok",
                provider: "http-clean",
                title: cleaned.title,
                markdown: cleaned.markdown,
                links: cleaned.links,
                chars: cleaned.markdown.length,
                latencyMs: Date.now() - start,
              };
            }
          } else if (rawText.trim().length >= 80) {
            const md = rawText.trim().slice(0, 14000);
            await this.store.setCachedPage(url, md, parsed.rootDomain, "http-text");
            return {
              url,
              pathType,
              status: "ok",
              provider: "http-text",
              title: parsed.rootDomain,
              markdown: md,
              links: [],
              chars: md.length,
              latencyMs: Date.now() - start,
            };
          }
          directError = `Low text content (${rawText.length} raw bytes)`;
        } else {
          directError = `HTTP ${res.status}`;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      directError = (err as Error).message || "Direct HTTP fetch failed";
    }

    // Provider 3: Jina Reader fallback for JS-heavy or WAF-protected pages (if time permits)
    try {
      const jinaTimeout = Math.min(timeoutMs, 4000);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), jinaTimeout);
      try {
        const headers: Record<string, string> = {
          accept: "text/markdown",
        };
        const jinaKey = options?.jinaApiKey || process.env.JINA_API_KEY;
        if (jinaKey) headers.authorization = `Bearer ${jinaKey}`;

        const res = await fetch(`https://r.jina.ai/${url}`, {
          headers,
          signal: controller.signal,
        });
        if (res.ok) {
          const md = (await res.text()).trim().slice(0, 14000);
          if (md.length >= 100) {
            const firstHeading = md.match(/^#\s+(.+)$/m)?.[1]?.trim() || parsed.rootDomain;
            await this.store.setCachedPage(url, md, firstHeading, "jina-reader");
            return {
              url,
              pathType,
              status: "ok",
              provider: "jina-reader",
              title: firstHeading,
              markdown: md,
              links: [],
              chars: md.length,
              latencyMs: Date.now() - start,
            };
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Ignore Jina fallback errors
    }

    return {
      url,
      pathType,
      status: "failed",
      provider: "none",
      title: "",
      markdown: "",
      links: [],
      chars: 0,
      latencyMs: Date.now() - start,
      error: directError || "All fetch providers failed",
    };
  }

  private async fetchViaTinyFetch(
    url: string,
    apiKey: string,
    timeoutMs: number,
  ): Promise<{ title: string; markdown: string; links: string[] }> {
    const endpoint = process.env.TINYFISH_FETCH_URL || "https://api.tinyfish.io/v1/fetch";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ url, format: "markdown" }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`TinyFetch HTTP ${res.status}`);
      const data = (await res.json()) as {
        title?: string;
        markdown?: string;
        content?: string;
        links?: string[];
      };
      return {
        title: data.title || "",
        markdown: (data.markdown || data.content || "").slice(0, 14000),
        links: Array.isArray(data.links) ? data.links : [],
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetches homepage + up to 2 high-signal subpages (/products, /about or /impressum|/contact)
   * concurrently for a single benchmark website, adhering to Architecture v4 Step 2 (3-page fast fetch).
   */
  async fetchBenchmarkSite(
    rawUrl: string,
    options?: { perPageTimeoutMs?: number; useCache?: boolean },
  ): Promise<{ target: NormalizedTargetUrl; pages: FetchedPageResult[] }> {
    const target = normalizeTargetUrl(rawUrl);
    const perPageTimeoutMs = options?.perPageTimeoutMs ?? 4500;

    const home = await this.fetchPage(target.normalizedUrl, "home", {
      timeoutMs: perPageTimeoutMs,
      useCache: options?.useCache,
    });

    // Discover best subpage URLs from homepage links, or fall back to standard paths
    const productLink =
      home.links.find((l) => /\/(products?|produkte|catalog|solutions|valves|parts|lighting)/i.test(l)) ||
      `${target.origin}/products`;

    const isDach = /\.(de|at|ch)$/i.test(target.rootDomain);
    const legalOrAboutLink =
      home.links.find((l) =>
        isDach
          ? /\/(impressum|ueber-uns|about|unternehmen|kontakt)/i.test(l)
          : /\/(about|company|who-we-are|contact|legal|impressum)/i.test(l),
      ) || `${target.origin}${isDach ? "/impressum" : "/about"}`;

    const subTargets: Array<{ url: string; pathType: FetchedPageResult["pathType"] }> = [];
    if (productLink !== target.normalizedUrl) {
      subTargets.push({ url: productLink, pathType: "products" });
    }
    if (legalOrAboutLink !== target.normalizedUrl && legalOrAboutLink !== productLink) {
      subTargets.push({
        url: legalOrAboutLink,
        pathType: /impressum|legal|contact|kontakt/i.test(legalOrAboutLink)
          ? "legal_or_contact"
          : "about",
      });
    }

    const subResults = await Promise.all(
      subTargets.map((st) =>
        this.fetchPage(st.url, st.pathType, {
          timeoutMs: Math.min(perPageTimeoutMs, 3500),
          useCache: options?.useCache,
        }),
      ),
    );

    return {
      target,
      pages: [home, ...subResults],
    };
  }
}
