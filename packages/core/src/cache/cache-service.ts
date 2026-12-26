import fs from "node:fs/promises";
import path from "node:path";
import {
  MxCacheEntrySchema,
  PageCacheMetaSchema,
  RegistryCacheEntrySchema,
  ScannedDomainEntrySchema,
  SearchCacheEntrySchema,
  normalizeRootDomain,
  type MxCacheEntry,
  type PageCacheMeta,
  type RegistryCacheEntry,
  type ScannedDomainEntry,
  type ScannedDomainVerdict,
  type SearchCacheEntry,
} from "@fta/shared";
import {
  appendJsonl,
  atomicWriteJson,
  atomicWriteText,
  ensureDir,
  readJsonFile,
  readJsonl,
  sha256Hex,
} from "../storage/fs-utils.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CacheStats {
  searchEntries: number;
  pageEntries: number;
  registryEntries: number;
  mxEntries: number;
  scannedDomainsCount: number;
  sessionHits: {
    search: number;
    pages: number;
    registry: number;
    mx: number;
    scannedDomains: number;
  };
  estimatedSavedUsd: number;
}

/**
 * 3-Tier Cache + Global Scanned Domains Ledger (PDF #1 Sec 5.2)
 * - Search cache: 7 days (cache/search/<sha256>.json)
 * - Page Markdown cache: 14 days (cache/pages/<sha256>.md + .meta.json)
 * - Registry & MX cache: 30 days (cache/registry/ & cache/mx/)
 * - Scanned domains ledger: 30 days (cache/scanned-domains.jsonl)
 */
export class ThreeTierCacheService {
  private readonly cacheRoot: string;
  private readonly searchDir: string;
  private readonly pagesDir: string;
  private readonly registryDir: string;
  private readonly mxDir: string;
  private readonly ledgerPath: string;
  private scannedMap = new Map<string, ScannedDomainEntry>();
  private scannedLoaded = false;

  private readonly hits = {
    search: 0,
    pages: 0,
    registry: 0,
    mx: 0,
    scannedDomains: 0,
  };

  constructor(dataDir: string) {
    this.cacheRoot = path.join(dataDir, "cache");
    this.searchDir = path.join(this.cacheRoot, "search");
    this.pagesDir = path.join(this.cacheRoot, "pages");
    this.registryDir = path.join(this.cacheRoot, "registry");
    this.mxDir = path.join(this.cacheRoot, "mx");
    this.ledgerPath = path.join(this.cacheRoot, "scanned-domains.jsonl");
  }

  private isExpired(expiresAt: string, nowMs = Date.now()): boolean {
    return Date.parse(expiresAt) <= nowMs;
  }

  // ---- Tier 1: Search Cache (TTL 7 days) ----
  async getSearch(provider: string, query: string): Promise<SearchCacheEntry | null> {
    const key = sha256Hex(`${provider.toLowerCase()}::${query.trim().toLowerCase()}`);
    const filePath = path.join(this.searchDir, `${key}.json`);
    const entry = await readJsonFile(filePath, SearchCacheEntrySchema);
    if (!entry || this.isExpired(entry.expiresAt)) return null;
    this.hits.search += 1;
    return entry;
  }

  async setSearch(
    provider: string,
    query: string,
    results: SearchCacheEntry["results"],
    ttlDays = 7,
  ): Promise<SearchCacheEntry> {
    await ensureDir(this.searchDir);
    const key = sha256Hex(`${provider.toLowerCase()}::${query.trim().toLowerCase()}`);
    const now = Date.now();
    const entry: SearchCacheEntry = SearchCacheEntrySchema.parse({
      key,
      provider,
      query,
      results,
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlDays * DAY_MS).toISOString(),
    });
    await atomicWriteJson(path.join(this.searchDir, `${key}.json`), entry);
    return entry;
  }

  // ---- Tier 2: Page Markdown Cache (TTL 14 days) ----
  async getPage(url: string): Promise<{ meta: PageCacheMeta; markdown: string } | null> {
    const key = sha256Hex(url.trim());
    const metaPath = path.join(this.pagesDir, `${key}.meta.json`);
    const meta = await readJsonFile(metaPath, PageCacheMetaSchema);
    if (!meta || this.isExpired(meta.expiresAt)) return null;
    try {
      const markdown = await fs.readFile(path.join(this.pagesDir, `${key}.md`), "utf8");
      this.hits.pages += 1;
      return { meta, markdown };
    } catch {
      return null;
    }
  }

  async setPage(
    url: string,
    markdown: string,
    options: { provider: string; title?: string; rootDomain?: string; ttlDays?: number },
  ): Promise<PageCacheMeta> {
    await ensureDir(this.pagesDir);
    const key = sha256Hex(url.trim());
    const now = Date.now();
    const mdFilename = `${key}.md`;
    await atomicWriteText(path.join(this.pagesDir, mdFilename), markdown);
    const meta = PageCacheMetaSchema.parse({
      key,
      url,
      rootDomain: options.rootDomain ?? normalizeRootDomain(url) ?? "unknown",
      provider: options.provider,
      title: options.title ?? "",
      markdownPath: path.join("cache", "pages", mdFilename),
      contentSha256: sha256Hex(markdown),
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + (options.ttlDays ?? 14) * DAY_MS).toISOString(),
    });
    await atomicWriteJson(path.join(this.pagesDir, `${key}.meta.json`), meta);
    return meta;
  }

  // ---- Tier 3a: Official Registry Cache (TTL 30 days) ----
  async getRegistry(source: string, lookupQuery: string): Promise<RegistryCacheEntry | null> {
    const key = sha256Hex(`${source.toLowerCase()}::${lookupQuery.trim().toLowerCase()}`);
    const entry = await readJsonFile(path.join(this.registryDir, `${key}.json`), RegistryCacheEntrySchema);
    if (!entry || this.isExpired(entry.expiresAt)) return null;
    this.hits.registry += 1;
    return entry;
  }

  async setRegistry(source: string, lookupQuery: string, data: unknown, ttlDays = 30): Promise<RegistryCacheEntry> {
    await ensureDir(this.registryDir);
    const key = sha256Hex(`${source.toLowerCase()}::${lookupQuery.trim().toLowerCase()}`);
    const now = Date.now();
    const entry = RegistryCacheEntrySchema.parse({
      key,
      source,
      lookupQuery,
      data,
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlDays * DAY_MS).toISOString(),
    });
    await atomicWriteJson(path.join(this.registryDir, `${key}.json`), entry);
    return entry;
  }

  // ---- Tier 3b: MX / Verifier Cache (TTL 30 days) ----
  async getMx(domainOrUrl: string): Promise<MxCacheEntry | null> {
    const root = normalizeRootDomain(domainOrUrl);
    if (!root) return null;
    const entry = await readJsonFile(path.join(this.mxDir, `${root}.json`), MxCacheEntrySchema);
    if (!entry || this.isExpired(entry.expiresAt)) return null;
    this.hits.mx += 1;
    return entry;
  }

  async setMx(
    domainOrUrl: string,
    payload: Omit<MxCacheEntry, "domain" | "cachedAt" | "expiresAt">,
    ttlDays = 30,
  ): Promise<MxCacheEntry> {
    const root = normalizeRootDomain(domainOrUrl);
    if (!root) throw new Error(`Invalid domain for MX cache: ${domainOrUrl}`);
    await ensureDir(this.mxDir);
    const now = Date.now();
    const entry = MxCacheEntrySchema.parse({
      ...payload,
      domain: root,
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlDays * DAY_MS).toISOString(),
    });
    await atomicWriteJson(path.join(this.mxDir, `${root}.json`), entry);
    return entry;
  }

  // ---- Global Scanned Domains Ledger (TTL 30 days) ----
  private async ensureScannedLoaded(): Promise<void> {
    if (this.scannedLoaded) return;
    const rows = await readJsonl(this.ledgerPath, ScannedDomainEntrySchema);
    this.scannedMap.clear();
    for (const row of rows) {
      this.scannedMap.set(row.rootDomain, row);
    }
    this.scannedLoaded = true;
  }

  async checkScannedDomain(domainOrUrl: string): Promise<ScannedDomainEntry | null> {
    const root = normalizeRootDomain(domainOrUrl);
    if (!root) return null;
    await this.ensureScannedLoaded();
    const entry = this.scannedMap.get(root);
    if (!entry || this.isExpired(entry.expiresAt)) return null;
    this.hits.scannedDomains += 1;
    return entry;
  }

  async recordScannedDomain(
    domainOrUrl: string,
    verdict: ScannedDomainVerdict,
    reason = "",
    source = "A1",
    ttlDays = 30,
  ): Promise<ScannedDomainEntry> {
    const root = normalizeRootDomain(domainOrUrl);
    if (!root) throw new Error(`Invalid domain for scanned ledger: ${domainOrUrl}`);
    await this.ensureScannedLoaded();
    const now = Date.now();
    const entry = ScannedDomainEntrySchema.parse({
      rootDomain: root,
      verdict,
      reason,
      source,
      scannedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlDays * DAY_MS).toISOString(),
    });
    await appendJsonl(this.ledgerPath, entry);
    this.scannedMap.set(root, entry);
    return entry;
  }

  async getStats(): Promise<CacheStats> {
    await this.ensureScannedLoaded();
    const countFiles = async (dir: string, suffix: string): Promise<number> => {
      try {
        const files = await fs.readdir(dir);
        return files.filter((f) => f.endsWith(suffix)).length;
      } catch {
        return 0;
      }
    };

    const [searchEntries, pageEntries, registryEntries, mxEntries] = await Promise.all([
      countFiles(this.searchDir, ".json"),
      countFiles(this.pagesDir, ".meta.json"),
      countFiles(this.registryDir, ".json"),
      countFiles(this.mxDir, ".json"),
    ]);

    const nowMs = Date.now();
    let activeScanned = 0;
    for (const entry of this.scannedMap.values()) {
      if (!this.isExpired(entry.expiresAt, nowMs)) activeScanned += 1;
    }

    // Approximate savings based on PDF #1 cost model ($0.001/search, $0.002/fetch, $0.01/re-scan)
    const estimatedSavedUsd = Number(
      (
        this.hits.search * 0.001 +
        this.hits.pages * 0.002 +
        this.hits.scannedDomains * 0.01 +
        this.hits.mx * 0.0005
      ).toFixed(4),
    );

    return {
      searchEntries,
      pageEntries,
      registryEntries,
      mxEntries,
      scannedDomainsCount: activeScanned,
      sessionHits: { ...this.hits },
      estimatedSavedUsd,
    };
  }
}
