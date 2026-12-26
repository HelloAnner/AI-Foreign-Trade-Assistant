import {
  normalizeRootDomain,
  type RadarSourceKind,
  type RadarWatchlistItem,
} from "@fta/shared";
import type { ProviderService } from "@fta/core";

export interface ExternalSignalSearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedHint?: string;
}

export interface ExternalSignalSearchSpec {
  sourceKind: Exclude<RadarSourceKind, "website">;
  query: string;
  syntheticUrl: string;
}

export type ExternalSignalSearchExecutor = (params: {
  query: string;
  sourceKind: Exclude<RadarSourceKind, "website">;
  rootDomain: string;
  companyName: string;
  signal?: AbortSignal;
}) => Promise<ExternalSignalSearchHit[]>;

/**
 * Builds targeted external signal queries for a Watchlist buyer or competitor:
 * - News / Expansion / New Product / Competitor Disruption
 * - Procurement / Sourcing Hiring
 * - Executive / Head of Procurement Change
 */
export function buildDefaultSearchSpecs(item: RadarWatchlistItem): ExternalSignalSearchSpec[] {
  const rootDomain = normalizeRootDomain(item.rootDomain) ?? item.rootDomain;
  const cleanName = item.companyName.replace(/["']/g, "").trim();

  if (item.searchQueries.length > 0) {
    return item.searchQueries.slice(0, 4).map((q, idx) => {
      const kind: Exclude<RadarSourceKind, "website"> =
        /hiring|career|job|sourcing|procurement\s+manager|eink[äa]ufer/i.test(q)
          ? "hiring_search"
          : /appoint|ceo|vp|director|executive|leadership|gesch[äa]ftsf[üu]hrer/i.test(q)
            ? "executive_search"
            : "news_search";
      return {
        sourceKind: kind,
        query: q,
        syntheticUrl: `https://${rootDomain}/__radar/${kind}-${idx + 1}`,
      };
    });
  }

  if (item.targetType === "competitor") {
    return [
      {
        sourceKind: "news_search",
        query: `"${cleanName}" ("price increase" OR "lead time" OR "recall" OR "expansion" OR "new product")`,
        syntheticUrl: `https://${rootDomain}/__radar/competitor-news`,
      },
      {
        sourceKind: "executive_search",
        query: `"${cleanName}" ("appointed" OR "new CEO" OR "new VP" OR "restructuring")`,
        syntheticUrl: `https://${rootDomain}/__radar/competitor-exec`,
      },
    ];
  }

  return [
    {
      sourceKind: "news_search",
      query: `"${cleanName}" ("new product" OR "expansion" OR "new plant" OR "RFQ" OR "dual sourcing")`,
      syntheticUrl: `https://${rootDomain}/__radar/buyer-news`,
    },
    {
      sourceKind: "hiring_search",
      query: `"${cleanName}" ("Global Sourcing" OR "Procurement Manager" OR "Category Manager" OR "Supply Chain Manager")`,
      syntheticUrl: `https://${rootDomain}/__radar/buyer-hiring`,
    },
    {
      sourceKind: "executive_search",
      query: `"${cleanName}" ("Head of Procurement" OR "VP Supply Chain" OR "Managing Director" OR "appointed")`,
      syntheticUrl: `https://${rootDomain}/__radar/buyer-exec`,
    },
  ];
}

/**
 * Formats external search hits into a deterministic Markdown digest (sorted by URL/title,
 * without volatile timestamps or rank numbers) so L1 SHA-256 short-circuits whenever no
 * new relevant article/job/appointment appears.
 */
export function formatExternalHitsAsMarkdown(
  spec: ExternalSignalSearchSpec,
  hits: ExternalSignalSearchHit[],
): { markdown: string; primaryArticleUrl: string } {
  if (hits.length === 0) {
    return { markdown: "", primaryArticleUrl: spec.syntheticUrl };
  }
  const dedup = new Map<string, ExternalSignalSearchHit>();
  for (const h of hits) {
    const key = h.url.trim().toLowerCase() || h.title.trim().toLowerCase();
    if (!key || dedup.has(key)) continue;
    dedup.set(key, h);
  }
  const sorted = Array.from(dedup.values())
    .sort((a, b) => a.title.localeCompare(b.title) || a.url.localeCompare(b.url))
    .slice(0, 6);

  const lines: string[] = [`# External Radar Digest (${spec.sourceKind})`];
  for (const h of sorted) {
    lines.push(`## ${h.title.trim()}`);
    if (h.snippet.trim()) {
      lines.push(h.snippet.trim());
    }
    if (h.url.trim()) {
      lines.push(`Source: ${h.url.trim()}`);
    }
  }

  return {
    markdown: lines.join("\n"),
    primaryArticleUrl: sorted[0]?.url || spec.syntheticUrl,
  };
}

/**
 * Executes a live public search using configured SearXNG / Tavily / Serper or free DuckDuckGo HTML Lite.
 */
export async function executePublicSignalSearch(params: {
  providers: ProviderService;
  query: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<ExternalSignalSearchHit[]> {
  const fetchImpl = params.fetchFn ?? fetch;

  // 1. Try configured search slots (SearXNG -> Tavily -> Serper)
  try {
    const config = await params.providers.getRawConfig();
    const enabled = config.searchSlots
      .filter((s) => s.enabled)
      .sort((a, b) => a.priority - b.priority);

    for (const slot of enabled) {
      if (slot.kind === "searxng" && slot.baseUrl) {
        const hits = await querySearxng(slot.baseUrl, params.query, fetchImpl, params.signal);
        if (hits.length > 0) return hits;
      }
      if (slot.kind === "tavily") {
        const key = await params.providers.vault.getSecret(slot.secretRef);
        if (key) {
          const hits = await queryTavily(key, params.query, fetchImpl, params.signal);
          if (hits.length > 0) return hits;
        }
      }
      if (slot.kind === "serper") {
        const key = await params.providers.vault.getSecret(slot.secretRef);
        if (key) {
          const hits = await querySerper(key, params.query, fetchImpl, params.signal);
          if (hits.length > 0) return hits;
        }
      }
    }
  } catch {
    // Fall through to free DuckDuckGo HTML Lite
  }

  // 2. Zero-key free fallback: DuckDuckGo HTML Lite
  return queryDuckDuckGoLite(params.query, fetchImpl, params.signal);
}

async function querySearxng(
  baseUrl: string,
  query: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ExternalSignalSearchHit[]> {
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json&categories=news,general`;
    const res = await fetchImpl(url, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => r.title && r.url)
      .slice(0, 6)
      .map((r) => ({
        title: String(r.title),
        url: String(r.url),
        snippet: String(r.content ?? ""),
      }));
  } catch {
    return [];
  }
}

async function queryTavily(
  apiKey: string,
  query: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ExternalSignalSearchHit[]> {
  try {
    const res = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: 6,
        search_depth: "basic",
      }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => r.title && r.url)
      .slice(0, 6)
      .map((r) => ({
        title: String(r.title),
        url: String(r.url),
        snippet: String(r.content ?? ""),
      }));
  } catch {
    return [];
  }
}

async function querySerper(
  apiKey: string,
  query: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ExternalSignalSearchHit[]> {
  try {
    const res = await fetchImpl("https://google.serper.dev/news", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({ q: query, num: 6 }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      news?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    return (data.news ?? [])
      .filter((r) => r.title && r.link)
      .slice(0, 6)
      .map((r) => ({
        title: String(r.title),
        url: String(r.link),
        snippet: String(r.snippet ?? ""),
      }));
  } catch {
    return [];
  }
}

async function queryDuckDuckGoLite(
  query: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ExternalSignalSearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  const onParent = () => controller.abort();
  signal?.addEventListener("abort", onParent, { once: true });

  try {
    const res = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; FTA-Radar/1.0)",
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const html = await res.text();
    const hits: ExternalSignalSearchHit[] = [];
    const blockRe =
      /<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>)?/gi;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) !== null && hits.length < 6) {
      const rawUrl = decodeDdgUrl(m[1] ?? "");
      const title = stripTags(m[2] ?? "");
      const snippet = stripTags(m[3] ?? "");
      if (rawUrl && title) {
        hits.push({ title, url: rawUrl, snippet });
      }
    }
    return hits;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParent);
  }
}

function decodeDdgUrl(raw: string): string {
  try {
    if (raw.includes("uddg=")) {
      const parsed = new URL(raw.startsWith("//") ? `https:${raw}` : raw, "https://duckduckgo.com");
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) return decodeURIComponent(uddg);
    }
    if (/^https?:\/\//i.test(raw)) return raw;
  } catch {
    // ignore
  }
  return "";
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
