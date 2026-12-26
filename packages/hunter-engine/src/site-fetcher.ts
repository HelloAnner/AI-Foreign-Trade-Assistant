import dns from "node:dns/promises";
import { normalizeRootDomain, type HunterRoutingMode } from "@fta/shared";
import type { FileWorkspaceDb, ProviderService, ThreeTierCacheService } from "@fta/core";
import type {
  CloudAgentExtractionResult,
  CustomCloudAgentExecutor,
  FetchedPageSnapshot,
  PageSlotKind,
  SiteCrawlResult,
} from "./types.js";
import { createScopedAbort } from "./semaphore.js";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2MB hard cap (WDWNFAXK §3.2)
const MAX_REDIRECTS = 3; // <= 3 redirects (WDWNFAXK §3.2)
const MAX_MARKDOWN_CHARS = 12_000; // 12,000 chars per page (WDWNFAXK §3.1)
const DNS_TIMEOUT_MS = 2_000; // <= 2.0s DNS fast-kill
const HTTP_TIMEOUT_MS = 5_000; // <= 5.0s HTTP fast-kill

/**
 * Country/Bloc Statutory & High-Signal Subpage Routing Table (WDWNFAXK Table 5)
 */
const STATUTORY_PATHS_BY_COUNTRY: Record<string, string[]> = {
  DE: ["/impressum", "/kontakt", "/unternehmen"],
  AT: ["/impressum", "/kontakt", "/unternehmen"],
  CH: ["/impressum", "/kontakt", "/unternehmen"],
  FR: ["/mentions-legales", "/qui-sommes-nous", "/contact"],
  BE: ["/mentions-legales", "/contact", "/over-ons"],
  NL: ["/contact", "/over-ons", "/algemene-voorwaarden"],
  LU: ["/mentions-legales", "/contact"],
  UK: ["/legal", "/about-us", "/team", "/contact"],
  IE: ["/legal", "/about-us", "/contact"],
  US: ["/about", "/leadership", "/careers", "/contact"],
  CA: ["/about", "/leadership", "/careers", "/contact"],
  JP: ["/company", "/corporate", "/outline", "/contact"],
  IT: ["/note-legali", "/chi-siamo", "/contatti"],
  ES: ["/aviso-legal", "/nosotros", "/contacto"],
};

const PARKED_DOMAIN_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bdomain\s+(is\s+)?for\s+sale\b/i, label: "Domain for sale" },
  { re: /\bbuy\s+this\s+domain\b/i, label: "Buy this domain" },
  { re: /\bthis\s+domain\s+(may\s+be|is)\s+(for\s+sale|parked|expired)\b/i, label: "Parked/expired domain" },
  { re: /\b(sedo\.com|dan\.com|afternic\.com|hugedomains|godaddy\.com\/domainsearch)\b/i, label: "Domain parking marketplace" },
  { re: /\bdiese\s+domain\s+(steht\s+zum\s+verkauf|ist\s+geparkt|wurde\s+registriert)\b/i, label: "DE parked domain" },
  { re: /\b(under\s+construction|coming\s+soon|hier\s+entsteht\s+eine\s+neue\s+internetpräsenz)\b/i, label: "Under construction placeholder" },
  { re: /\b(apache2?\s+ubuntu\s+default\s+page|welcome\s+to\s+nginx!|plesk\s+obsidian\s+default)\b/i, label: "Default web server placeholder" },
];

const SPA_SHELL_MARKERS = [
  /<div[^>]+id=["'](?:root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i,
  /<script[^>]+id=["']__NEXT_DATA__["']/i,
  /window\.__NUXT__|__INITIAL_STATE__/i,
  /ng-version=["']|data-reactroot|vite\/client/i,
  /please\s+enable\s+javascript\s+to\s+run\s+this\s+app/i,
];

export interface ParsedHtmlResult {
  title: string;
  markdown: string;
  internalLinks: string[];
  pdfLinks: string[];
  spaDetected: boolean;
  parkedReason?: string;
}

/**
 * Pure-TS HTML -> Clean GFM Markdown extractor (inspired by @deepseek-ai/dsh-web-fetch-http)
 * Zero Playwright, zero native DOM overhead, deterministic truncation <= 12,000 chars.
 */
export function convertHtmlToCleanMarkdown(html: string, baseUrl: string): ParsedHtmlResult {
  let origin = "";
  let baseRootDomain = "";
  try {
    const parsed = new URL(baseUrl);
    origin = parsed.origin;
    baseRootDomain = normalizeRootDomain(parsed.hostname) ?? parsed.hostname;
  } catch {
    origin = baseUrl;
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeHtmlEntities((titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim());

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const metaDesc = metaDescMatch?.[1] ? decodeHtmlEntities(metaDescMatch[1].trim()) : "";

  const internalLinks = new Set<string>();
  const pdfLinks = new Set<string>();

  const hrefRegex = /href=["']([^"'#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRegex.exec(html)) !== null) {
    const rawHref = (m[1] ?? "").trim();
    if (
      !rawHref ||
      rawHref.startsWith("mailto:") ||
      rawHref.startsWith("tel:") ||
      rawHref.startsWith("javascript:") ||
      rawHref.startsWith("data:")
    ) {
      continue;
    }
    try {
      const abs = new URL(rawHref, baseUrl);
      const linkRoot = normalizeRootDomain(abs.hostname) ?? abs.hostname;
      if (linkRoot !== baseRootDomain && abs.origin !== origin) continue;

      if (/\.pdf(\?.*)?$/i.test(abs.pathname)) {
        pdfLinks.add(abs.toString());
        continue;
      }
      if (/\.(jpg|jpeg|png|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|mp4|webm|zip|rar)$/i.test(abs.pathname)) {
        continue;
      }
      // Clean tracking params
      abs.search = "";
      internalLinks.add(abs.toString());
    } catch {
      // Ignore malformed href
    }
  }

  // Preserve mailto: and tel: targets before stripping HTML tags (critical for German /impressum DMU extraction!)
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|template|dialog)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(
      /<a[^>]+href=["']mailto:([^"'?]+)(?:\?[^"']*)?["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, email, label) => ` ${label} (${decodeURIComponent(String(email)).trim()}) `,
    )
    .replace(
      /<a[^>]+href=["']tel:([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, tel, label) => ` ${label} (Tel: ${String(tel).trim()}) `,
    )
    // Preserve heading hierarchy
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n")
    // Table cells -> pipe-separated Markdown-like rows
    .replace(/<\/t[hd]>\s*<t[hd][^>]*>/gi, " | ")
    .replace(/<tr[^>]*>/gi, "\n| ")
    .replace(/<\/tr>/gi, " |\n")
    // Lists & paragraphs
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<(?:p|div|section|article|header|footer|main|aside|blockquote|dt|dd)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  body = decodeHtmlEntities(body)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

  const headerParts: string[] = [];
  if (title) headerParts.push(`# ${title}`);
  if (metaDesc) headerParts.push(`> ${metaDesc}`);

  const markdown = [...headerParts, body].filter(Boolean).join("\n\n").slice(0, MAX_MARKDOWN_CHARS);
  const visibleLen = markdown.replace(/[#>\-\s|]/g, "").length;

  const hasSpaMarker = SPA_SHELL_MARKERS.some((re) => re.test(html));
  const spaDetected = hasSpaMarker && visibleLen < 350;

  // Zero-token parked/placeholder detector (only when not a legitimate SPA)
  let parkedReason: string | undefined;
  const checkText = `${title}\n${markdown.slice(0, 1800)}`;
  for (const pat of PARKED_DOMAIN_PATTERNS) {
    if (pat.re.test(checkText) && visibleLen < 1200) {
      parkedReason = pat.label;
      break;
    }
  }
  if (!parkedReason && !spaDetected && visibleLen < 80) {
    parkedReason = `页面有效正文不足 80 字符 (${visibleLen} chars) 且无 JS 应用特征`;
  }

  return {
    title,
    markdown,
    internalLinks: Array.from(internalLinks),
    pdfLinks: Array.from(pdfLinks).slice(0, 8),
    spaDetected,
    parkedReason,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&uuml;/g, "ü")
    .replace(/&Uuml;/g, "Ü")
    .replace(/&ouml;/g, "ö")
    .replace(/&Ouml;/g, "Ö")
    .replace(/&auml;/g, "ä")
    .replace(/&Auml;/g, "Ä")
    .replace(/&szlig;/g, "ß")
    .replace(/&eacute;/g, "é")
    .replace(/&egrave;/g, "è")
    .replace(/&agrave;/g, "à")
    .replace(/&ccedil;/g, "ç")
    .replace(/&ntilde;/g, "ñ")
    .replace(/&euro;/g, "€")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

export interface SiteFetcherOptions {
  db: FileWorkspaceDb;
  cache: ThreeTierCacheService;
  providers: ProviderService;
  routingMode: HunterRoutingMode;
  bypassCache?: boolean;
  fetchFn?: typeof fetch;
  dnsLookup?: (hostname: string, timeoutMs: number) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  cloudAgentExecutor?: CustomCloudAgentExecutor;
  resolveOriginForDomain?: (rootDomain: string) => string;
  onToolEvent?: (ev: {
    phase: "call" | "result";
    domain: string;
    tool: string;
    argsBrief?: string;
    status?: "ok" | "error";
    latencyMs?: number;
    cacheHit?: boolean;
    costUsd?: number;
    resultBrief?: string;
  }) => void;
}

/**
 * Layered Site Fetcher + SiteFetchGuard (PDF #2 WDWNFAXK §3.1 & §3.2)
 * - Zero local Playwright/Chromium (RSS < 300MB)
 * - Fast-kill DNS (<=2s) + HTTP (<=5s, <=3 redirects, <=2MB) + Parked-Domain Zero-Token Killer
 * - Multi-page adaptive routing: Homepage + Products + About + Statutory (/impressum etc.) + optional News/Careers
 * - Layer 1: Free Local HTTP + HTML-to-GFM-Markdown ($0)
 * - Layer 2: Jina Reader / TinyFetch / Firecrawl fallback on 403/SPA/incomplete text
 * - Layer 3: On-demand TinyFish TinyAgent (<=15% escalation budget, max 4 steps, 20s timeout) + PDF catalog extraction
 */
export class LayeredSiteFetcher {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: SiteFetcherOptions) {
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  /**
   * Step A of SiteFetchGuard: DNS A/AAAA fast-kill <= 2.0s
   */
  async checkDnsAlive(
    hostname: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    if (this.options.dnsLookup) {
      return this.options.dnsLookup(hostname, DNS_TIMEOUT_MS);
    }
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
      return { ok: true, latencyMs: 1 };
    }
    const started = Date.now();
    const scoped = createScopedAbort(DNS_TIMEOUT_MS, signal);
    try {
      const lookupPromise = dns.lookup(hostname, { all: false });
      const abortPromise = new Promise<never>((_, reject) => {
        scoped.signal.addEventListener(
          "abort",
          () => reject(new Error("DNS timeout (>2000ms)")),
          { once: true },
        );
      });
      await Promise.race([lookupPromise, abortPromise]);
      return { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "";
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: code ? `DNS ${code}` : (err as Error).message,
      };
    } finally {
      scoped.cleanup();
    }
  }

  /**
   * Core Step 2 Crawl: 5s Guard + Homepage + Multi-Page Deep Dive (Products/About/Statutory/News/Careers)
   */
  async crawlSite(params: {
    rootDomain: string;
    countryCode: string;
    signal?: AbortSignal;
    includeNewsAndCareers?: boolean;
  }): Promise<SiteCrawlResult> {
    const startedAt = Date.now();
    const rootDomain = normalizeRootDomain(params.rootDomain) ?? params.rootDomain.toLowerCase();
    const origin = this.options.resolveOriginForDomain
      ? this.options.resolveOriginForDomain(rootDomain).replace(/\/+$/, "")
      : `https://${rootDomain}`;
    const hostname = new URL(origin).hostname;

    // 1. DNS fast-kill (<=2s) — skip DNS lookup when custom test origin maps to loopback
    const dnsCheck = await this.checkDnsAlive(hostname, params.signal);
    if (!dnsCheck.ok) {
      return {
        rootDomain,
        websiteUrl: origin,
        alive: false,
        deadReasonCode: "dns_failed",
        deadReasonText: `DNS 解析失败 (${dnsCheck.error ?? "ENOTFOUND"}, ${dnsCheck.latencyMs}ms)`,
        dnsLatencyMs: dnsCheck.latencyMs,
        totalLatencyMs: Date.now() - startedAt,
        fetchMode: "local_http_only",
        pages: [],
        spaDetected: false,
        pdfLinks: [],
        cacheHits: 0,
        costUsd: 0,
      };
    }

    // 2. Fetch Homepage with <=5s SiteFetchGuard (auto-retry www.<domain> on apex TLS/connect failure)
    let resolvedOrigin = origin;
    let home = await this.fetchSinglePage({
      rootDomain,
      url: `${origin}/`,
      slot: "home",
      slug: "home",
      signal: params.signal,
    });

    if (
      home.status === "failed" &&
      !this.options.resolveOriginForDomain &&
      !hostname.startsWith("www.") &&
      !params.signal?.aborted
    ) {
      const wwwOrigin = `https://www.${rootDomain}`;
      const wwwHome = await this.fetchSinglePage({
        rootDomain,
        url: `${wwwOrigin}/`,
        slot: "home",
        slug: "home",
        signal: params.signal,
      });
      if (wwwHome.status !== "failed") {
        home = wwwHome;
        resolvedOrigin = wwwOrigin;
      }
    }

    if (home.status === "failed") {
      return {
        rootDomain,
        websiteUrl: resolvedOrigin,
        alive: false,
        deadReasonCode: "dead_or_blocked",
        deadReasonText: home.error || "首页不可达或触发 5s 熔断",
        dnsLatencyMs: dnsCheck.latencyMs,
        totalLatencyMs: Date.now() - startedAt,
        fetchMode: "local_http_only",
        pages: [home],
        spaDetected: false,
        pdfLinks: [],
        cacheHits: 0,
        costUsd: home.costUsd,
      };
    }

    if (!this.options.resolveOriginForDomain) {
      try {
        resolvedOrigin = new URL(home.finalUrl || home.url).origin;
      } catch {
        // keep resolvedOrigin
      }
    }

    if (home.parkedReason) {
      return {
        rootDomain,
        websiteUrl: resolvedOrigin,
        alive: false,
        deadReasonCode: "parked_domain",
        deadReasonText: `停泊域/占位页拦截: ${home.parkedReason}`,
        dnsLatencyMs: dnsCheck.latencyMs,
        totalLatencyMs: Date.now() - startedAt,
        fetchMode: "local_http_only",
        pages: [home],
        spaDetected: false,
        pdfLinks: [],
        cacheHits: home.status === "cached" ? 1 : 0,
        costUsd: home.costUsd,
      };
    }

    // 3. Plan high-signal internal pages from real homepage nav links + country statutory table
    const plannedTargets = this.planSubpageTargets({
      origin: resolvedOrigin,
      countryCode: params.countryCode,
      internalLinks: home.internalLinks,
      includeNewsAndCareers: params.includeNewsAndCareers ?? true,
    });

    const subPages = await Promise.all(
      plannedTargets.map((target) =>
        this.fetchSinglePage({
          rootDomain,
          url: target.url,
          slot: target.slot,
          slug: target.slug,
          signal: params.signal,
          allowCloudFallback: target.slot === "products" || target.slot === "statutory",
        }),
      ),
    );

    const allPages = [home, ...subPages].filter((p) => p.status !== "failed");
    const usedCloudFallback = allPages.some(
      (p) => p.provider.includes("jina") || p.provider.includes("tinyfish") || p.provider.includes("firecrawl"),
    );
    const pdfLinks = Array.from(new Set(allPages.flatMap((p) => p.pdfLinks))).slice(0, 6);
    const cacheHits = allPages.filter((p) => p.status === "cached").length;
    const totalCost = allPages.reduce((sum, p) => sum + p.costUsd, 0);

    return {
      rootDomain,
      websiteUrl: origin,
      alive: true,
      dnsLatencyMs: dnsCheck.latencyMs,
      totalLatencyMs: Date.now() - startedAt,
      fetchMode: usedCloudFallback ? "cloud_fetch_fallback" : "local_http_only",
      pages: allPages,
      spaDetected: home.spaDetected,
      pdfLinks,
      cacheHits,
      costUsd: Number(totalCost.toFixed(5)),
    };
  }

  /**
   * Step 3 On-Demand JS / Dynamic Catalog Escalation (TinyFish TinyAgent or Cloud Browser)
   * Strictly bounded: max 4 steps, 20s hard timeout. Zero local Playwright!
   */
  async escalateWithCloudAgent(params: {
    rootDomain: string;
    websiteUrl: string;
    category: string;
    goal?: string;
    signal?: AbortSignal;
  }): Promise<FetchedPageSnapshot | null> {
    const started = Date.now();
    const goal =
      params.goal ??
      `Navigate product catalog, company overview, and legal/contact pages for ${params.rootDomain}. Extract products related to "${params.category}", materials/certifications (ISO/CE/DIN/PED/316L), distributor/brand/OEM signals, and legal entity details.`;

    this.options.onToolEvent?.({
      phase: "call",
      domain: params.rootDomain,
      tool: "tiny_agent",
      argsBrief: `JS/SPA 升阶深潜 ${params.websiteUrl} (maxSteps=4, timeout=20s)`,
    });

    const scoped = createScopedAbort(20_000, params.signal);
    try {
      let result: CloudAgentExtractionResult | null = null;

      if (this.options.cloudAgentExecutor) {
        result = await this.options.cloudAgentExecutor({
          url: params.websiteUrl,
          rootDomain: params.rootDomain,
          goal,
          category: params.category,
          timeoutMs: 20_000,
          signal: scoped.signal,
        });
      } else {
        const config = await this.options.providers.getRawConfig();
        const apiKey =
          (await this.options.providers.vault.getSecret(config.cloudAgent.secretRef)) ||
          process.env.TINYFISH_API_KEY;
        if (config.cloudAgent.enabled && apiKey) {
          const endpoint = `${config.cloudAgent.baseUrl.replace(/\/+$/, "")}/v1/agent/run`;
          const res = await this.fetchImpl(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              url: params.websiteUrl,
              goal,
              max_steps: Math.min(4, config.cloudAgent.maxStepsPerSite || 4),
              output_schema: {
                companyName: "string",
                productsSummary: "string",
                certifications: ["string"],
                legalInfo: "string",
                rawExcerpts: ["string"],
              },
            }),
            signal: scoped.signal,
          });
          if (res.ok) {
            const data = (await res.json()) as {
              markdown?: string;
              result?: Record<string, unknown>;
              pages_visited?: string[];
            };
            const md =
              data.markdown ||
              (data.result ? `# Cloud Agent Extraction\n\n${JSON.stringify(data.result, null, 2)}` : "");
            result = {
              markdown: md.slice(0, MAX_MARKDOWN_CHARS),
              structuredData: data.result,
              pagesVisited: data.pages_visited ?? [params.websiteUrl],
              latencyMs: Date.now() - started,
              costUsd: 0.016,
            };
          }
        } else {
          // Graceful zero-key fallback: try Jina Reader rendered markdown
          const jina = await this.fetchViaJina(params.websiteUrl, scoped.signal);
          if (jina && jina.markdown.length >= 120) {
            result = {
              markdown: jina.markdown,
              pagesVisited: [params.websiteUrl],
              latencyMs: Date.now() - started,
              costUsd: 0,
            };
          }
        }
      }

      if (!result || result.markdown.trim().length < 60) {
        this.options.onToolEvent?.({
          phase: "result",
          domain: params.rootDomain,
          tool: "tiny_agent",
          status: "error",
          latencyMs: Date.now() - started,
          cacheHit: false,
          costUsd: 0,
          resultBrief: "云端升阶未返回有效正文（未配置 TinyAgent Key 或站点强拦截）",
        });
        return null;
      }

      const savedPath = await this.options.db.saveCompanyPageMarkdown(
        params.rootDomain,
        "cloud_agent_js",
        result.markdown,
      );
      await this.options.cache.setPage(`${params.websiteUrl}#cloud_agent`, result.markdown, {
        provider: "tiny_agent",
        title: `JS Deep Dive (${params.rootDomain})`,
        rootDomain: params.rootDomain,
      });

      this.options.onToolEvent?.({
        phase: "result",
        domain: params.rootDomain,
        tool: "tiny_agent",
        status: "ok",
        latencyMs: Date.now() - started,
        cacheHit: false,
        costUsd: result.costUsd,
        resultBrief: `云端 JS 渲染抽取 ${result.markdown.length} 字符 ($${result.costUsd.toFixed(3)})`,
      });

      return {
        url: params.websiteUrl,
        finalUrl: result.pagesVisited[0] ?? params.websiteUrl,
        slot: "cloud_agent",
        slug: "cloud_agent_js",
        status: "ok",
        provider: "tiny_agent",
        title: `JS Deep Dive (${params.rootDomain})`,
        markdown: result.markdown,
        internalLinks: [],
        pdfLinks: [],
        spaDetected: false,
        cachedPagePath: savedPath,
        latencyMs: Date.now() - started,
        costUsd: result.costUsd,
      };
    } catch (err) {
      this.options.onToolEvent?.({
        phase: "result",
        domain: params.rootDomain,
        tool: "tiny_agent",
        status: "error",
        latencyMs: Date.now() - started,
        cacheHit: false,
        costUsd: 0,
        resultBrief: (err as Error).message,
      });
      return null;
    } finally {
      scoped.cleanup();
    }
  }

  /**
   * Optional PDF catalog extractor (pdf_extract tool) for discovered .pdf links
   */
  async extractCatalogPdf(params: {
    rootDomain: string;
    pdfUrl: string;
    signal?: AbortSignal;
  }): Promise<FetchedPageSnapshot | null> {
    const started = Date.now();
    this.options.onToolEvent?.({
      phase: "call",
      domain: params.rootDomain,
      tool: "pdf_extract",
      argsBrief: params.pdfUrl.slice(0, 120),
    });

    const scoped = createScopedAbort(8_000, params.signal);
    try {
      const res = await this.fetchImpl(params.pdfUrl, { signal: scoped.signal });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > 5 * 1024 * 1024) return null;

      const g = globalThis as Record<string, unknown>;
      if (typeof g.DOMMatrix === "undefined") {
        g.DOMMatrix = class DOMMatrixPolyfill {
          a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
        };
      }
      if (typeof g.Path2D === "undefined") {
        g.Path2D = class Path2DPolyfill {};
      }
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: buf });
      const textRes = await parser.getText();
      await parser.destroy();
      const text = (textRes.text || "").trim().slice(0, MAX_MARKDOWN_CHARS);
      if (text.length < 80) return null;

      const md = `# Product Catalog PDF\n\nSource: ${params.pdfUrl}\n\n${text}`;
      const savedPath = await this.options.db.saveCompanyPageMarkdown(
        params.rootDomain,
        "pdf_catalog",
        md,
      );

      this.options.onToolEvent?.({
        phase: "result",
        domain: params.rootDomain,
        tool: "pdf_extract",
        status: "ok",
        latencyMs: Date.now() - started,
        cacheHit: false,
        costUsd: 0,
        resultBrief: `本地解析产品目录 PDF 成功 (${text.length} 字符)`,
      });

      return {
        url: params.pdfUrl,
        finalUrl: params.pdfUrl,
        slot: "pdf_catalog",
        slug: "pdf_catalog",
        status: "ok",
        provider: "pdf-parse",
        title: "Product Catalog PDF",
        markdown: md,
        internalLinks: [],
        pdfLinks: [],
        spaDetected: false,
        cachedPagePath: savedPath,
        latencyMs: Date.now() - started,
        costUsd: 0,
      };
    } catch (err) {
      this.options.onToolEvent?.({
        phase: "result",
        domain: params.rootDomain,
        tool: "pdf_extract",
        status: "error",
        latencyMs: Date.now() - started,
        cacheHit: false,
        costUsd: 0,
        resultBrief: (err as Error).message,
      });
      return null;
    } finally {
      scoped.cleanup();
    }
  }

  private planSubpageTargets(params: {
    origin: string;
    countryCode: string;
    internalLinks: string[];
    includeNewsAndCareers: boolean;
  }): Array<{ url: string; slot: PageSlotKind; slug: string }> {
    const targets: Array<{ url: string; slot: PageSlotKind; slug: string }> = [];
    const seen = new Set<string>([`${params.origin}/`, params.origin]);

    const addTarget = (url: string | undefined, slot: PageSlotKind, slug: string) => {
      if (!url) return;
      const norm = url.replace(/\/+$/, "");
      if (seen.has(norm) || seen.has(`${norm}/`)) return;
      seen.add(norm);
      targets.push({ url, slot, slug });
    };

    const pickLink = (pattern: RegExp): string | undefined =>
      params.internalLinks.find((l) => {
        try {
          return pattern.test(new URL(l).pathname);
        } catch {
          return false;
        }
      });

    // Slot 2: Products / Catalog
    const prodLink =
      pickLink(/\/(products?|produkte?|armaturen|ventile|catalog|katalog|solutions?|loesungen|sortiment|shop)/i) ??
      `${params.origin}/products`;
    addTarget(prodLink, "products", "products");

    // Slot 3: Country-Specific Statutory / Legal Page (strictly prioritize /impressum in DACH!)
    const countryKey = params.countryCode.toUpperCase();
    const statutoryFallbacks = STATUTORY_PATHS_BY_COUNTRY[countryKey] ?? ["/impressum", "/legal", "/contact"];
    const statLink =
      pickLink(/\/(impressum|mentions-legales|note-legali|aviso-legal|legal-notice|imprint)/i) ??
      pickLink(/\/(legal|kontakt|contact|corporate|company)/i) ??
      `${params.origin}${statutoryFallbacks[0]}`;
    addTarget(statLink, "statutory", "statutory");

    // Slot 4: Contact / Team page if distinct from statutory (high DMU email recall)
    const contactLink = pickLink(/\/(kontakt|contact|team|ansprechpartner|management|leadership)/i);
    if (contactLink) {
      addTarget(contactLink, "statutory", "contact");
    }

    // Slot 5: About / Company (only if distinct from statutory & discovered or standard)
    const aboutLink =
      pickLink(/\/(about|about-us|ueber-uns|uber-uns|unternehmen|qui-sommes-nous|chi-siamo|nosotros|company)/i) ??
      `${params.origin}/about`;
    addTarget(aboutLink, "about", "about");

    // Optional high-signal buying indicators: News & Careers (only when real nav links exist to avoid 404 waste)
    if (params.includeNewsAndCareers) {
      const newsLink = pickLink(/\/(news|aktuelles|presse|press|blog|events|messen)/i);
      if (newsLink) addTarget(newsLink, "news", "news");

      const careersLink = pickLink(/\/(careers?|karriere|jobs?|stellenangebote|vacancies)/i);
      if (careersLink) addTarget(careersLink, "careers", "careers");
    }

    return targets.slice(0, 5);
  }

  private async fetchSinglePage(params: {
    rootDomain: string;
    url: string;
    slot: PageSlotKind;
    slug: string;
    signal?: AbortSignal;
    allowCloudFallback?: boolean;
  }): Promise<FetchedPageSnapshot> {
    const started = Date.now();
    const allowCloud = params.allowCloudFallback ?? true;

    // 1. Check 14-day page cache first ($0)
    if (!this.options.bypassCache) {
      const cached = await this.options.cache.getPage(params.url);
      if (cached && cached.markdown.length > 0) {
        const savedPath = await this.options.db.saveCompanyPageMarkdown(
          params.rootDomain,
          params.slug,
          cached.markdown,
        );
        this.options.onToolEvent?.({
          phase: "result",
          domain: params.rootDomain,
          tool: "http_fetch_md",
          status: "ok",
          latencyMs: Date.now() - started,
          cacheHit: true,
          costUsd: 0,
          resultBrief: `命中 14d 页面缓存 ${params.slug} (${cached.markdown.length} chars, $0)`,
        });
        return {
          url: params.url,
          finalUrl: params.url,
          slot: params.slot,
          slug: params.slug,
          status: "cached",
          provider: `cache:${cached.meta.provider}`,
          title: cached.meta.title,
          markdown: cached.markdown,
          internalLinks: [],
          pdfLinks: [],
          spaDetected: false,
          cachedPagePath: savedPath,
          latencyMs: Date.now() - started,
          costUsd: 0,
        };
      }
    }

    this.options.onToolEvent?.({
      phase: "call",
      domain: params.rootDomain,
      tool: "http_fetch_md",
      argsBrief: `GET ${params.url}`,
    });

    // 2. Layer 1: Zero-cost Local HTTP + HTML-to-GFM-Markdown (<=5s, <=3 redirects, <=2MB)
    const httpRes = await this.fetchWithGuard(params.url, params.signal);
    if (httpRes.ok) {
      const parsed = convertHtmlToCleanMarkdown(httpRes.body, httpRes.finalUrl);
      if (parsed.parkedReason && params.slot === "home") {
        this.options.onToolEvent?.({
          phase: "result",
          domain: params.rootDomain,
          tool: "http_fetch_md",
          status: "error",
          latencyMs: Date.now() - started,
          cacheHit: false,
          costUsd: 0,
          resultBrief: `停泊/占位域快杀: ${parsed.parkedReason}`,
        });
        return {
          url: params.url,
          finalUrl: httpRes.finalUrl,
          slot: params.slot,
          slug: params.slug,
          status: "ok",
          httpStatus: httpRes.status,
          provider: "local_http_turndown",
          title: parsed.title,
          markdown: parsed.markdown,
          internalLinks: parsed.internalLinks,
          pdfLinks: parsed.pdfLinks,
          spaDetected: parsed.spaDetected,
          parkedReason: parsed.parkedReason,
          latencyMs: Date.now() - started,
          costUsd: 0,
        };
      }

      if (parsed.markdown.length >= 80 || parsed.spaDetected) {
        const savedPath = await this.options.db.saveCompanyPageMarkdown(
          params.rootDomain,
          params.slug,
          parsed.markdown,
        );
        await this.options.cache.setPage(params.url, parsed.markdown, {
          provider: "local_http_turndown",
          title: parsed.title,
          rootDomain: params.rootDomain,
        });
        this.options.onToolEvent?.({
          phase: "result",
          domain: params.rootDomain,
          tool: "http_fetch_md",
          status: "ok",
          latencyMs: Date.now() - started,
          cacheHit: false,
          costUsd: 0,
          resultBrief: `${params.slug} 成功 (${parsed.markdown.length} chars${parsed.spaDetected ? ", SPA 壳检测" : ""})`,
        });
        return {
          url: params.url,
          finalUrl: httpRes.finalUrl,
          slot: params.slot,
          slug: params.slug,
          status: "ok",
          httpStatus: httpRes.status,
          provider: "local_http_turndown",
          title: parsed.title,
          markdown: parsed.markdown,
          internalLinks: parsed.internalLinks,
          pdfLinks: parsed.pdfLinks,
          spaDetected: parsed.spaDetected,
          cachedPagePath: savedPath,
          latencyMs: Date.now() - started,
          costUsd: 0,
        };
      }
    }

    // Fast-fail on definitive 404/410/5xx without wasting cloud fetch quota
    const isDefinitiveDead =
      httpRes.status === 404 ||
      httpRes.status === 410 ||
      (httpRes.status !== undefined && httpRes.status >= 500) ||
      httpRes.timedOut;

    // 3. Layer 2: Cloud Clean Fallback (Jina Reader / TinyFetch) only on 403/429 or non-dead incomplete responses
    if (allowCloud && !isDefinitiveDead && !params.signal?.aborted) {
      const cloudRes = await this.tryCloudFetchFallback(params.url, params.signal);
      if (cloudRes) {
        const savedPath = await this.options.db.saveCompanyPageMarkdown(
          params.rootDomain,
          params.slug,
          cloudRes.markdown,
        );
        await this.options.cache.setPage(params.url, cloudRes.markdown, {
          provider: cloudRes.provider,
          title: cloudRes.title,
          rootDomain: params.rootDomain,
        });
        this.options.onToolEvent?.({
          phase: "result",
          domain: params.rootDomain,
          tool: "cloud_fetch_md",
          status: "ok",
          latencyMs: Date.now() - started,
          cacheHit: false,
          costUsd: cloudRes.costUsd,
          resultBrief: `${cloudRes.provider} 兜底成功 (${cloudRes.markdown.length} chars)`,
        });
        return {
          url: params.url,
          finalUrl: params.url,
          slot: params.slot,
          slug: params.slug,
          status: "ok",
          httpStatus: 200,
          provider: cloudRes.provider,
          title: cloudRes.title,
          markdown: cloudRes.markdown,
          internalLinks: [],
          pdfLinks: [],
          spaDetected: false,
          cachedPagePath: savedPath,
          latencyMs: Date.now() - started,
          costUsd: cloudRes.costUsd,
        };
      }
    }

    const errMsg = httpRes.error || `HTTP ${httpRes.status ?? "unknown"}`;
    this.options.onToolEvent?.({
      phase: "result",
      domain: params.rootDomain,
      tool: "http_fetch_md",
      status: "error",
      latencyMs: Date.now() - started,
      cacheHit: false,
      costUsd: 0,
      resultBrief: `${params.slug} 失败: ${errMsg}`,
    });

    return {
      url: params.url,
      finalUrl: params.url,
      slot: params.slot,
      slug: params.slug,
      status: "failed",
      httpStatus: httpRes.status,
      provider: "none",
      title: "",
      markdown: "",
      internalLinks: [],
      pdfLinks: [],
      spaDetected: false,
      latencyMs: Date.now() - started,
      costUsd: 0,
      error: errMsg,
    };
  }

  /**
   * SiteFetchGuard HTTP executor:
   * - Hard <=5.0s AbortSignal timeout
   * - Manual redirect tracking capped at <=3 hops
   * - Streaming response cap <=2MB (protects RSS < 300MB)
   */
  private async fetchWithGuard(
    startUrl: string,
    parentSignal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    status?: number;
    finalUrl: string;
    body: string;
    timedOut: boolean;
    error?: string;
  }> {
    let currentUrl = startUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      // Per-hop 5.0s TTFB guard: dead/hanging hosts still die <=5.0s on hop 0,
      // while multi-hop European redirects (apex -> www -> /de/) complete cleanly.
      const hopScope = createScopedAbort(HTTP_TIMEOUT_MS, parentSignal);
      try {
        const res = await this.fetchImpl(currentUrl, {
          method: "GET",
          redirect: "manual",
          headers: {
            "user-agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
          },
          signal: hopScope.signal,
        });

        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) {
            return {
              ok: false,
              status: res.status,
              finalUrl: currentUrl,
              body: "",
              timedOut: false,
              error: `HTTP ${res.status} without Location header`,
            };
          }
          if (hop === MAX_REDIRECTS) {
            return {
              ok: false,
              status: res.status,
              finalUrl: currentUrl,
              body: "",
              timedOut: false,
              error: `Redirect limit exceeded (>${MAX_REDIRECTS} hops)`,
            };
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            finalUrl: currentUrl,
            body: "",
            timedOut: false,
            error: `HTTP ${res.status}`,
          };
        }

        const body = await readResponseBodyCapped(res, MAX_RESPONSE_BYTES);
        return {
          ok: true,
          status: res.status,
          finalUrl: currentUrl,
          body,
          timedOut: false,
        };
      } catch (err) {
        const timedOut = hopScope.isTimedOut();
        return {
          ok: false,
          finalUrl: currentUrl,
          body: "",
          timedOut,
          error: timedOut ? `5s 死站熔断超时 (>5000ms)` : (err as Error).message,
        };
      } finally {
        hopScope.cleanup();
      }
    }

    return {
      ok: false,
      finalUrl: currentUrl,
      body: "",
      timedOut: false,
      error: "Redirect loop aborted",
    };
  }

  private async tryCloudFetchFallback(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ provider: string; title: string; markdown: string; costUsd: number } | null> {
    // Only invoke external cloud fetch for public non-loopback URLs
    try {
      const h = new URL(url).hostname;
      if (h === "127.0.0.1" || h === "localhost" || h === "::1") {
        return null;
      }
    } catch {
      return null;
    }

    const config = await this.options.providers.getRawConfig();
    const tinyFetchSlot = config.fetchSlots.find((s) => s.enabled && s.kind === "tinyfish_fetch");
    const tinyKey =
      (tinyFetchSlot ? await this.options.providers.vault.getSecret(tinyFetchSlot.secretRef) : null) ||
      process.env.TINYFISH_API_KEY;

    // Commercial fast mode tries TinyFetch first, free_oss_first tries Jina first
    if (this.options.routingMode === "commercial_fast" && tinyKey) {
      const tf = await this.fetchViaTinyFetch(url, tinyKey, tinyFetchSlot?.baseUrl, signal);
      if (tf) return tf;
    }

    const jina = await this.fetchViaJina(url, signal);
    if (jina) return jina;

    if (tinyKey) {
      const tf = await this.fetchViaTinyFetch(url, tinyKey, tinyFetchSlot?.baseUrl, signal);
      if (tf) return tf;
    }

    return null;
  }

  private async fetchViaJina(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ provider: string; title: string; markdown: string; costUsd: number } | null> {
    const scoped = createScopedAbort(5_000, signal);
    try {
      const headers: Record<string, string> = { accept: "text/markdown" };
      const jinaKey = process.env.JINA_API_KEY;
      if (jinaKey) headers.authorization = `Bearer ${jinaKey}`;
      const res = await this.fetchImpl(`https://r.jina.ai/${url}`, {
        headers,
        signal: scoped.signal,
      });
      if (!res.ok) return null;
      const md = (await readResponseBodyCapped(res, MAX_RESPONSE_BYTES)).trim().slice(0, MAX_MARKDOWN_CHARS);
      if (md.length < 100) return null;
      const title = md.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";
      return { provider: "jina_reader", title, markdown: md, costUsd: 0 };
    } catch {
      return null;
    } finally {
      scoped.cleanup();
    }
  }

  private async fetchViaTinyFetch(
    url: string,
    apiKey: string,
    baseUrl: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ provider: string; title: string; markdown: string; costUsd: number } | null> {
    const scoped = createScopedAbort(5_000, signal);
    try {
      const endpoint = baseUrl || "https://api.tinyfish.io/v1/fetch";
      const res = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ url, format: "markdown" }),
        signal: scoped.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { title?: string; markdown?: string; content?: string };
      const md = (data.markdown || data.content || "").trim().slice(0, MAX_MARKDOWN_CHARS);
      if (md.length < 100) return null;
      return {
        provider: "tinyfish_fetch",
        title: data.title ?? "",
        markdown: md,
        costUsd: 0.0006,
      };
    } catch {
      return null;
    } finally {
      scoped.cleanup();
    }
  }
}

async function readResponseBodyCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}
