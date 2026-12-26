import {
  normalizeRootDomain,
  type HunterRoutingMode,
  type IcpProfile,
  type QueryPack,
  type QueryPackSlot,
} from "@fta/shared";
import type { ProviderService, ThreeTierCacheService } from "@fta/core";
import type { CandidateDomain, CustomSearchExecutor, RawSearchHit } from "./types.js";
import { buildAdaptiveRound2Query } from "./query-expander.js";

/**
 * 180+ Static Noise Domain Blacklist (PDF #2 WDWNFAXK §2.2)
 * Blocks B2B portals, yellow pages, social media, retail marketplaces, wikis, job boards, gov/edu.
 */
export const STATIC_NOISE_DOMAINS = new Set<string>([
  // B2B Portals & Directories
  "alibaba.com", "1688.com", "made-in-china.com", "globalsources.com", "indiamart.com",
  "tradeindia.com", "dhgate.com", "aliexpress.com", "ec21.com", "ecplaza.net",
  "tradekey.com", "thomasnet.com", "kompass.com", "europages.com", "europages.co.uk",
  "europages.de", "europages.fr", "wlw.de", "wlw.at", "wlw.ch", "wer-liefert-was.de",
  "visable.com", "directindustry.com", "directindustry.de", "directindustry.fr",
  "globalspec.com", "exportpages.com", "panjiva.com", "importgenius.com", "importyeti.com",
  "volza.com", "zauba.com", "dnb.com", "zoominfo.com", "apollo.io", "crunchbase.com",
  "northdata.de", "northdata.com", "implisense.com", "creditreform.de", "firmenwissen.de",
  "unternehmensregister.de", "bundesanzeiger.de", "handelsregister.de", "opencorporates.com",
  "gelbeseiten.de", "dasoertliche.de", "11880.com", "meinestadt.de", "branchenbuch.de",
  "herold.at", "paginegialle.it", "paginasamarillas.es", "pagesjaunes.fr", "yell.com",
  "yelp.com", "yelp.de", "yellowpages.com", "trustpilot.com", "kununu.com", "glassdoor.com",
  "glassdoor.de", "societe.com", "verif.com", "pappers.fr", "infogreffe.fr",
  // Marketplaces & B2C Retail
  "amazon.com", "amazon.de", "amazon.co.uk", "amazon.fr", "amazon.it", "amazon.es",
  "amazon.nl", "amazon.co.jp", "amazon.ae", "ebay.com", "ebay.de", "ebay.co.uk",
  "ebay.fr", "ebay.it", "ebay.es", "walmart.com", "homedepot.com", "lowes.com",
  "obi.de", "hornbach.de", "bauhaus.info", "toom.de", "hagebau.de", "conrad.de",
  "otto.de", "idealo.de", "check24.de", "kaufland.de", "rakuten.co.jp", "monotaro.com",
  "mercadolibre.com", "mercadolibre.com.mx", "bol.com", "cdiscount.com", "leboncoin.fr",
  "galaxus.ch", "digitec.ch", "ricardo.ch", "willhaben.at", "etsy.com", "shopify.com",
  "grainger.com", "mcmaster.com", "rs-online.com", "farnell.com", "digikey.com", "mouser.com",
  // Social Media & Video
  "facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "xing.com",
  "youtube.com", "youtu.be", "vimeo.com", "tiktok.com", "pinterest.com", "reddit.com",
  "quora.com", "medium.com", "substack.com", "weibo.com", "zhihu.com", "baidu.com",
  "bilibili.com", "wechat.com", "whatsapp.com", "t.me", "telegram.org",
  // Encyclopedias, Search Engines, Docs, News Aggregators
  "wikipedia.org", "wikimedia.org", "wiktionary.org", "britannica.com", "google.com",
  "google.de", "bing.com", "yahoo.com", "duckduckgo.com", "yandex.ru", "bing.de",
  "github.com", "gitlab.com", "npmjs.com", "pypi.org", "stackoverflow.com",
  "slideshare.net", "scribd.com", "issuu.com", "academia.edu", "researchgate.net",
  "springer.com", "sciencedirect.com", "ieee.org", "statista.com", "reuters.com",
  "bloomberg.com", "forbes.com", "ft.com", "wsj.com", "spiegel.de", "welt.de",
  "handelsblatt.com", "faz.net", "heise.de", "industrie.de", "maschinenmarkt.vogel.de",
  "chemietechnik.de", "process.vogel.de", "konstruktionspraxis.vogel.de",
  // Job Boards & Classifieds
  "indeed.com", "indeed.de", "stepstone.de", "monster.de", "monster.com", "jobware.de",
  "kimeta.de", "jooble.org", "kleinanzeigen.de", "ebay-kleinanzeigen.de",
  // Logistics / Freight giants (not product buyers)
  "dhl.com", "dhl.de", "ups.com", "fedex.com", "maersk.com", "kuehne-nagel.com",
  "dbschenker.com", "dsv.com", "expeditors.com", "flexport.com",
  // Standards bodies / Gov / Maps
  "iso.org", "din.de", "beuth.de", "astm.org", "asme.org", "api.org", "europa.eu",
  "openstreetmap.org", "maps.google.com",
]);

export function isNoiseDomain(rootDomain: string, extraBlacklist: string[] = []): boolean {
  const low = rootDomain.toLowerCase();
  if (STATIC_NOISE_DOMAINS.has(low)) return true;
  if (/\.(gov|edu|mil)(\.[a-z]{2})?$/i.test(low)) return true;
  if (/^(gov|edu)\./i.test(low)) return true;
  for (const b of extraBlacklist) {
    const clean = b.trim().toLowerCase();
    if (!clean) continue;
    if (clean.includes(".") && (low === clean || low.endsWith(`.${clean}`))) return true;
  }
  return false;
}

/**
 * Deterministic Domain Normalization + Blacklist Filtering + Multi-Source RRF Fusion Ranking (k=60)
 * Formula: RRF(d) = sum_q (1 / (60 + rank_q(d)))
 */
export function normalizeAndRankCandidates(params: {
  hits: RawSearchHit[];
  targetCount: number;
  extraBlacklist?: string[];
  k?: number;
}): CandidateDomain[] {
  const k = params.k ?? 60;
  const byDomain = new Map<
    string,
    {
      rootDomain: string;
      sampleUrl: string;
      titles: Set<string>;
      snippets: Set<string>;
      providers: Set<string>;
      slots: Set<string>;
      slotBestRank: Map<string, number>;
    }
  >();

  for (const hit of params.hits) {
    const rootDomain = normalizeRootDomain(hit.url);
    if (!rootDomain) continue;
    if (isNoiseDomain(rootDomain, params.extraBlacklist)) continue;

    let acc = byDomain.get(rootDomain);
    if (!acc) {
      acc = {
        rootDomain,
        sampleUrl: hit.url,
        titles: new Set(),
        snippets: new Set(),
        providers: new Set(),
        slots: new Set(),
        slotBestRank: new Map(),
      };
      byDomain.set(rootDomain, acc);
    }
    if (hit.title) acc.titles.add(hit.title.trim());
    if (hit.snippet) acc.snippets.add(hit.snippet.trim());
    acc.providers.add(hit.provider);
    acc.slots.add(hit.slotId);

    const slotKey = `${hit.provider}::${hit.slotId}`;
    const prevRank = acc.slotBestRank.get(slotKey);
    if (prevRank === undefined || hit.rank < prevRank) {
      acc.slotBestRank.set(slotKey, hit.rank);
    }
  }

  const ranked: CandidateDomain[] = [];
  for (const acc of byDomain.values()) {
    let rrfScore = 0;
    for (const rank of acc.slotBestRank.values()) {
      rrfScore += 1 / (k + Math.max(1, rank));
    }
    // Slight tie-break boost for domains corroborated across both web and map/multi-slot
    const multiSourceBonus = acc.slots.size > 1 ? 0.002 * (acc.slots.size - 1) : 0;
    ranked.push({
      rootDomain: acc.rootDomain,
      sampleUrl: acc.sampleUrl,
      titles: Array.from(acc.titles).slice(0, 5),
      snippets: Array.from(acc.snippets).slice(0, 5),
      providers: Array.from(acc.providers),
      slots: Array.from(acc.slots),
      rrfScore: Number((rrfScore + multiSourceBonus).toFixed(6)),
    });
  }

  return ranked
    .sort((a, b) => b.rrfScore - a.rrfScore || a.rootDomain.localeCompare(b.rootDomain))
    .slice(0, params.targetCount);
}

export interface SearchRouterOptions {
  cache: ThreeTierCacheService;
  providers: ProviderService;
  routingMode: HunterRoutingMode;
  bypassCache?: boolean;
  customExecutor?: CustomSearchExecutor;
  fetchFn?: typeof fetch;
  onToolEvent?: (ev: {
    phase: "call" | "result";
    tool: string;
    argsBrief?: string;
    status?: "ok" | "error";
    latencyMs?: number;
    cacheHit?: boolean;
    costUsd?: number;
    resultBrief?: string;
  }) => void;
}

export interface SearchDiscoveryResult {
  rawHitCount: number;
  candidates: CandidateDomain[];
  cachedEliminated: Array<{ rootDomain: string; verdict: string; reason: string }>;
  cachedQualified: Array<{ rootDomain: string; verdict: string; reason: string }>;
  searchCacheHits: number;
  scannedCacheHits: number;
  totalCostUsd: number;
  round2Triggered: boolean;
}

/**
 * Multi-Source Search Router (PDF #2 WDWNFAXK §2.2 & Table 4)
 * - Tier 1 Free/OSS: SearXNG (self-hosted JSON), DuckDuckGo HTML Lite (<=1 QPS), DeepSeek Web Search, OSM Overpass/Nominatim
 * - Tier 2 Free-Tier/Commercial: Tavily, Serper (Web + Places), Exa, TinySearch, Brave
 * - Step 0 7-day Search Cache & 30-day Global Scanned Domains Ledger check
 */
export class MultiSourceSearchRouter {
  private readonly fetchImpl: typeof fetch;
  private lastDdgCallMs = 0;
  private lastOsmCallMs = 0;
  private lastWikiCallMs = 0;

  constructor(private readonly options: SearchRouterOptions) {
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  async discoverCandidates(params: {
    queryPack: QueryPack;
    targetCount: number;
    icp: IcpProfile;
    seedDomains?: string[];
    signal?: AbortSignal;
  }): Promise<SearchDiscoveryResult> {
    const allHits: RawSearchHit[] = [];
    let searchCacheHits = 0;
    let totalCostUsd = 0;

    // Optional seedDomains shortcut (useful for targeted imports or deterministic tests)
    if (params.seedDomains && params.seedDomains.length > 0) {
      params.seedDomains.forEach((raw, idx) => {
        const root = normalizeRootDomain(raw);
        if (root) {
          allHits.push({
            title: root,
            url: raw.includes("://") ? raw : `https://${root}`,
            snippet: `Seed candidate domain (${params.queryPack.categoryInput})`,
            provider: "seed",
            slotId: "seed",
            rank: idx + 1,
          });
        }
      });
    } else {
      const perSlotMax = Math.max(25, Math.ceil((params.targetCount * 2.2) / Math.max(1, params.queryPack.slots.length)));

      // Execute Round 1 slots
      for (const slot of params.queryPack.slots) {
        if (params.signal?.aborted) break;
        const res = await this.executeSlot(slot, perSlotMax, params.signal);
        allHits.push(...res.hits);
        if (res.cacheHit) searchCacheHits += 1;
        totalCostUsd += res.costUsd;
      }
    }

    const extraBlacklist = params.icp.scoringAndRules.excludeKeywords;
    const rankPoolSize = Math.max(Math.ceil(params.targetCount * 1.45), 140);
    let ranked = normalizeAndRankCandidates({
      hits: allHits,
      targetCount: rankPoolSize,
      extraBlacklist,
    });

    // Adaptive Round 2 expansion if round-1 yielded fewer than targetCount unique domains
    let round2Triggered = false;
    if (
      (!params.seedDomains || params.seedDomains.length === 0) &&
      ranked.length < params.targetCount &&
      !params.signal?.aborted
    ) {
      const round2Slot = buildAdaptiveRound2Query({
        queryPack: params.queryPack,
        observedTitles: ranked.flatMap((c) => c.titles),
        icp: params.icp,
      });
      if (round2Slot) {
        round2Triggered = true;
        const needCount = Math.max(45, params.targetCount - ranked.length + 30);
        const res2 = await this.executeSlot(round2Slot, needCount, params.signal);
        allHits.push(...res2.hits);
        if (res2.cacheHit) searchCacheHits += 1;
        totalCostUsd += res2.costUsd;
        ranked = normalizeAndRankCandidates({
          hits: allHits,
          targetCount: rankPoolSize,
          extraBlacklist,
        });
      }
    }

    // Step 0 Scanned Domains Ledger check (30d anti-collision)
    const activeCandidates: CandidateDomain[] = [];
    const cachedEliminated: SearchDiscoveryResult["cachedEliminated"] = [];
    const cachedQualified: SearchDiscoveryResult["cachedQualified"] = [];
    let scannedCacheHits = 0;

    for (const cand of ranked) {
      if (!this.options.bypassCache) {
        const scanned = await this.options.cache.checkScannedDomain(cand.rootDomain);
        if (scanned) {
          scannedCacheHits += 1;
          cand.cachedVerdict = scanned.verdict;
          if (scanned.verdict === "qualified_buyer") {
            cachedQualified.push({
              rootDomain: cand.rootDomain,
              verdict: scanned.verdict,
              reason: scanned.reason,
            });
            activeCandidates.push(cand);
          } else {
            cachedEliminated.push({
              rootDomain: cand.rootDomain,
              verdict: scanned.verdict,
              reason: scanned.reason || `30天已扫台账命中 (${scanned.verdict})`,
            });
          }
          continue;
        }
      }
      activeCandidates.push(cand);
      if (activeCandidates.length >= params.targetCount) break;
    }

    return {
      rawHitCount: allHits.length,
      candidates: activeCandidates.slice(0, params.targetCount),
      cachedEliminated,
      cachedQualified,
      searchCacheHits,
      scannedCacheHits,
      totalCostUsd: Number(totalCostUsd.toFixed(5)),
      round2Triggered,
    };
  }

  private async executeSlot(
    slot: QueryPackSlot,
    maxResults: number,
    signal?: AbortSignal,
  ): Promise<{ hits: RawSearchHit[]; cacheHit: boolean; costUsd: number }> {
    const startedAt = Date.now();
    const toolName = slot.channel === "map" ? "map_search" : "web_search";
    const cacheProviderKey = `${this.options.routingMode}:${slot.channel}`;

    this.options.onToolEvent?.({
      phase: "call",
      tool: toolName,
      argsBrief: `[${slot.slotId}/${slot.language}] ${slot.query.slice(0, 120)}`,
    });

    // Check 7-day search cache first
    if (!this.options.bypassCache) {
      const cached = await this.options.cache.getSearch(cacheProviderKey, slot.query);
      if (cached && cached.results.length > 0) {
        const hits: RawSearchHit[] = cached.results.map((r, i) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
          provider: `cache:${cached.provider}`,
          slotId: slot.slotId,
          rank: i + 1,
        }));
        this.options.onToolEvent?.({
          phase: "result",
          tool: toolName,
          status: "ok",
          latencyMs: Date.now() - startedAt,
          cacheHit: true,
          costUsd: 0,
          resultBrief: `命中 7d 搜索缓存，返回 ${hits.length} 条结果 ($0)`,
        });
        return { hits, cacheHit: true, costUsd: 0 };
      }
    }

    // Custom test/injected executor takes precedence
    if (this.options.customExecutor) {
      try {
        const res = await this.options.customExecutor({ slot, maxResults, signal });
        const hits: RawSearchHit[] = res.hits.map((h, i) => ({
          title: h.title,
          url: h.url,
          snippet: h.snippet,
          provider: res.provider,
          slotId: slot.slotId,
          rank: i + 1,
        }));
        if (hits.length > 0) {
          await this.options.cache.setSearch(
            cacheProviderKey,
            slot.query,
            hits.map((h) => ({
              title: h.title,
              url: h.url,
              snippet: h.snippet,
              domain: normalizeRootDomain(h.url) ?? undefined,
            })),
          );
        }
        const cost = res.costUsd ?? 0;
        this.options.onToolEvent?.({
          phase: "result",
          tool: toolName,
          status: "ok",
          latencyMs: Date.now() - startedAt,
          cacheHit: false,
          costUsd: cost,
          resultBrief: `${res.provider} 返回 ${hits.length} 条结果`,
        });
        return { hits, cacheHit: false, costUsd: cost };
      } catch (err) {
        this.options.onToolEvent?.({
          phase: "result",
          tool: toolName,
          status: "error",
          latencyMs: Date.now() - startedAt,
          cacheHit: false,
          costUsd: 0,
          resultBrief: (err as Error).message,
        });
        return { hits: [], cacheHit: false, costUsd: 0 };
      }
    }

    // Production provider chain according to routingMode
    const chain = await this.resolveProviderChain(slot.channel);
    let finalHits: RawSearchHit[] = [];
    const usedProviders: string[] = [];
    let costUsd = 0;

    for (const candidate of chain) {
      if (signal?.aborted) break;
      try {
        const out = await this.callProvider(candidate, slot, maxResults, signal);
        if (out.hits.length > 0) {
          const offset = finalHits.length;
          finalHits.push(
            ...out.hits.map((h, i) => ({
              ...h,
              provider: candidate.label,
              slotId: slot.slotId,
              rank: offset + i + 1,
            })),
          );
          usedProviders.push(candidate.label);
          costUsd += out.costUsd;
          if (finalHits.length >= maxResults) {
            break;
          }
        }
      } catch {
        // Failover to next provider in chain
      }
    }
    const usedProvider = usedProviders.join("+") || "none";

    if (finalHits.length > 0) {
      await this.options.cache.setSearch(
        cacheProviderKey,
        slot.query,
        finalHits.map((h) => ({
          title: h.title,
          url: h.url,
          snippet: h.snippet,
          domain: normalizeRootDomain(h.url) ?? undefined,
        })),
      );
    }

    this.options.onToolEvent?.({
      phase: "result",
      tool: toolName,
      status: finalHits.length > 0 ? "ok" : "error",
      latencyMs: Date.now() - startedAt,
      cacheHit: false,
      costUsd,
      resultBrief:
        finalHits.length > 0
          ? `${usedProvider} 返回 ${finalHits.length} 条结果`
          : "当前搜索源均未返回结果（可配置 SearXNG/Tavily/Serper）",
    });

    return { hits: finalHits, cacheHit: false, costUsd };
  }

  private async resolveProviderChain(
    channel: "web" | "map",
  ): Promise<Array<{ kind: string; label: string; baseUrl?: string; apiKey?: string }>> {
    const config = await this.options.providers.getRawConfig();
    const configured: Array<{ kind: string; label: string; baseUrl?: string; apiKey?: string; priority: number }> = [];

    for (const slot of config.searchSlots.filter((s) => s.enabled)) {
      const apiKey = (await this.options.providers.vault.getSecret(slot.secretRef)) ?? undefined;
      configured.push({
        kind: slot.kind,
        label: slot.kind,
        baseUrl: slot.baseUrl,
        apiKey,
        priority: slot.priority,
      });
    }
    configured.sort((a, b) => a.priority - b.priority);

    const freeTier: Array<{ kind: string; label: string; baseUrl?: string; apiKey?: string }> = [];
    const commercialTier: Array<{ kind: string; label: string; baseUrl?: string; apiKey?: string }> = [];

    // Env / configured SearXNG
    const searxUrl =
      configured.find((c) => c.kind === "searxng")?.baseUrl || process.env.SEARXNG_URL;
    if (searxUrl) {
      freeTier.push({ kind: "searxng", label: "searxng", baseUrl: searxUrl });
    }

    if (channel === "map") {
      // OSM Nominatim / Overpass is zero-key free map source
      freeTier.push({ kind: "osm_overpass", label: "osm_nominatim" });
    }

    // DuckDuckGo HTML Lite (zero-key cold-start)
    freeTier.push({ kind: "duckduckgo", label: "duckduckgo_lite" });

    // Zero-key Open Data Fallbacks (OSM Nominatim + Wikipedia/Wikidata P856 Official Sites)
    if (channel !== "map") {
      freeTier.push({ kind: "osm_overpass", label: "osm_nominatim" });
    }
    freeTier.push({ kind: "wikidata_enterprise", label: "wikidata_enterprise" });

    // Commercial / free-tier API key providers (from vault or env)
    const addCommercial = (kind: string, envKey?: string, baseUrl?: string) => {
      const fromVault = configured.find((c) => c.kind === kind);
      const apiKey = fromVault?.apiKey || (envKey ? process.env[envKey] : undefined);
      if (apiKey) {
        commercialTier.push({
          kind,
          label: kind,
          baseUrl: fromVault?.baseUrl ?? baseUrl,
          apiKey,
        });
      }
    };

    addCommercial("serper", "SERPER_API_KEY");
    addCommercial("tavily", "TAVILY_API_KEY");
    addCommercial("tinyfish_search", "TINYFISH_API_KEY");
    addCommercial("exa", "EXA_API_KEY");
    addCommercial("brave", "BRAVE_API_KEY");

    return this.options.routingMode === "commercial_fast"
      ? [...commercialTier, ...freeTier]
      : [...freeTier, ...commercialTier];
  }

  private async callProvider(
    provider: { kind: string; label: string; baseUrl?: string; apiKey?: string },
    slot: QueryPackSlot,
    maxResults: number,
    signal?: AbortSignal,
  ): Promise<{ hits: Array<{ title: string; url: string; snippet: string }>; costUsd: number }> {
    const controller = new AbortController();
    const timeoutMs =
      provider.kind === "osm_overpass" || provider.kind === "wikidata_enterprise" ? 16_000 : 8_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onParent = () => controller.abort();
    signal?.addEventListener("abort", onParent, { once: true });

    try {
      if (provider.kind === "searxng" && provider.baseUrl) {
        const url = new URL("/search", provider.baseUrl);
        url.searchParams.set("q", slot.query);
        url.searchParams.set("format", "json");
        url.searchParams.set("language", slot.language);
        const res = await this.fetchImpl(url.toString(), { signal: controller.signal });
        if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
        const data = (await res.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        const hits = (data.results ?? [])
          .filter((r) => typeof r.url === "string" && r.url.startsWith("http"))
          .slice(0, maxResults)
          .map((r) => ({
            title: r.title ?? "",
            url: r.url!,
            snippet: r.content ?? "",
          }));
        return { hits, costUsd: 0 };
      }

      if (provider.kind === "duckduckgo") {
        // Rate limit <= 1 QPS per WDWNFAXK Table 4
        const elapsed = Date.now() - this.lastDdgCallMs;
        if (elapsed < 1050) {
          await new Promise((r) => setTimeout(r, 1050 - elapsed));
        }
        this.lastDdgCallMs = Date.now();

        const body = new URLSearchParams({ q: slot.query, kl: mapDdgRegion(slot.language) });
        const res = await this.fetchImpl("https://html.duckduckgo.com/html/", {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "user-agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          },
          body: body.toString(),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`DDG HTTP ${res.status}`);
        const html = await res.text();
        const hits = parseDuckDuckGoHtml(html).slice(0, maxResults);
        return { hits, costUsd: 0 };
      }

      if (provider.kind === "osm_overpass") {
        // Clean native terms for Nominatim (strip boolean operators & -site: filters)
        const cc = mapLangToCountryCodes(slot.language, slot.regionHint);
        const rawTerms =
          slot.nativeTerms.length > 0
            ? slot.nativeTerms.slice(0, 3)
            : [cleanQueryForOpenApi(slot.query)];
        const hits: Array<{ title: string; url: string; snippet: string }> = [];
        const seenHost = new Set<string>();

        for (const term of rawTerms) {
          if (signal?.aborted) break;
          const elapsed = Date.now() - this.lastOsmCallMs;
          if (elapsed < 1080) {
            await new Promise((r) => setTimeout(r, 1080 - elapsed));
          }
          this.lastOsmCallMs = Date.now();

          const url = new URL("https://nominatim.openstreetmap.org/search");
          url.searchParams.set("q", term);
          url.searchParams.set("format", "jsonv2");
          url.searchParams.set("extratags", "1");
          url.searchParams.set("limit", String(Math.min(40, maxResults)));
          if (cc) url.searchParams.set("countrycodes", cc);

          const res = await this.fetchImpl(url.toString(), {
            headers: { "user-agent": "FTA-Hunter-Engine/1.0 (+https://tradepilot.local)" },
            signal: controller.signal,
          });
          if (!res.ok) continue;
          const rows = (await res.json()) as Array<{
            display_name?: string;
            extratags?: { website?: string; "contact:website"?: string };
          }>;
          for (const row of rows) {
            const site = row.extratags?.website || row.extratags?.["contact:website"];
            if (site && /^https?:\/\//i.test(site)) {
              const host = normalizeRootDomain(site);
              if (host && !seenHost.has(host)) {
                seenHost.add(host);
                hits.push({
                  title: row.display_name?.split(",")[0] ?? site,
                  url: site,
                  snippet: row.display_name ?? "",
                });
              }
            }
          }
          if (hits.length >= maxResults) break;
        }
        return { hits: hits.slice(0, maxResults), costUsd: 0 };
      }

      if (provider.kind === "wikidata_enterprise") {
        const wikiLang = ["de", "fr", "nl", "it", "es", "ja"].includes(slot.language)
          ? slot.language
          : "en";
        const searchTerms =
          slot.nativeTerms.length > 0
            ? slot.nativeTerms.slice(0, 5)
            : [cleanQueryForOpenApi(slot.query)];
        const titles = new Set<string>();
        const srLimit = maxResults > 35 ? 30 : 20;

        for (const term of searchTerms) {
          if (signal?.aborted) break;
          const elapsed = Date.now() - this.lastWikiCallMs;
          if (elapsed < 300) {
            await new Promise((r) => setTimeout(r, 300 - elapsed));
          }
          this.lastWikiCallMs = Date.now();
          const searchUrl = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(term)}&format=json&srlimit=${srLimit}`;
          const sr = await this.fetchImpl(searchUrl, {
            headers: { "user-agent": "FTA-Hunter-Engine/1.0 (https://tradepilot.local)" },
            signal: controller.signal,
          });
          if (!sr.ok) continue;
          const sj = (await sr.json()) as {
            query?: { search?: Array<{ title?: string }> };
          };
          for (const row of sj.query?.search ?? []) {
            if (row.title) titles.add(row.title);
          }
        }

        const titleArr = Array.from(titles).slice(0, maxResults > 35 ? 90 : 45);
        if (titleArr.length === 0) return { hits: [], costUsd: 0 };

        const qidSet = new Set<string>();
        for (let i = 0; i < titleArr.length; i += 45) {
          const chunk = titleArr.slice(i, i + 45);
          const ppUrl = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(chunk.join("|"))}&prop=pageprops&ppprop=wikibase_item&format=json`;
          const ppr = await this.fetchImpl(ppUrl, {
            headers: { "user-agent": "FTA-Hunter-Engine/1.0 (https://tradepilot.local)" },
            signal: controller.signal,
          });
          if (!ppr.ok) continue;
          const ppj = (await ppr.json()) as {
            query?: { pages?: Record<string, { pageprops?: { wikibase_item?: string } }> };
          };
          for (const p of Object.values(ppj.query?.pages ?? {})) {
            const q = p.pageprops?.wikibase_item;
            if (q) qidSet.add(q);
          }
        }
        const qids = Array.from(qidSet).slice(0, maxResults > 35 ? 90 : 45);
        if (qids.length === 0) return { hits: [], costUsd: 0 };

        const GEO_PLACE_QIDS = new Set([
          "Q515", "Q3957", "Q532", "Q262166", "Q42744322", "Q106658",
          "Q1221156", "Q486972", "Q6256", "Q3624078", "Q1549591", "Q253019",
          "Q15284", "Q22865", "Q484170", "Q747074",
        ]);
        const hits: Array<{ title: string; url: string; snippet: string }> = [];
        for (let i = 0; i < qids.length; i += 45) {
          const qChunk = qids.slice(i, i + 45);
          const wdUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qChunk.join("|")}&props=labels|descriptions|claims&languages=${wikiLang}|en&format=json`;
          const wdr = await this.fetchImpl(wdUrl, {
            headers: { "user-agent": "FTA-Hunter-Engine/1.0 (https://tradepilot.local)" },
            signal: controller.signal,
          });
          if (!wdr.ok) continue;
          const wdj = (await wdr.json()) as {
            entities?: Record<
              string,
              {
                labels?: Record<string, { value?: string }>;
                descriptions?: Record<string, { value?: string }>;
                claims?: {
                  P31?: Array<{ mainsnak?: { datavalue?: { value?: { id?: string } } } }>;
                  P856?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
                };
              }
            >;
          };

          for (const ent of Object.values(wdj.entities ?? {})) {
            const p31s = (ent.claims?.P31 ?? [])
              .map((c) => c.mainsnak?.datavalue?.value?.id)
              .filter((x): x is string => Boolean(x));
            if (p31s.some((id) => GEO_PLACE_QIDS.has(id))) continue;
            const site = ent.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
            if (!site || !/^https?:\/\//i.test(site)) continue;
            const label =
              ent.labels?.[wikiLang]?.value || ent.labels?.en?.value || site;
            const desc =
              ent.descriptions?.[wikiLang]?.value || ent.descriptions?.en?.value || "";
            hits.push({ title: label, url: site, snippet: desc });
          }
        }
        return { hits: hits.slice(0, maxResults), costUsd: 0 };
      }

      if (provider.kind === "serper" && provider.apiKey) {
        const endpoint =
          slot.channel === "map"
            ? "https://google.serper.dev/places"
            : "https://google.serper.dev/search";
        const res = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": provider.apiKey,
          },
          body: JSON.stringify({
            q: slot.query,
            num: Math.min(30, maxResults),
            hl: slot.language,
          }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
        const data = (await res.json()) as {
          organic?: Array<{ title?: string; link?: string; snippet?: string }>;
          places?: Array<{ title?: string; website?: string; address?: string }>;
        };
        const hits =
          slot.channel === "map"
            ? (data.places ?? [])
                .filter((p) => p.website)
                .map((p) => ({ title: p.title ?? "", url: p.website!, snippet: p.address ?? "" }))
            : (data.organic ?? [])
                .filter((o) => o.link)
                .map((o) => ({ title: o.title ?? "", url: o.link!, snippet: o.snippet ?? "" }));
        return { hits: hits.slice(0, maxResults), costUsd: 0.001 };
      }

      if (provider.kind === "tavily" && provider.apiKey) {
        const res = await this.fetchImpl("https://api.tavily.com/search", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            api_key: provider.apiKey,
            query: slot.query,
            max_results: Math.min(20, maxResults),
            search_depth: "basic",
          }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
        const data = (await res.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        const hits = (data.results ?? [])
          .filter((r) => r.url)
          .map((r) => ({ title: r.title ?? "", url: r.url!, snippet: r.content ?? "" }));
        return { hits, costUsd: 0.001 };
      }

      if (provider.kind === "tinyfish_search" && provider.apiKey) {
        const endpoint = provider.baseUrl || "https://api.tinyfish.io/v1/search";
        const res = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify({ query: slot.query, limit: maxResults, language: slot.language }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`TinySearch HTTP ${res.status}`);
        const data = (await res.json()) as {
          results?: Array<{ title?: string; url?: string; snippet?: string }>;
        };
        const hits = (data.results ?? [])
          .filter((r) => r.url)
          .map((r) => ({ title: r.title ?? "", url: r.url!, snippet: r.snippet ?? "" }));
        return { hits, costUsd: 0.001 };
      }

      if (provider.kind === "brave" && provider.apiKey) {
        const url = new URL("https://api.search.brave.com/res/v1/web/search");
        url.searchParams.set("q", slot.query);
        url.searchParams.set("count", String(Math.min(20, maxResults)));
        const res = await this.fetchImpl(url.toString(), {
          headers: { "x-subscription-token": provider.apiKey, accept: "application/json" },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
        const data = (await res.json()) as {
          web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
        };
        const hits = (data.web?.results ?? [])
          .filter((r) => r.url)
          .map((r) => ({ title: r.title ?? "", url: r.url!, snippet: r.description ?? "" }));
        return { hits, costUsd: 0.001 };
      }

      return { hits: [], costUsd: 0 };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParent);
    }
  }
}

function mapLangToCountryCodes(lang: string, regionHint?: string): string {
  const hint = (regionHint ?? "").toLowerCase();
  if (/deutschland|bayern|nrw|baden|nordrhein/i.test(hint)) return "de,at,ch";
  if (/france|rhône|paris/i.test(hint)) return "fr";
  if (/nederland|rotterdam/i.test(hint)) return "nl";
  if (/italia|lombardia/i.test(hint)) return "it";
  if (/españa|madrid|cataluña/i.test(hint)) return "es";
  switch (lang) {
    case "de":
      return "de,at,ch";
    case "fr":
      return "fr,be,ch";
    case "nl":
      return "nl,be";
    case "it":
      return "it";
    case "es":
      return "es,mx";
    case "ja":
      return "jp";
    default:
      return "";
  }
}

function cleanQueryForOpenApi(raw: string): string {
  return raw
    .replace(/-site:\S+/gi, " ")
    .replace(/-[a-z0-9_-]+/gi, " ")
    .replace(/\b(OR|AND)\b/g, " ")
    .replace(/[()"']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 3)
    .join(" ");
}

function mapDdgRegion(lang: string): string {
  switch (lang) {
    case "de":
      return "de-de";
    case "fr":
      return "fr-fr";
    case "nl":
      return "nl-nl";
    case "it":
      return "it-it";
    case "es":
      return "es-es";
    case "ja":
      return "jp-jp";
    default:
      return "wt-wt";
  }
}

export function parseDuckDuckGoHtml(html: string): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;

  const snippets: string[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = snippetRegex.exec(html)) !== null) {
    snippets.push(stripHtml(sm[1] ?? ""));
  }

  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = linkRegex.exec(html)) !== null) {
    let href = decodeBasicEntities(m[1] ?? "");
    // DDG wraps links in //duckduckgo.com/l/?uddg=<encoded>
    if (href.includes("uddg=")) {
      try {
        const u = new URL(href.startsWith("//") ? `https:${href}` : href);
        const target = u.searchParams.get("uddg");
        if (target) href = target;
      } catch {
        // keep original
      }
    }
    if (/^https?:\/\//i.test(href)) {
      results.push({
        title: stripHtml(m[2] ?? ""),
        url: href,
        snippet: snippets[idx] ?? "",
      });
    }
    idx += 1;
  }
  return results;
}

function stripHtml(s: string): string {
  return decodeBasicEntities(s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}
