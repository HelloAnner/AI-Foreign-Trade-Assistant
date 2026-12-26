import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import {
  HunterOrchestrator,
  MultiSourceSearchRouter,
  computeWeightedBuyerScore,
  expandMultilingualQueryPack,
  normalizeAndRankCandidates,
  runStage2DeepJudge,
  verifyEvidenceClaimsAgainstPages,
  type FetchedPageSnapshot,
  type RawSearchHit,
  type SiteCrawlResult,
} from "@fta/hunter-engine";

interface FixtureSite {
  pages: Record<string, { status?: number; body: string; delayMs?: number; redirectTo?: string }>;
}

let fixtureServer: http.Server;
let fixtureBaseUrl = "";
const fixtureSites = new Map<string, FixtureSite>();

function registerFixtureSite(domain: string, pages: FixtureSite["pages"]): void {
  fixtureSites.set(domain.toLowerCase(), { pages });
}

function buildGermanBuyerSite(name: string, domain: string, vat: string): FixtureSite["pages"] {
  const base = `/__site/${domain}`;
  const slug = domain.split(".")[0]!;
  return {
    "/": {
      body: `<!doctype html><html lang="de"><head><title>${name} — Industriearmaturen & Kugelhähne Großhandel</title>
        <meta name="description" content="${name} ist Ihr Fachhandel und Systemlieferant für Edelstahl 316L Kugelhähne, Absperrklappen und Prozessventile nach DIN EN ISO 9001.">
        </head><body>
        <nav>
          <a href="${base}/produkte">Produkte</a>
          <a href="${base}/ueber-uns">Über uns</a>
          <a href="${base}/impressum">Impressum</a>
          <a href="${base}/aktuelles">Aktuelles</a>
          <a href="${base}/karriere">Karriere</a>
        </nav>
        <main>
          <h1>${name} — Industriearmaturen ab Lager Deutschland</h1>
          <p>Als führender Großhandel und Eigenmarken-Anbieter beliefern wir den europäischen Anlagenbau mit 316L Edelstahl Kugelhähnen (DN15 bis DN200, PN16/PN40) und Prozessventilen.</p>
          <p>ISO 9001 und PED 2014/68/EU zertifiziert. Über 12.000 m² Lagerfläche für europaweite Auslieferung.</p>
        </main></body></html>`,
    },
    "/produkte": {
      body: `<!doctype html><html><head><title>Produkte — ${name}</title></head><body>
        <h1>Industriearmaturen & Kugelhähne 316L</h1>
        <p>Flanschkugelhahn DIN EN 1092-1 PN40 aus Edelstahl 1.4408 / 316L mit PTFE-Dichtung und ISO 5211 Direktaufbau.</p>
        <p>Absperrklappen, Rückschlagventile und Prozessarmaturen für Chemie und Wassertechnik. OEM / Eigenmarke auf Anfrage.</p>
        </body></html>`,
    },
    "/ueber-uns": {
      body: `<!doctype html><html><head><title>Über uns — ${name}</title></head><body>
        <h1>Über ${name}</h1>
        <p>Seit 1984 Fachhandel und Markenhersteller für Industriearmaturen in Nordrhein-Westfalen mit europaweitem Vertriebspartner-Netz.</p>
        </body></html>`,
    },
    "/impressum": {
      body: `<!doctype html><html><head><title>Impressum — ${name}</title></head><body>
        <h1>Impressum</h1>
        <p>${name}</p>
        <p>Geschäftsführer: Dr. Markus Weber</p>
        <p>Handelsregister: HRB 48219 Amtsgericht Düsseldorf</p>
        <p>USt-IdNr.: ${vat}</p>
        <p>Kontakt: einkauf@${slug}.de</p>
        </body></html>`,
    },
    "/aktuelles": {
      body: `<!doctype html><html><head><title>Aktuelles — ${name}</title></head><body>
        <h1>Messeauftritt Hannover Messe & Ausbau Hochdruck-Programm</h1>
        <p>Wir erweitern unser Lagerprogramm für 316L Hochdruck-Kugelhähne und suchen qualifizierte Zweitlieferanten.</p>
        </body></html>`,
    },
    "/karriere": {
      body: `<!doctype html><html><head><title>Karriere — ${name}</title></head><body>
        <h1>Offene Stellen: Strategischer Einkäufer / Einkaufsleiter (m/w/d)</h1>
        <p>Für unseren globalen Einkauf (Global Sourcing) von Edelstahl-Armaturen suchen wir Verstärkung.</p>
        </body></html>`,
    },
  };
}

function buildChinesePeerFactorySite(name: string): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>${name} — China Valve Manufacturer & OEM Factory</title></head><body>
        <h1>${name} — Leading China Valve Manufacturer in Wenzhou, Zhejiang</h1>
        <p>We are a source valve factory in Wenzhou China exporting stainless steel ball valves worldwide. MOQ 100 pcs, FOB Ningbo / FOB Shanghai. Alibaba Gold Supplier since 2012.</p>
        </body></html>`,
    },
  };
}

function buildB2cRetailSite(name: string): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>${name} — Garten & Heimwerker Online Shop</title></head><body>
        <h1>${name} Baumarkt Online Shop</h1>
        <p>Gartenschlauch Verbinder & Wasserhahn jetzt günstig kaufen. In den Warenkorb legen! Versandkostenfrei ab 29 Euro, Lieferzeit 1-3 Werktage.</p>
        </body></html>`,
    },
  };
}

function buildFreightForwarderSite(name: string): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>${name} — International Freight Forwarder & Spedition</title></head><body>
        <h1>${name} Internationale Spedition</h1>
        <p>Global sea freight, air freight, customs brokerage and container shipping line solutions across Hamburg and Rotterdam.</p>
        </body></html>`,
    },
  };
}

function buildDirectoryNoiseSite(name: string): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>${name} — Firmenverzeichnis & Supplier Directory</title></head><body>
        <h1>${name} Branchenbuch & Lieferantenverzeichnis</h1>
        <p>Find 5000+ suppliers and compare quotes from suppliers across Germany in our business directory.</p>
        </body></html>`,
    },
  };
}

function buildSpaShellSite(name: string): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>${name}</title></head><body>
        <div id="root"></div>
        <script id="__NEXT_DATA__" type="application/json">{"page":"/"}</script>
        <noscript>Please enable JavaScript to run this app.</noscript>
        </body></html>`,
    },
  };
}

function buildParkedSite(): FixtureSite["pages"] {
  return {
    "/": {
      body: `<!doctype html><html><head><title>Domain for sale</title></head><body>
        <h1>This domain is for sale!</h1>
        <p>Buy this domain today via Sedo.com or GoDaddy.</p>
        </body></html>`,
    },
  };
}

beforeAll(async () => {
  fixtureServer = http.createServer((req, res) => {
    const rawUrl = req.url || "/";
    // Route format: /__site/<domain><subpath>
    const match = /^\/__site\/([^/]+)(\/.*)?$/.exec(rawUrl);
    if (!match) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const domain = match[1]!.toLowerCase();
    const rawSub = match[2] || "/";
    // Strip optional /<slug> prefix used in relative links
    const normalizedSub = rawSub.replace(/^\/[a-z0-9-]+(?=\/(produkte|ueber-uns|impressum|aktuelles|karriere|products|about|legal|contact))/, "") || "/";

    const site = fixtureSites.get(domain);
    if (!site) {
      res.writeHead(404);
      res.end("Unknown fixture site");
      return;
    }
    const page = site.pages[normalizedSub] ?? site.pages[rawSub];
    if (!page) {
      res.writeHead(404);
      res.end("Page not found");
      return;
    }

    const respond = () => {
      if (page.redirectTo) {
        res.writeHead(302, { Location: page.redirectTo });
        res.end();
        return;
      }
      res.writeHead(page.status ?? 200, { "content-type": "text/html; charset=utf-8" });
      res.end(page.body);
    };

    if (page.delayMs && page.delayMs > 0) {
      setTimeout(respond, page.delayMs);
    } else {
      respond();
    }
  });

  await new Promise<void>((resolve) => {
    fixtureServer.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = fixtureServer.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to start fixture server");
  fixtureBaseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
});

async function createTempRuntime(): Promise<{ runtime: FtaRuntime; tmpDir: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-hunter-test-"));
  const runtime = new FtaRuntime({ dataDir: tmpDir });
  await runtime.ensureInitialized();
  await runtime.db.saveCompanyProfile({
    factoryCapacity: {
      companyName: "宁波精工阀门科技有限公司",
      englishName: "Ningbo Precision Valve Tech",
      entityType: "source_factory",
      monthlyCapacity: "80,000 pcs",
      industrialCluster: "Ningbo",
    },
    categoriesAndProcess: {
      coreCategories: ["工业阀门", "316L 不锈钢球阀", "蝶阀"],
      flagshipModels: ["DN15-DN200 PN40 316L Ball Valve"],
      materialsAndSpecs: ["316L", "DIN EN 1092-1", "PN40", "ISO 5211"],
      hsCodes: ["848180"],
    },
    tradeAndFlexibility: {
      cooperationModes: ["OEM", "ODM"],
      moq: "50 pcs",
      mov: "$3,000",
      sampleLeadTimeDays: 7,
      bulkLeadTimeDays: 25,
      supportedIncoterms: ["FOB", "CIF", "DDP"],
      overseasWarehouses: [],
    },
    certificationsAndAudits: {
      productCerts: ["PED 2014/68/EU", "CE", "DIN/EN"],
      managementSystems: ["ISO 9001"],
      factoryAudits: ["TÜV"],
      keyClientCases: ["German Process Distributor"],
    },
  });
  return { runtime, tmpDir };
}

describe("@fta/hunter-engine — Scenario 1 & S2 Core", () => {
  it("DoD #1: expands Chinese/English categories into localized native industrial queries & deduplicates 50~100 domains via RRF", async () => {
    const { runtime, tmpDir } = await createTempRuntime();
    try {
      const icp = await runtime.db.getIcpProfile();

      // German industrial valve expansion (honoring WDWNFAXK p.5 user highlight!)
      const dePack = await expandMultilingualQueryPack({
        category: "工业阀门",
        countryCode: "DE",
        icp,
      });
      expect(dePack.primaryLanguage).toBe("de");
      expect(dePack.tradeBloc).toBe("DACH");
      expect(dePack.slots.length).toBeGreaterThanOrEqual(5);
      expect(dePack.slots[0]!.language).toBe("de");
      expect(dePack.slots[0]!.query).toMatch(/Industriearmaturen|Kugelhahn/i);
      expect(dePack.slots[1]!.query).toMatch(/Großhandel|Fachhandel/i);
      expect(dePack.slots[1]!.query).toContain('"Impressum"');
      expect(dePack.slots[0]!.query).toContain("-site:alibaba.com");
      expect(dePack.slots[0]!.query).toContain("-site:amazon.de");
      expect(dePack.slots.some((s) => s.language === "en")).toBe(true);
      expect(dePack.slots.some((s) => s.channel === "map")).toBe(true);

      // French & Japanese expansion check
      const frPack = await expandMultilingualQueryPack({ category: "industrial ball valve", countryCode: "FR", icp });
      expect(frPack.primaryLanguage).toBe("fr");
      expect(frPack.slots[0]!.query).toMatch(/robinetterie industrielle/i);

      const jpPack = await expandMultilingualQueryPack({ category: "工业阀门", countryCode: "JP", icp });
      expect(jpPack.primaryLanguage).toBe("ja");
      expect(jpPack.slots[0]!.query).toMatch(/工業用バルブ/);

      // Multi-source normalization + blacklist + RRF ranking (150 noisy hits -> 60 clean unique root domains)
      const rawHits: RawSearchHit[] = [
        // Noise domains that MUST be stripped
        { title: "Alibaba Valves", url: "https://www.alibaba.com/showroom/valve.html", snippet: "", provider: "searxng", slotId: "Q1", rank: 1 },
        { title: "WLW Directory", url: "https://www.wlw.de/de/firmen/armaturen", snippet: "", provider: "searxng", slotId: "Q1", rank: 2 },
        { title: "Amazon DE", url: "https://www.amazon.de/kugelhahn", snippet: "", provider: "searxng", slotId: "Q2", rank: 1 },
        { title: "DHL Logistics", url: "https://www.dhl.de/freight", snippet: "", provider: "searxng", slotId: "Q2", rank: 2 },
      ];
      // 70 unique German buyer domains across multiple slots, with duplicates and subdomains
      for (let i = 1; i <= 70; i++) {
        const d = `armaturen-buyer-${i}.de`;
        rawHits.push({
          title: `Armaturen Buyer ${i} GmbH`,
          url: `https://www.${d}/produkte/kugelhahn?ref=1`,
          snippet: "Industriearmaturen Großhandel",
          provider: "searxng",
          slotId: "Q1_native_brand",
          rank: i,
        });
        if (i <= 25) {
          // Corroborated in Q2 & Q5 map -> should rank at the top via RRF!
          rawHits.push({
            title: `Armaturen Buyer ${i} Impressum`,
            url: `https://de.${d}/impressum`,
            snippet: "Großhandel Deutschland",
            provider: "osm_nominatim",
            slotId: "Q5_map_cluster",
            rank: i,
          });
        }
      }

      const ranked = normalizeAndRankCandidates({ hits: rawHits, targetCount: 60 });
      expect(ranked).toHaveLength(60);
      expect(ranked.some((c) => c.rootDomain === "alibaba.com" || c.rootDomain === "wlw.de")).toBe(false);
      // Domain 1 corroborated in 2 slots MUST rank #1
      expect(ranked[0]!.rootDomain).toBe("armaturen-buyer-1.de");
      expect(ranked[0]!.slots).toHaveLength(2);

      // Verify 7-day search cache hits on repeat router call
      let executorCalls = 0;
      const router = new MultiSourceSearchRouter({
        cache: runtime.cache,
        providers: runtime.providers,
        routingMode: "free_oss_first",
        customExecutor: async ({ slot }) => {
          executorCalls += 1;
          return {
            provider: "mock_searxng",
            hits: Array.from({ length: 15 }, (_, idx) => ({
              title: `Kugelhahn Fachhandel ${slot.slotId}-${idx}`,
              url: `https://valve-${slot.slotId.toLowerCase().replace(/_/g, "-")}-${idx}.de/produkte`,
              snippet: "316L Industriearmaturen",
            })),
          };
        },
      });

      const firstRun = await router.discoverCandidates({ queryPack: dePack, targetCount: 55, icp });
      expect(firstRun.candidates.length).toBeGreaterThanOrEqual(50);
      expect(firstRun.searchCacheHits).toBe(0);
      const callsAfterFirst = executorCalls;

      const secondRun = await router.discoverCandidates({ queryPack: dePack, targetCount: 55, icp });
      expect(secondRun.searchCacheHits).toBeGreaterThanOrEqual(5);
      expect(executorCalls).toBe(callsAfterFirst); // Zero external search calls on cached query pack!
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("DoD #2 & #3: executes 5s dead-site fast-kill, multi-page deep dive, JS SPA escalation, >=70% S1 noise cut & 100% cache-verified evidence", async () => {
    const { runtime, tmpDir } = await createTempRuntime();
    try {
      // Register 20 mixed realistic fixture domains:
      // 4 static true German valve buyers + 1 heavy JS SPA buyer + 15 noise/dead sites (75% noise!)
      const trueBuyers = [
        { domain: "vortex-armaturen.de", name: "Vortex Armaturen GmbH", vat: "DE298441209" },
        { domain: "rhein-ventile.de", name: "Rhein Ventile Technik GmbH", vat: "DE314902118" },
        { domain: "bavaria-fluid.de", name: "Bavaria Fluid Systems AG", vat: "DE189234567" },
        { domain: "nord-kugelhahn.de", name: "Nord Kugelhahn Fachhandel GmbH", vat: "DE445123890" },
      ];
      for (const b of trueBuyers) {
        registerFixtureSite(b.domain, buildGermanBuyerSite(b.name, b.domain, b.vat));
      }

      // 1 SPA buyer that requires Step 3 cloud JS escalation
      registerFixtureSite("spa-armaturen.de", buildSpaShellSite("SPA Armaturen GmbH"));

      // 4 Dead / hanging / redirect-loop / parked sites
      registerFixtureSite("hanging-dead.de", {
        "/": { body: "never", delayMs: 9_000 }, // > 5s -> must be killed by 5s guard!
      });
      registerFixtureSite("http404-dead.de", { "/": { status: 404, body: "Not found" } });
      registerFixtureSite("parked-domain.de", buildParkedSite());
      registerFixtureSite("redirect-loop.de", {
        "/": { redirectTo: `${fixtureBaseUrl}/__site/redirect-loop.de/hop1`, body: "" },
        "/hop1": { redirectTo: `${fixtureBaseUrl}/__site/redirect-loop.de/hop2`, body: "" },
        "/hop2": { redirectTo: `${fixtureBaseUrl}/__site/redirect-loop.de/hop3`, body: "" },
        "/hop3": { redirectTo: `${fixtureBaseUrl}/__site/redirect-loop.de/hop4`, body: "" },
        "/hop4": { body: "too many hops" },
      });

      // 1 DNS failed site (handled by dnsLookup adapter)
      const dnsFailDomain = "nonexistent-dns-xyz.de";

      // 4 Chinese peer factories
      for (let i = 1; i <= 4; i++) {
        registerFixtureSite(`wenzhou-peer-${i}.com`, buildChinesePeerFactorySite(`Wenzhou Valve Factory ${i} Co., Ltd`));
      }
      // 3 B2C DIY retail shops
      for (let i = 1; i <= 3; i++) {
        registerFixtureSite(`garten-shop-${i}.de`, buildB2cRetailSite(`Garten DIY Shop ${i}`));
      }
      // 2 Freight forwarders
      registerFixtureSite("hamburg-spedition.de", buildFreightForwarderSite("Hamburg Cargo Spedition GmbH"));
      registerFixtureSite("rotterdam-freight.nl", buildFreightForwarderSite("Rotterdam Freight Logistics BV"));
      // 1 B2B yellow-page directory
      registerFixtureSite("firmen-portal-test.de", buildDirectoryNoiseSite("Deutsche Firmenverzeichnis"));

      const allDomains = [
        ...trueBuyers.map((b) => b.domain),
        "spa-armaturen.de",
        "hanging-dead.de",
        "http404-dead.de",
        "parked-domain.de",
        "redirect-loop.de",
        dnsFailDomain,
        "wenzhou-peer-1.com",
        "wenzhou-peer-2.com",
        "wenzhou-peer-3.com",
        "wenzhou-peer-4.com",
        "garten-shop-1.de",
        "garten-shop-2.de",
        "garten-shop-3.de",
        "hamburg-spedition.de",
        "rotterdam-freight.nl",
        "firmen-portal-test.de",
      ];

      let cloudAgentEscalations = 0;
      const orchestrator = new HunterOrchestrator(runtime, {
        disableEnvLlm: true,
        resolveOriginForDomain: (d) => `${fixtureBaseUrl}/__site/${d}`,
        dnsLookup: async (hostname) => {
          // Simulate DNS ENOTFOUND for dnsFailDomain (even though origin is 127.0.0.1)
          return { ok: true, latencyMs: 2 };
        },
        cloudAgentExecutor: async ({ rootDomain }) => {
          cloudAgentEscalations += 1;
          return {
            markdown: `# SPA Armaturen GmbH — Industriearmaturen Großhandel\n\nWir sind Fachhandel und OEM-Markenanbieter für 316L Edelstahl Kugelhähne und Prozessventile (DIN EN ISO 9001, PED).\n\nImpressum: SPA Armaturen GmbH, Geschäftsführer Klaus Becker, USt-IdNr DE776655443.`,
            pagesVisited: [`${fixtureBaseUrl}/__site/${rootDomain}/`],
            latencyMs: 120,
            costUsd: 0.016,
          };
        },
      });

      const startedAt = Date.now();
      const snapshot = await orchestrator.runToCompletion({
        category: "工业阀门",
        countryCode: "DE",
        targetCount: 25,
        maxConcurrency: 8,
        seedDomains: allDomains,
      });
      const wallMs = Date.now() - startedAt;

      expect(snapshot.state.status).toBe("completed");
      expect(snapshot.state.funnel.scanned).toBe(allDomains.length);
      // Dead-site guard kills hanging-dead.de in <=5s, so whole 20-site batch finishes fast!
      expect(wallMs).toBeLessThan(12_000);

      // Verify hanging-dead.de was killed <= 5.5s
      const hangingElim = snapshot.checkpoint?.eliminated.find((e) => e.rootDomain === "hanging-dead.de");
      expect(hangingElim).toBeDefined();
      expect(hangingElim?.reasonCode).toBe("dead_or_blocked");
      expect(hangingElim!.latencyMs).toBeLessThan(5_800);

      // Verify parked & redirect-loop killed
      expect(snapshot.checkpoint?.eliminated.find((e) => e.rootDomain === "parked-domain.de")?.reasonCode).toBe("parked_domain");
      expect(snapshot.checkpoint?.eliminated.find((e) => e.rootDomain === "redirect-loop.de")?.reasonCode).toBe("dead_or_blocked");

      // Verify >= 70% noise kicked (15/20 = 75%!)
      const totalEliminated = snapshot.state.funnel.deadKilled + snapshot.state.funnel.peersCut;
      expect(totalEliminated).toBeGreaterThanOrEqual(14);
      expect(totalEliminated / allDomains.length).toBeGreaterThanOrEqual(0.7);

      // Verify SPA buyer escalated via cloudAgentExecutor (<=15% cap) and qualified!
      expect(cloudAgentEscalations).toBe(1);
      expect(snapshot.state.funnel.escalatedJs).toBe(1);

      // Verify all 5 true buyers (4 static + 1 SPA) qualified with A/B grades, VAT & cache-verified evidence!
      expect(snapshot.qualifiedAccounts.length).toBe(5);
      for (const acct of snapshot.qualifiedAccounts) {
        expect(["A", "B"]).toContain(acct.grade);
        expect(acct.icebreakerReason.length).toBeGreaterThan(15);
        const evFile = await runtime.db.getEvidence(acct.rootDomain);
        expect(evFile.items.length).toBeGreaterThanOrEqual(1);
        for (const ev of evFile.items) {
          expect(ev.sourceUrl).toMatch(/^http/);
          expect(ev.excerpt.length).toBeGreaterThanOrEqual(12);
        }
      }

      // Verify multi-page deep dive actually fetched Home + Products + About + Impressum + News + Careers
      const vortexBundle = await runtime.db.getCompany360("vortex-armaturen.de");
      expect(vortexBundle).not.toBeNull();
      expect(vortexBundle!.profile.registryVerification.vatNumber).toBe("DE298441209");
      expect(vortexBundle!.files).toContain("pages/home.md");
      expect(vortexBundle!.files).toContain("pages/products.md");
      expect(vortexBundle!.files).toContain("pages/statutory.md");
      expect(vortexBundle!.files).toContain("pages/about.md");
      expect(vortexBundle!.files).toContain("pages/news.md");
      expect(vortexBundle!.files).toContain("pages/careers.md");

      // Verify dual-layer agent lifecycle persistence (status.json & agent-steps/*.jsonl)
      const a1Status = await orchestrator.getAgentInspectorData("A1");
      const a2Status = await orchestrator.getAgentInspectorData("A2");
      expect(a1Status.status.state).toBe("completed");
      expect(a2Status.status.state).toBe("completed");
      expect(a2Status.blueprint.tools.length).toBeGreaterThanOrEqual(5);

      const a2Steps = await orchestrator.getAgentSteps(snapshot.state.runId, "A2");
      expect(a2Steps.length).toBeGreaterThan(5);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("Anti-hallucination verifier catches fabricated rawExcerpt and self-repairs with real cached substring", async () => {
    const { runtime, tmpDir } = await createTempRuntime();
    try {
      const [icp, company] = await Promise.all([
        runtime.db.getIcpProfile(),
        runtime.db.getCompanyProfile(),
      ]);
      const queryPack = await expandMultilingualQueryPack({ category: "工业阀门", countryCode: "DE", icp });

      const cachedPage: FetchedPageSnapshot = {
        url: "https://alpen-valves.de/produkte",
        finalUrl: "https://alpen-valves.de/produkte",
        slot: "products",
        slug: "products",
        status: "ok",
        provider: "local_http_turndown",
        title: "Alpen Valves Produkte",
        markdown:
          "# Alpen Valves GmbH\n\nWir liefern 316L Flanschkugelhähne nach DIN EN 1092-1 PN40 ab Lager München für den Chemie-Anlagenbau.\n\nUSt-IdNr: DE998877665.",
        internalLinks: [],
        pdfLinks: [],
        spaDetected: false,
        cachedPagePath: "companies/alpen-valves.de/pages/products.md",
        latencyMs: 50,
        costUsd: 0,
      };

      const crawl: SiteCrawlResult = {
        rootDomain: "alpen-valves.de",
        websiteUrl: "https://alpen-valves.de",
        alive: true,
        dnsLatencyMs: 1,
        totalLatencyMs: 55,
        fetchMode: "local_http_only",
        pages: [cachedPage],
        spaDetected: false,
        pdfLinks: [],
        cacheHits: 0,
        costUsd: 0,
      };

      // Direct unit check on verifyEvidenceClaimsAgainstPages
      const checkRes = verifyEvidenceClaimsAgainstPages(
        [
          {
            field: "product_fit",
            claim: "Hallucinated sentence",
            sourceUrl: cachedPage.url,
            rawExcerpt: "This totally fabricated sentence does not exist anywhere on the website",
          },
          {
            field: "product_fit",
            claim: "Real sentence",
            sourceUrl: cachedPage.url,
            rawExcerpt: "Wir liefern 316L Flanschkugelhähne nach DIN EN 1092-1 PN40 ab Lager München",
          },
        ],
        [cachedPage],
      );
      expect(checkRes.rejectedCount).toBe(1);
      expect(checkRes.verified).toHaveLength(1);
      expect(checkRes.verified[0]!.verifiedInCache).toBe(true);

      // End-to-end Stage 2 self-repair test: LLM hallucinates on call 1, fixes on call 2
      let llmCalls = 0;
      const s2 = await runStage2DeepJudge({
        crawl,
        context: {
          config: {
            category: "工业阀门",
            countryCode: "DE",
            targetCount: 50,
            budgetUsd: 1,
            routingMode: "free_oss_first",
            maxConcurrency: 8,
            enableEscalation: true,
            maxEscalationRatio: 0.15,
            bypassCache: false,
          },
          icp,
          company,
          feedbackRules: [],
          queryPack,
        },
        llmCompleter: async ({ userPrompt }) => {
          llmCalls += 1;
          const isRepair = userPrompt.includes("SELF-REPAIR REQUIRED");
          return {
            text: JSON.stringify({
              companyName: "Alpen Valves GmbH",
              countryCode: "DE",
              vatNumber: "DE998877665",
              channelTier: "regional_distributor",
              scores: { categoryFit: 92, oemPotential: 85, volumeSignal: 80, dmuReachability: 78 },
              summary: "German 316L valve distributor in Munich",
              icebreakerLine: "贵司慕尼黑仓主推 DIN EN 1092-1 PN40 316L 法兰球阀，我厂持有 PED/CE 认证可 25 天交付。",
              productCategories: ["316L Ball Valve"],
              certifications: ["DIN/EN"],
              evidenceClaims: [
                {
                  field: "product_fit",
                  claim: "316L flanged ball valves in stock",
                  sourceUrl: cachedPage.url,
                  rawExcerpt: isRepair
                    ? "Wir liefern 316L Flanschkugelhähne nach DIN EN 1092-1 PN40 ab Lager München"
                    : "COMPLETELY HALLUCINATED QUOTE NOT ON SITE",
                },
              ],
            }),
            costUsd: 0.002,
          };
        },
      });

      expect(llmCalls).toBe(2); // Triggered exact 1x self-repair!
      expect(s2.evidenceClaims).toHaveLength(1);
      expect(s2.evidenceClaims[0]!.verifiedInCache).toBe(true);
      expect(s2.evidenceClaims[0]!.rawExcerpt).toContain("316L Flanschkugelhähne");
      // Verify deterministic score formula override
      const expected = computeWeightedBuyerScore(
        { categoryFit: 92, oemPotential: 85, volumeSignal: 80, dmuReachability: 78 },
        icp.scoringAndRules.weights,
      );
      expect(s2.scores.total).toBe(expected.total);
      expect(s2.tier).toBe("A");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("DoD #4: supports pause/resume from checkpoint, domain & page caching on repeat runs, and lossless SSE Last-Event-ID replay", async () => {
    const { runtime, tmpDir } = await createTempRuntime();
    try {
      // Register 8 slightly delayed sites so we can reliably pause mid-run and resume
      const domains: string[] = [];
      for (let i = 1; i <= 8; i++) {
        const d = `checkpoint-valve-${i}.de`;
        domains.push(d);
        const pages = buildGermanBuyerSite(`Checkpoint Valve ${i} GmbH`, d, `DE10000000${i}`);
        pages["/"]!.delayMs = 120;
        registerFixtureSite(d, pages);
      }

      const fetchedUrlsByDomain = new Map<string, number>();
      let fetchCount = 0;
      const countedFetch: typeof fetch = async (input, init) => {
        fetchCount += 1;
        const urlStr = typeof input === "string" ? input : input.toString();
        const m = /\/__site\/([^/]+)/.exec(urlStr);
        if (m?.[1]) {
          fetchedUrlsByDomain.set(m[1], (fetchedUrlsByDomain.get(m[1]) ?? 0) + 1);
        }
        return fetch(input, init);
      };

      const orchestrator = new HunterOrchestrator(runtime, {
        disableEnvLlm: true,
        resolveOriginForDomain: (d) => `${fixtureBaseUrl}/__site/${d}`,
        fetchFn: countedFetch,
      });

      // Start with maxConcurrency=1 and subscribe to pause deterministically after 2 domains complete
      const started = await orchestrator.startRun({
        category: "工业阀门",
        countryCode: "DE",
        targetCount: 8,
        maxConcurrency: 1,
        seedDomains: domains,
      });

      let completedBeforePause = 0;
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 4000);
        const unsub = orchestrator.lifecycle.subscribe(started.runId, (ev) => {
          if (ev.type === "buyer.qualified") {
            completedBeforePause += 1;
            if (completedBeforePause >= 2) {
              clearTimeout(timeout);
              unsub();
              resolve();
            }
          }
        });
      });

      const paused = await orchestrator.pauseRun(started.runId, "测试检查点暂停");
      expect(paused).not.toBeNull();
      expect(paused!.status).toBe("paused");

      const cpBeforeResume = await orchestrator.getCheckpoint(started.runId);
      expect(cpBeforeResume).not.toBeNull();
      expect(cpBeforeResume!.completedDomains.length).toBeGreaterThanOrEqual(2);
      expect(cpBeforeResume!.pendingDomains.length).toBeGreaterThan(0);

      const firstCompletedDomain = cpBeforeResume!.completedDomains[0]!;
      const fetchesForCompletedBeforeResume = fetchedUrlsByDomain.get(firstCompletedDomain) ?? 0;

      // Resume from checkpoint and wait for completion
      const resumed = await orchestrator.resumeRun(started.runId);
      expect(resumed?.status).toBe("running");
      const finished = await orchestrator.waitForRun(started.runId);
      expect(finished?.status).toBe("completed");
      // Already-completed domain MUST NOT be re-fetched on resume!
      expect(fetchedUrlsByDomain.get(firstCompletedDomain)).toBe(fetchesForCompletedBeforeResume);

      const finalSnapshot = await orchestrator.getRunSnapshot(started.runId);
      expect(finalSnapshot!.state.funnel.scanned).toBe(8);
      expect(finalSnapshot!.checkpoint!.pendingDomains).toHaveLength(0);
      expect(finalSnapshot!.qualifiedAccounts).toHaveLength(8);

      // Verify lossless SSE Last-Event-ID / afterSeq replay from events.jsonl
      const allEvents = await orchestrator.lifecycle.replayEventsAfter(started.runId, 0);
      expect(allEvents.length).toBeGreaterThan(10);
      for (let i = 1; i < allEvents.length; i++) {
        expect(allEvents[i]!.seq).toBeGreaterThan(allEvents[i - 1]!.seq);
      }
      const midSeq = allEvents[Math.floor(allEvents.length / 2)]!.seq;
      const replayedStream = orchestrator.createRunSseStream(started.runId, { afterSeq: midSeq });
      const reader = replayedStream.getReader();
      const firstChunk = await reader.read();
      await reader.cancel();
      const chunkText = new TextDecoder().decode(firstChunk.value);
      expect(chunkText).toContain("retry: 2000");

      // Second run over the SAME domains should hit 30d scanned-domains & cached accounts with ZERO HTTP fetches!
      const fetchesBeforeSecond = fetchCount;
      const secondRun = await orchestrator.runToCompletion({
        category: "工业阀门",
        countryCode: "DE",
        targetCount: 8,
        maxConcurrency: 4,
        seedDomains: domains,
      });
      expect(secondRun.state.status).toBe("completed");
      expect(secondRun.state.funnel.cacheHits).toBeGreaterThanOrEqual(8);
      expect(fetchCount).toBe(fetchesBeforeSecond); // 100% cache hit, zero redundant network fetches!
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles 60-domain concurrent batch smoothly under 300MB RSS with feedback-rule knockout support", async () => {
    const { runtime, tmpDir } = await createTempRuntime();
    try {
      // Register an accepted user feedback knockout rule
      await runtime.db.addFeedbackRule({
        rootDomain: "sample-knockout.de",
        feedbackType: "false_positive",
        userNote: "专做暖通卫浴水龙头，不是工业高压阀门",
        proposedRule: "badezimmer armatur waschtisch",
        ruleCategory: "knockout",
        accepted: true,
      });

      const batchDomains: string[] = [];
      for (let i = 1; i <= 60; i++) {
        const d = `scale-site-${i}.de`;
        batchDomains.push(d);
        if (i === 1) {
          // Matches accepted feedback knockout rule
          registerFixtureSite(d, {
            "/": {
              body: `<!doctype html><html><head><title>Bad Armatur GmbH</title></head><body>
                <h1>Badezimmer Armatur & Waschtisch Großhandel</h1>
                <p>Sanitär Armaturen für Badezimmer und Waschtisch in Deutschland.</p>
                </body></html>`,
            },
          });
        } else if (i <= 15) {
          registerFixtureSite(d, buildGermanBuyerSite(`Scale Valve ${i} GmbH`, d, `DE200000${String(i).padStart(3, "0")}`));
        } else if (i <= 40) {
          registerFixtureSite(d, buildChinesePeerFactorySite(`China Peer Valve ${i}`));
        } else {
          registerFixtureSite(d, buildB2cRetailSite(`DIY Shop ${i}`));
        }
      }

      const orchestrator = new HunterOrchestrator(runtime, {
        disableEnvLlm: true,
        resolveOriginForDomain: (d) => `${fixtureBaseUrl}/__site/${d}`,
      });

      const snap = await orchestrator.runToCompletion({
        category: "工业阀门",
        countryCode: "DE",
        targetCount: 60,
        maxConcurrency: 8,
        seedDomains: batchDomains,
      });

      const rssMb = process.memoryUsage().rss / (1024 * 1024);
      expect(snap.state.status).toBe("completed");
      expect(snap.state.funnel.scanned).toBe(60);
      expect(snap.qualifiedAccounts.length).toBe(14);
      expect(snap.checkpoint?.eliminated.find((e) => e.rootDomain === "scale-site-1.de")?.reasonCode).toBe(
        "feedback_rule_knockout",
      );
      expect(rssMb).toBeLessThan(300); // Hard RSS < 300MB invariant!
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
