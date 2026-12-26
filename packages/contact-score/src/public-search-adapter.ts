import type { ThreeTierCacheService } from "@fta/core";
import type { ChannelTier } from "@fta/shared";
import { buildLocalizedDmuSearchQueries, resolveCountryLanguage } from "./dmu-dictionary.js";
import type { DiscoveredPersonCandidate } from "./schemas.js";

/**
 * L3 · Public Procurement / CEO / LinkedIn Clue Search Adapter (PDF #2 Sec 4.2)
 *
 * Strictly zero private-cookie scraping or simulated login:
 * - Uses localized native-language + English queries (honoring user highlight on non-English industrial markets)
 * - Supports pluggable Tier-1 free search (SearXNG / DuckDuckGo HTML Lite) + Tier-2 (Serper / Tavily)
 *   + custom injected `searchFn` (seamless wiring with D2.1 search pool & deterministic tests)
 * - 7-day cached in data/cache/search/
 * - Anti-hallucination verifier: every extracted person name & title MUST appear verbatim in search result title/snippet.
 */

export interface PublicSearchHit {
  title: string;
  url: string;
  snippet: string;
  provider?: string;
}

export type PublicSearchFn = (query: string, language: string) => Promise<PublicSearchHit[]>;

export interface PublicDmuSearchOptions {
  cache?: ThreeTierCacheService;
  searchFn?: PublicSearchFn;
  searxngUrl?: string;
  serperApiKey?: string;
  tavilyApiKey?: string;
  enableDuckDuckGoLite?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface PublicDmuSearchInput {
  rootDomain: string;
  companyName: string;
  countryCode: string;
  channelTier: ChannelTier;
  extraDmuTitles?: string[];
  maxQueries?: number;
  skipCache?: boolean;
}

export interface PublicDmuSearchOutput {
  queriesExecuted: string[];
  candidates: DiscoveredPersonCandidate[];
  cacheHits: number;
  providersUsed: string[];
}

const LINKEDIN_TITLE_RE =
  /^([A-ZÄÖÜÉÈÊ][a-zäöüßéèêàâîïôùûç]+(?:\s+(?:von|van|de|der|zu))?\s+[A-ZÄÖÜÉÈÊ][a-zäöüßéèêàâîïôùûç-]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+)?)\s*(?:[-–—|·]\s*)([^|–—]+?)(?:\s*[-–—|]\s*LinkedIn.*)?$/i;

const DMU_CLUE_TITLE_RE =
  /(?:Head\s+of\s+Procurement|VP\s+(?:of\s+)?Supply\s+Chain|Purchasing\s+Director|Procurement\s+Manager|Purchasing\s+Manager|Category\s+Manager|Product\s+Manager|Global\s+Sourcing|Strategic\s+Buyer|Supply\s+Chain|Einkaufsleiter|Leiter\s+Einkauf|Strategischer\s+Einkäufer|Einkäufer|Produktmanager|Geschäftsführer|Inhaber|Vorstand|Directeur\s+des?\s+Achats|Responsable\s+Achats|Director\s+de\s+Compras|Responsabile\s+Acquisti|Inkoopdirecteur|Managing\s+Director|CEO|Founder|Purchasing|Procurement|Sourcing|Buyer)/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function stripHtml(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

async function querySearxng(
  searxngUrl: string,
  query: string,
  language: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<PublicSearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${searxngUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json&language=${encodeURIComponent(language)}`;
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => r.url && r.title)
      .slice(0, 8)
      .map((r) => ({
        title: r.title!.trim(),
        url: r.url!.trim(),
        snippet: (r.content ?? "").trim(),
        provider: "searxng",
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function queryDuckDuckGoLite(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<PublicSearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "Mozilla/5.0 (compatible; FTA-ContactScore/1.0)",
      },
      body: new URLSearchParams({ q: query }).toString(),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const html = await res.text();
    const hits: PublicSearchHit[] = [];
    const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippets = Array.from(html.matchAll(snippetRe)).map((m) => stripHtml(m[1] ?? ""));

    let idx = 0;
    for (const match of html.matchAll(linkRe)) {
      let href = decodeHtmlEntities(match[1] ?? "");
      const uddg = href.match(/[?&]uddg=([^&]+)/);
      if (uddg?.[1]) {
        try {
          href = decodeURIComponent(uddg[1]);
        } catch {
          // keep original
        }
      }
      const title = stripHtml(match[2] ?? "");
      const snippet = snippets[idx] ?? "";
      idx += 1;
      if (href.startsWith("http") && title) {
        hits.push({ title, url: href, snippet, provider: "duckduckgo_lite" });
      }
      if (hits.length >= 8) break;
    }
    return hits;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function querySerper(
  apiKey: string,
  query: string,
  language: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<PublicSearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({ q: query, hl: language, num: 8 }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    return (data.organic ?? [])
      .filter((r) => r.link && r.title)
      .map((r) => ({
        title: r.title!.trim(),
        url: r.link!.trim(),
        snippet: (r.snippet ?? "").trim(),
        provider: "serper",
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function queryTavily(
  apiKey: string,
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<PublicSearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: 8,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => r.url && r.title)
      .map((r) => ({
        title: r.title!.trim(),
        url: r.url!.trim(),
        snippet: (r.content ?? "").trim(),
        provider: "tavily",
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deterministically parses verified L3 DMU candidates from public search results.
 * Strictly requires candidate name + title evidence to appear verbatim in result title/snippet.
 */
export function parsePublicSearchHitsToDmuCandidates(
  hits: PublicSearchHit[],
  companyName: string,
  language: string,
): DiscoveredPersonCandidate[] {
  const results: DiscoveredPersonCandidate[] = [];
  const seen = new Set<string>();
  const companyToken = companyName
    .replace(/\b(GmbH|AG|Ltd\.?|Inc\.?|LLC|Co\.?|KG|S\.A\.|SAS|SARL|B\.V\.)\b/gi, "")
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase();

  for (const hit of hits) {
    const combined = `${hit.title} — ${hit.snippet}`;
    const combinedLower = combined.toLowerCase();

    // Ensure the hit actually mentions the target company
    if (companyToken && companyToken.length >= 3 && !combinedLower.includes(companyToken)) {
      continue;
    }

    const isLinkedin = /linkedin\.com\/in\//i.test(hit.url);
    const cleanedTitle = hit.title.replace(/\s*\|\s*LinkedIn.*$/i, "").trim();

    let fullName: string | undefined;
    let roleTitle: string | undefined;

    // 1. Parse LinkedIn title pattern: "Klaus Weber - Einkaufsleiter - Vortex Valves GmbH"
    const liMatch = cleanedTitle.match(LINKEDIN_TITLE_RE);
    if (liMatch?.[1] && liMatch[2]) {
      const candidateName = liMatch[1].trim();
      const candidateRole = liMatch[2]
        .replace(/\s+(?:at|bei|chez|@)\s+.*$/i, "")
        .trim();
      if (candidateName.split(/\s+/).length >= 2 && DMU_CLUE_TITLE_RE.test(`${candidateRole} ${hit.snippet}`)) {
        fullName = candidateName;
        roleTitle = candidateRole;
      }
    }

    // 2. Fallback: parse trade press / news snippet mentioning "Title Name" or "Name, Title"
    if (!fullName) {
      const pressMatch = combined.match(
        /\b([A-ZÄÖÜ][a-zäöüß]+(?:\s+[A-ZÄÖÜ][a-zäöüß-]+){1,2})\s*,\s*((?:Head of Procurement|Purchasing Director|Category Manager|Global Sourcing Manager|Einkaufsleiter(?:in)?|Leiter Einkauf|Geschäftsführer(?:in)?|Directeur des Achats|Managing Director|CEO)[^.,;]{0,40})/i,
      );
      if (pressMatch?.[1] && pressMatch[2]) {
        fullName = pressMatch[1].trim();
        roleTitle = pressMatch[2].trim();
      }
    }

    if (!fullName || !roleTitle) continue;

    // Anti-hallucination check: fullName must literally appear in hit.title or hit.snippet
    if (!combinedLower.includes(fullName.toLowerCase())) continue;

    const dedupeKey = fullName.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({
      fullName,
      title: roleTitle.slice(0, 80),
      linkedinUrl: isLinkedin ? hit.url : undefined,
      discoveryLevel: "L3_public_search",
      evidence: {
        sourceUrl: hit.url,
        rawExcerpt: combined.slice(0, 240),
        verifiedInSource: true,
      },
      language,
    });
  }

  return results;
}

export class PublicDmuSearchAdapter {
  private readonly cache?: ThreeTierCacheService;
  private readonly searchFn?: PublicSearchFn;
  private readonly searxngUrl?: string;
  private readonly serperApiKey?: string;
  private readonly tavilyApiKey?: string;
  private readonly enableDuckDuckGoLite: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: PublicDmuSearchOptions = {}) {
    this.cache = options.cache;
    this.searchFn = options.searchFn;
    this.searxngUrl = options.searxngUrl ?? process.env.SEARXNG_URL;
    this.serperApiKey = options.serperApiKey ?? process.env.SERPER_API_KEY;
    this.tavilyApiKey = options.tavilyApiKey ?? process.env.TAVILY_API_KEY;
    this.enableDuckDuckGoLite = options.enableDuckDuckGoLite ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 6000;
  }

  async searchDmuClues(input: PublicDmuSearchInput): Promise<PublicDmuSearchOutput> {
    const language = resolveCountryLanguage(input.countryCode);
    const localizedQueries = buildLocalizedDmuSearchQueries({
      companyName: input.companyName,
      rootDomain: input.rootDomain,
      countryCode: input.countryCode,
      channelTier: input.channelTier,
      extraDmuTitles: input.extraDmuTitles,
    }).slice(0, input.maxQueries ?? 2);

    const allHits: PublicSearchHit[] = [];
    const queriesExecuted: string[] = [];
    const providersUsed = new Set<string>();
    let cacheHits = 0;

    for (const q of localizedQueries) {
      queriesExecuted.push(q.query);

      if (this.cache && !input.skipCache) {
        const cached = await this.cache.getSearch("dmu_l3_search", q.query);
        if (cached) {
          cacheHits += 1;
          providersUsed.add("cache");
          allHits.push(
            ...cached.results.map((r) => ({
              title: r.title,
              url: r.url,
              snippet: r.snippet,
              provider: "cache",
            })),
          );
          continue;
        }
      }

      const hits = await this.executeWaterfall(q.query, q.language);
      for (const h of hits) {
        if (h.provider) providersUsed.add(h.provider);
      }
      allHits.push(...hits);

      if (this.cache && hits.length > 0) {
        try {
          await this.cache.setSearch(
            "dmu_l3_search",
            q.query,
            hits.map((h) => ({ title: h.title, url: h.url, snippet: h.snippet })),
            7,
          );
        } catch {
          // non-fatal
        }
      }
    }

    const candidates = parsePublicSearchHitsToDmuCandidates(allHits, input.companyName, language);
    return {
      queriesExecuted,
      candidates,
      cacheHits,
      providersUsed: Array.from(providersUsed),
    };
  }

  private async executeWaterfall(query: string, language: string): Promise<PublicSearchHit[]> {
    // 1. Injected custom search function (D2.1 integration or test stub)
    if (this.searchFn) {
      const hits = await this.searchFn(query, language);
      return hits.map((h) => ({ ...h, provider: h.provider ?? "injected" }));
    }

    // 2. Tier-1 Free Self-hosted SearXNG
    if (this.searxngUrl) {
      const hits = await querySearxng(this.searxngUrl, query, language, this.fetchImpl, this.timeoutMs);
      if (hits.length > 0) return hits;
    }

    // 3. Tier-2 Free-tier Serper / Tavily (if configured)
    if (this.serperApiKey) {
      const hits = await querySerper(this.serperApiKey, query, language, this.fetchImpl, this.timeoutMs);
      if (hits.length > 0) return hits;
    }
    if (this.tavilyApiKey) {
      const hits = await queryTavily(this.tavilyApiKey, query, this.fetchImpl, this.timeoutMs);
      if (hits.length > 0) return hits;
    }

    // 4. Optional zero-key DuckDuckGo Lite fallback
    if (this.enableDuckDuckGoLite) {
      return queryDuckDuckGoLite(query, this.fetchImpl, this.timeoutMs);
    }

    return [];
  }
}
