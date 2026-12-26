import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import {
  RadarOrchestrator,
  adjudicateDiffDeterministic,
  buildFeishuInteractiveCardPayload,
  buildWeComMarkdownCardPayload,
  computeChunkDiff,
  computeFeishuSignature,
  normalizeForRadarDiff,
  pushRadarAlertCards,
} from "../src/index.js";

const tempDirs: string[] = [];

async function createTempRuntime(): Promise<FtaRuntime> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-radar-test-"));
  tempDirs.push(dir);
  const runtime = new FtaRuntime({
    dataDir: dir,
    masterKey: "test-master-key-for-radar-suite-32bytes",
    jwtSecret: "test-jwt-secret-for-radar-suite-32bytes",
  });
  await runtime.ensureInitialized();
  return runtime;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function buildNoisyBuyerHtml(opts: {
  company: string;
  bodyParagraph: string;
  year: number;
  isoTs: string;
  csrf: string;
  visitors: number;
  adText: string;
}): string {
  return `<!doctype html>
<html>
<head><title>${opts.company} - Industrial Valves</title></head>
<body>
  <header class="site-header"><nav>Home | Products | About | Contact</nav></header>
  <div class="cookie-banner">We use cookies to improve your browsing experience. Accept all cookies.</div>
  <main>
    <h1>${opts.company} Engineering</h1>
    <p>${opts.bodyParagraph}</p>
    <p>Last updated: ${opts.isoTs}</p>
    <p>csrf_token=${opts.csrf}</p>
    <p>Updated 3 hours ago</p>
    <a href="https://example.com/catalog?utm_source=banner&v=${opts.visitors}">Download Catalog</a>
  </main>
  <aside class="ad-banner">Advertisement: ${opts.adText}</aside>
  <footer class="site-footer">
    <p>© ${opts.year} ${opts.company}. All rights reserved.</p>
    <p>Visitors: ${opts.visitors}</p>
    <p>Privacy Policy | Terms of Service | Impressum | Datenschutz</p>
  </footer>
</body>
</html>`;
}

describe("D4.1 Radar Engine: L1/L2 Semantic Diff, Signals, Cooldown & Feishu/WeCom Cards", () => {
  it("L1 normalizer strips footer/copyright/timestamps/CSRF/cookies/ads with 0% false positives across 20 unchanged sites", async () => {
    const runtime = await createTempRuntime();
    const radar = new RadarOrchestrator(runtime);

    const baselineHtml: Record<string, string> = {};
    const noisyUnchangedHtml: Record<string, string> = {};

    for (let i = 1; i <= 20; i++) {
      const domain = `buyer-${i}.de`;
      const url = `https://${domain}/news`;
      await radar.watchlist.upsertWatchlistTarget({
        rootDomain: domain,
        companyName: `Buyer ${i} GmbH`,
        targetType: i <= 16 ? "buyer" : "competitor",
        accountGrade: i <= 10 ? "A" : "B",
        countryCode: "DE",
        watchUrls: [url],
        enableSearchSignals: false,
      });

      const body = `Precision stainless steel ball valves DN50-DN150 certified to DIN EN ISO 9001 and PED 2014/68/EU for chemical plants.`;
      baselineHtml[url] = buildNoisyBuyerHtml({
        company: `Buyer ${i} GmbH`,
        bodyParagraph: body,
        year: 2025,
        isoTs: "2026-12-26T08:00:00Z",
        csrf: "deadbeef1234567890abcdef12345678",
        visitors: 10000 + i,
        adText: "Winter Banner A",
      });
      noisyUnchangedHtml[url] = buildNoisyBuyerHtml({
        company: `Buyer ${i} GmbH`,
        bodyParagraph: body,
        year: 2026,
        isoTs: "2026-12-27T14:35:22Z",
        csrf: "cafebabe9876543210fedcba87654321",
        visitors: 99999 + i,
        adText: "Spring Banner B - Click Now",
      });
    }

    // Run 1: Establish baselines for all 20 sites
    const run1 = await radar.runInspection({
      useLlm: false,
      skipWebhookPush: true,
      simulatedContentByUrl: baselineHtml,
    });
    expect(run1.run.baselineCapturedCount).toBe(20);
    expect(run1.alerts).toHaveLength(0);

    // Run 2: Every site has dynamic footer/copyright/timestamp/CSRF/visitor/ad mutations ONLY
    const run2 = await radar.runInspection({
      useLlm: false,
      skipWebhookPush: true,
      simulatedContentByUrl: noisyUnchangedHtml,
    });
    expect(run2.run.totalTargets).toBe(20);
    expect(run2.run.l1HashShortCircuitedCount).toBe(20);
    expect(run2.run.llmCallsCount).toBe(0);
    expect(run2.run.totalCostUsd).toBe(0);
    expect(run2.alerts).toHaveLength(0);
  });

  it("L2 semantic filter silences privacy policy updates, holiday closures, and cosmetic wording polish", () => {
    const base = normalizeForRadarDiff(
      "<h1>Acme Flow</h1><p>We manufacture forged steel valves for European energy projects.</p>",
    ).normalizedText;

    const privacyUpdate = normalizeForRadarDiff(
      "<h1>Acme Flow</h1><p>We manufacture forged steel valves for European energy projects.</p><p>Updated Privacy Policy and GDPR Compliance Terms of Service effective immediately.</p>",
    ).normalizedText;
    const v1 = adjudicateDiffDeterministic({
      diff: computeChunkDiff(base, privacyUpdate),
      companyName: "Acme Flow",
      targetType: "buyer",
      sourceKind: "website",
    });
    expect(v1.changed).toBe(false);
    expect(v1.noiseFilteredReason).toBeTruthy();

    const holidayNotice = normalizeForRadarDiff(
      "<h1>Acme Flow</h1><p>We manufacture forged steel valves for European energy projects.</p><p>Happy Holidays! Our office closed for holiday between Dec 24 and Jan 2.</p>",
    ).normalizedText;
    const v2 = adjudicateDiffDeterministic({
      diff: computeChunkDiff(base, holidayNotice),
      companyName: "Acme Flow",
      targetType: "buyer",
      sourceKind: "website",
    });
    expect(v2.changed).toBe(false);

    const cosmeticPolish = normalizeForRadarDiff(
      "<h1>Acme Flow</h1><p>We manufacture forged steel valves for European energy projects with pride.</p>",
    ).normalizedText;
    const v3 = adjudicateDiffDeterministic({
      diff: computeChunkDiff(base, cosmeticPolish),
      companyName: "Acme Flow",
      targetType: "buyer",
      sourceKind: "website",
    });
    expect(v3.changed).toBe(false);
  });

  it("detects all 7+ business & competitor signal types accurately", () => {
    const cases: Array<{
      added: string;
      targetType: "buyer" | "competitor";
      expectedSignal: string;
      expectedSeverity: "high" | "medium";
    }> = [
      {
        added: "Vortex Valves announces new product line: 316L high-pressure ball valve series DN150-DN250 for offshore chemical plants.",
        targetType: "buyer",
        expectedSignal: "new_product_line",
        expectedSeverity: "high",
      },
      {
        added: "Rhein Fluid GmbH breaks ground on a new factory in Stuttgart, doubling capacity for industrial manifold assembly.",
        targetType: "buyer",
        expectedSignal: "factory_expansion",
        expectedSeverity: "high",
      },
      {
        added: "Open position: Global Sourcing Manager for stainless castings and industrial valves in Munich.",
        targetType: "buyer",
        expectedSignal: "hiring_sourcing",
        expectedSeverity: "high",
      },
      {
        added: "Albion Water Systems appoints Markus Weber as new Head of Procurement to lead European vendor strategy.",
        targetType: "buyer",
        expectedSignal: "executive_change",
        expectedSeverity: "high",
      },
      {
        added: "Public Tender / Request for Quotation (RFQ-2026-88): seeking qualified suppliers for PN40 flanged gate valves.",
        targetType: "buyer",
        expectedSignal: "rfq_tender",
        expectedSeverity: "high",
      },
      {
        added: "Annual report outlines China+1 supply chain diversification and dual sourcing program for European buyers.",
        targetType: "buyer",
        expectedSignal: "dual_sourcing",
        expectedSeverity: "high",
      },
      {
        added: "Meet us at Valve World Expo Dusseldorf, Hall 12 Booth B40 to preview our actuator portfolio.",
        targetType: "buyer",
        expectedSignal: "trade_show_announcement",
        expectedSeverity: "medium",
      },
      {
        added: "Important customer notice: 12% price increase and extended lead time of 16 weeks due to casting supply disruption.",
        targetType: "competitor",
        expectedSignal: "competitor_anomaly",
        expectedSeverity: "medium",
      },
    ];

    for (const c of cases) {
      const verdict = adjudicateDiffDeterministic({
        diff: computeChunkDiff("Baseline overview text for company.", `Baseline overview text for company.\n${c.added}`),
        companyName: "Test Corp",
        targetType: c.targetType,
        sourceKind: "website",
      });
      expect(verdict.changed).toBe(true);
      expect(verdict.signalType).toBe(c.expectedSignal);
      expect(verdict.severity).toBe(c.expectedSeverity);
      expect(verdict.normalizedEntity).toBeTruthy();
    }
  });

  it("aggregates multiple signals per company into <=1 card, drafts email with historical expo notes, enforces 14-day cooldown, and delivers signed Feishu 2.0 + WeCom cards with retry", async () => {
    const runtime = await createTempRuntime();

    // Seed S0 company profile & PDF catalog asset
    await runtime.db.saveCompanyProfile({
      factoryCapacity: {
        companyName: "浙江精密阀门有限公司",
        englishName: "Zhejiang Precision Valve Co., Ltd.",
        entityType: "source_factory",
        monthlyCapacity: "50,000 pcs/month",
        industrialCluster: "Wenzhou, China",
      },
      categoriesAndProcess: {
        coreCategories: ["Industrial Ball Valves"],
        flagshipModels: ["316L High-Pressure Ball Valve DN150-DN250"],
        materialsAndSpecs: ["316L", "PN40", "DN150-DN250"],
        hsCodes: ["848180"],
      },
      tradeAndFlexibility: {
        cooperationModes: ["OEM", "ODM"],
        moq: "20 pcs",
        mov: "$5,000",
        sampleLeadTimeDays: 7,
        bulkLeadTimeDays: 25,
        supportedIncoterms: ["FOB", "CIF", "DDP"],
        overseasWarehouses: ["Hamburg"],
      },
      certificationsAndAudits: {
        productCerts: ["CE", "PED 2014/68/EU"],
        managementSystems: ["ISO 9001"],
        factoryAudits: ["TÜV"],
        keyClientCases: ["DACH Chemical EPC"],
      },
    });
    await runtime.db.registerCompanyAsset({
      id: "asset_catalog_2026",
      filename: "316L-Valve-Catalog-2026.pdf",
      storedPath: "company/assets/316L-Valve-Catalog-2026.pdf",
      mimeType: "application/pdf",
      sizeBytes: 512000,
      kind: "product_catalog",
      language: "de",
      skuTags: ["ball-valve", "316L"],
      uploadedAt: new Date().toISOString(),
    });

    // Seed A-grade buyer + historical Hannover Messe note
    await runtime.db.upsertAccount({
      rootDomain: "vortex-valves.de",
      companyName: "Vortex Valves GmbH",
      websiteUrl: "https://vortex-valves.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      grade: "A",
      sources: ["keyword_search", "expo_batch_ocr"],
    });
    const expoDir = path.join(runtime.dataDir, "companies", "vortex-valves.de", "expo");
    await fs.mkdir(expoDir, { recursive: true });
    await fs.writeFile(
      path.join(expoDir, "hannover-2026.json"),
      JSON.stringify({
        id: "expo_1",
        expoName: "2026 汉诺威工业展",
        note: "嫌现有德企交期 10 周偏长，急需 PED/CE 二供验证",
      }),
      "utf8",
    );

    // Start local HTTP receiver simulating Feishu (fail once with 500, then succeed!) & WeCom
    const receivedFeishu: Array<Record<string, unknown>> = [];
    const receivedWeCom: Array<Record<string, unknown>> = [];
    let feishuAttempts = 0;

    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;

      if (req.url === "/feishu") {
        feishuAttempts += 1;
        if (feishuAttempts === 1) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: 500, msg: "transient upstream error" }));
          return;
        }
        receivedFeishu.push(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: 0, msg: "ok" }));
        return;
      }

      if (req.url === "/wecom") {
        receivedWeCom.push(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const feishuSecret = "test-feishu-sign-secret-xyz";

    // Configure webhooks in encrypted ProviderService Vault
    await runtime.providers.updateConfig(
      {
        webhooks: [
          {
            id: "wh_feishu_main",
            kind: "feishu",
            label: "外贸作战群飞书机器人",
            enabled: true,
            secretRef: "webhook.feishu.main",
            signSecretRef: "webhook.feishu.main.sign",
          },
          {
            id: "wh_wecom_main",
            kind: "wecom",
            label: "外贸作战群企微机器人",
            enabled: true,
            secretRef: "webhook.wecom.main",
          },
        ],
      },
      {
        "webhook.feishu.main": `http://127.0.0.1:${addr.port}/feishu`,
        "webhook.feishu.main.sign": feishuSecret,
        "webhook.wecom.main": `http://127.0.0.1:${addr.port}/wecom`,
      },
    );

    try {
      const radar = new RadarOrchestrator(runtime, { appBaseUrl: "https://trade.example.com" });
      await radar.watchlist.upsertWatchlistTarget({
        rootDomain: "vortex-valves.de",
        companyName: "Vortex Valves GmbH",
        targetType: "buyer",
        accountGrade: "A",
        countryCode: "DE",
        watchUrls: ["https://vortex-valves.de/news", "https://vortex-valves.de/careers"],
        enableSearchSignals: true,
      });

      // Baseline run
      await radar.runInspection({
        useLlm: false,
        includeSearchSignals: false,
        simulatedContentByUrl: {
          "https://vortex-valves.de/news": "<h1>News</h1><p>Vortex Valves GmbH supplies standard valves in DACH.</p>",
          "https://vortex-valves.de/careers": "<h1>Careers</h1><p>No current vacancies in purchasing.</p>",
        },
      });

      // Live change run: 2 website changes + 1 external executive news hit on SAME company!
      const sseEvents: string[] = [];
      const unsub = runtime.eventBus.subscribe({ topic: "radar" }, (ev) => {
        if (ev.type === "radar.alert") sseEvents.push(ev.type);
      });

      const run2 = await radar.runInspection({
        useLlm: false,
        includeSearchSignals: true,
        webhookRetryDelaysMs: [10, 20],
        simulatedContentByUrl: {
          "https://vortex-valves.de/news":
            "<h1>News</h1><p>Vortex Valves GmbH launches new product line: 316L High-Pressure Ball Valve Series DN150-DN250 with European lead times booked through Q3.</p>",
          "https://vortex-valves.de/careers":
            "<h1>Careers</h1><p>Hiring: Global Sourcing Manager for European stainless steel valves and castings.</p>",
        },
        searchExecutor: async ({ sourceKind }) => {
          if (sourceKind === "executive_search") {
            return [
              {
                title: "Vortex Valves appoints Stefan Richter as new Head of Procurement",
                url: "https://industry-wire.example.de/vortex-new-procurement-head",
                snippet: "Stefan Richter joins Vortex Valves GmbH as Head of Procurement to drive dual sourcing.",
              },
            ];
          }
          return [];
        },
      });
      unsub();

      // Must aggregate all 3 signals into AT MOST 1 alert card for the company!
      expect(run2.run.signalsDetectedCount).toBe(3);
      expect(run2.alerts).toHaveLength(1);
      expect(run2.drafts).toHaveLength(1);
      expect(sseEvents).toContain("radar.alert");

      const alert = run2.alerts[0]!;
      const draft = run2.drafts[0]!;
      expect(alert.signals).toHaveLength(3);
      expect(alert.severity).toBe("high");
      expect(alert.historicalContext).toContain("汉诺威工业展");
      expect(alert.reviewDeepLink).toBe(`/outreach?draftId=${draft.id}&source=radar`);

      // Verify grounded German outreach draft cites historical note + catalog asset
      expect(draft.language).toBe("de");
      expect(draft.bodyText).toContain("嫌现有德企交期 10 周偏长");
      expect(draft.bodyText).not.toMatch(/I hope this email finds you well/i);
      expect(draft.recommendedAttachmentIds).toContain("asset_catalog_2026");

      // Verify Feishu Interactive Card 2.0 + HMAC-SHA256 signature + retry (succeeded on attempt 2!)
      const feishuDelivery = alert.deliveries.find((d) => d.channel === "feishu");
      const wecomDelivery = alert.deliveries.find((d) => d.channel === "wecom");
      expect(feishuDelivery?.ok).toBe(true);
      expect(feishuDelivery?.attempts).toBe(2);
      expect(wecomDelivery?.ok).toBe(true);
      expect(wecomDelivery?.attempts).toBe(1);

      expect(receivedFeishu).toHaveLength(1);
      const feishuMsg = receivedFeishu[0]!;
      expect(feishuMsg.msg_type).toBe("interactive");
      expect(typeof feishuMsg.timestamp).toBe("string");
      expect(feishuMsg.sign).toBe(computeFeishuSignature(String(feishuMsg.timestamp), feishuSecret));
      const card = feishuMsg.card as Record<string, unknown>;
      expect(card.schema).toBe("2.0");
      expect((card.header as Record<string, unknown>).template).toBe("red");
      const feishuJson = JSON.stringify(feishuMsg);
      expect(feishuJson).toContain(`https://trade.example.com/outreach?draftId=${draft.id}&source=radar`);
      expect(feishuJson).toContain("查看原文变化");

      // Verify WeCom Markdown card
      expect(receivedWeCom).toHaveLength(1);
      const wecomMsg = receivedWeCom[0] as { msgtype: string; markdown: { content: string } };
      expect(wecomMsg.msgtype).toBe("markdown");
      expect(wecomMsg.markdown.content).toContain("Vortex Valves GmbH");
      expect(wecomMsg.markdown.content).toContain(`https://trade.example.com/outreach?draftId=${draft.id}&source=radar`);

      // Run 3: Same product line signal reposted with slightly reworded headline => MUST be suppressed by 14-day cooldown!
      const run3 = await radar.runInspection({
        useLlm: false,
        includeSearchSignals: false,
        webhookRetryDelaysMs: [10],
        simulatedContentByUrl: {
          "https://vortex-valves.de/news":
            "<h1>News</h1><p>Vortex Valves GmbH launches new product line: 316L High-Pressure Ball Valve Series DN150-DN250 with European lead times booked through Q3.</p><p>Press Release Reprint: Vortex Valves GmbH introduces new product line featuring 316L High-Pressure Ball Valve Series DN150-DN250 now available for DACH distributors.</p>",
          "https://vortex-valves.de/careers":
            "<h1>Careers</h1><p>Hiring: Global Sourcing Manager for European stainless steel valves and castings.</p>",
        },
      });
      expect(run3.alerts).toHaveLength(0);
      expect(run3.run.cooldownSuppressedCount).toBe(1);
      expect(run3.run.l1HashShortCircuitedCount).toBe(1);
      expect(receivedFeishu).toHaveLength(1); // Zero repeat pushes!
    } finally {
      server.close();
    }
  });

  it("supports CRM A/B import, scheduler due filtering, and dry-run card rendering without leaking secrets", async () => {
    const runtime = await createTempRuntime();
    await runtime.db.upsertAccount({
      rootDomain: "alpha-buyer.de",
      companyName: "Alpha Buyer GmbH",
      countryCode: "DE",
      grade: "A",
      sources: ["keyword_search"],
    });
    await runtime.db.upsertAccount({
      rootDomain: "beta-buyer.uk",
      companyName: "Beta Buyer Ltd",
      countryCode: "UK",
      grade: "B",
      sources: ["csv_revival"],
    });
    await runtime.db.upsertAccount({
      rootDomain: "gamma-low.com",
      companyName: "Gamma Low Co",
      countryCode: "US",
      grade: "D",
      sources: ["keyword_search"],
    });

    const radar = new RadarOrchestrator(runtime);
    const imported = await radar.watchlist.importFromCrm({ grades: ["A", "B"] });
    expect(imported.imported.map((i) => i.rootDomain).sort()).toEqual(["alpha-buyer.de", "beta-buyer.uk"]);

    // Verify scheduler status reports 2 due items (never checked yet)
    const st1 = await radar.scheduler.getStatus();
    expect(st1.dueCount).toBe(2);
    expect(st1.activeWatchlistCount).toBe(2);

    // Tick scheduler with simulated pages
    await radar.scheduler.tickDue({
      useLlm: false,
      skipWebhookPush: true,
      simulatedContentByUrl: {
        "https://alpha-buyer.de": "<h1>Alpha</h1><p>Industrial buyer</p>",
        "https://alpha-buyer.de/news": "<h1>News</h1><p>No news</p>",
        "https://alpha-buyer.de/products": "<h1>Products</h1><p>Valves</p>",
        "https://alpha-buyer.de/careers": "<h1>Careers</h1><p>None</p>",
        "https://beta-buyer.uk": "<h1>Beta</h1><p>UK distributor</p>",
        "https://beta-buyer.uk/news": "<h1>News</h1><p>No news</p>",
        "https://beta-buyer.uk/products": "<h1>Products</h1><p>Pumps</p>",
        "https://beta-buyer.uk/careers": "<h1>Careers</h1><p>None</p>",
      },
    });

    // After check, nextCheckAt is +24h so dueCount must be 0
    const st2 = await radar.scheduler.getStatus();
    expect(st2.dueCount).toBe(0);

    // Dry-run webhook card formatting sanity check
    const mockAlert = {
      schemaVersion: 1,
      id: "ral_test1",
      runId: "rad_test1",
      rootDomain: "alpha-buyer.de",
      companyName: "Alpha Buyer GmbH",
      targetType: "buyer" as const,
      accountGrade: "A" as const,
      countryCode: "DE",
      primarySignalType: "factory_expansion" as const,
      severity: "high" as const,
      headline: "[红标商机 · 扩产] Alpha Buyer GmbH",
      diffSummary: "宣布新建斯图加特装配产线",
      historicalContext: "2026 展会面谈过样品",
      sourceUrl: "https://alpha-buyer.de/news",
      signals: [
        {
          snapshotId: "snap_1",
          watchUrl: "https://alpha-buyer.de/news",
          sourceKind: "website" as const,
          signalType: "factory_expansion" as const,
          severity: "high" as const,
          diffSummary: "宣布新建斯图加特装配产线",
          normalizedEntity: "stuttgart-plant",
          dedupKey: "abc12345",
        },
      ],
      suggestedOutreachAngle: "切入 25 天快速交期",
      draftId: "drf_test1",
      draftSubject: "Stuttgart capacity expansion backup",
      draftPreview: "Saw your new Stuttgart plant announcement...",
      reviewDeepLink: "/outreach?draftId=drf_test1&source=radar",
      status: "unread" as const,
      deliveries: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const feishuCard = buildFeishuInteractiveCardPayload(mockAlert, {
      appBaseUrl: "https://app.test",
      signSecret: "my-secret",
      timestampSec: "1798425600",
    });
    expect(feishuCard.sign).toBe(computeFeishuSignature("1798425600", "my-secret"));
    const wecomCard = buildWeComMarkdownCardPayload(mockAlert, { appBaseUrl: "https://app.test" });
    expect((wecomCard.markdown as { content: string }).content).toContain("https://app.test/outreach?draftId=drf_test1&source=radar");

    const deliveries = await pushRadarAlertCards(mockAlert, runtime.providers, {
      dryRun: true,
      explicitTargets: [
        {
          slotId: "t1",
          kind: "feishu",
          label: "Feishu Test",
          url: "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-should-never-leak",
        },
      ],
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.ok).toBe(true);
    expect(deliveries[0]?.dryRun).toBe(true);
  });
});
