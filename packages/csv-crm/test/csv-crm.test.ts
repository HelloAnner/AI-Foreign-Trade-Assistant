import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import { S0PlaybookService } from "@fta/s0-playbook";
import type { SiteCrawlResult } from "@fta/hunter-engine";
import {
  CsvRevivalEngine,
  CustomerHubService,
  buildXlsxBuffer,
  decodeTextBuffer,
  parseTabularBuffer,
  parseXlsxBuffer,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-csv-crm-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function mockBuyerSite(
  rootDomain: string,
  companyName: string,
  extraBody: string,
): SiteCrawlResult {
  const homeUrl = `https://${rootDomain}/`;
  const impressumUrl = `https://${rootDomain}/impressum`;
  const productsUrl = `https://${rootDomain}/products`;

  return {
    rootDomain,
    websiteUrl: homeUrl,
    alive: true,
    fetchMode: "local_http_only",
    spaDetected: false,
    pdfLinks: [`https://${rootDomain}/catalog-2026.pdf`],
    costUsd: 0,
    totalLatencyMs: 85,
    pages: [
      {
        slot: "home",
        url: homeUrl,
        finalUrl: homeUrl,
        slug: "home",
        title: `${companyName} — Industrial Valves Distributor & Stockist`,
        markdown: `# ${companyName}\nLeading European industrial valve distributor, wholesaler and OEM partner for 316L stainless steel ball valves DN15-DN200 PN40 DIN EN ISO 9001 PED 2014/68/EU. ${extraBody}`,
        provider: "local_http",
        cacheHit: false,
        latencyMs: 30,
        statusCode: 200,
        cachedPagePath: `companies/${rootDomain}/pages/home.md`,
      },
      {
        slot: "products",
        url: productsUrl,
        finalUrl: productsUrl,
        slug: "products",
        title: `Industrial Ball Valves & Butterfly Valves | ${companyName}`,
        markdown: `## Lagerprogramm Industriearmaturen\nKugelhahn 316L Edelstahl PN40, Absperrklappe DIN EN 593, ISO 5211, PTFE seats. Sofort ab Lager für Anlagenbau und Fachhandel. ${extraBody}`,
        provider: "local_http",
        cacheHit: false,
        latencyMs: 25,
        statusCode: 200,
        cachedPagePath: `companies/${rootDomain}/pages/products.md`,
      },
      {
        slot: "statutory",
        url: impressumUrl,
        finalUrl: impressumUrl,
        slug: "impressum",
        title: `Impressum | ${companyName}`,
        markdown: `Impressum\n${companyName}\nGeschäftsführer: Dr. Markus Schneider\nEinkaufsleiter (Head of Procurement): Klaus Weber (k.weber@${rootDomain})\nUSt-IdNr: DE294810224\nHandelsregister HRB 44192`,
        provider: "local_http",
        cacheHit: false,
        latencyMs: 30,
        statusCode: 200,
        cachedPagePath: `companies/${rootDomain}/pages/impressum.md`,
      },
    ],
  };
}

function mockDeadSite(rootDomain: string): SiteCrawlResult {
  return {
    rootDomain,
    websiteUrl: `https://${rootDomain}`,
    alive: false,
    deadReasonCode: "dns_failed",
    deadReasonText: "DNS ENOTFOUND (5s 死站熔断)",
    fetchMode: "local_http_only",
    spaDetected: false,
    pdfLinks: [],
    costUsd: 0,
    totalLatencyMs: 42,
    pages: [],
  };
}

function mockPeerFactorySite(rootDomain: string): SiteCrawlResult {
  return {
    rootDomain,
    websiteUrl: `https://${rootDomain}`,
    alive: true,
    fetchMode: "local_http_only",
    spaDetected: false,
    pdfLinks: [],
    costUsd: 0,
    totalLatencyMs: 60,
    pages: [
      {
        slot: "home",
        url: `https://${rootDomain}/`,
        finalUrl: `https://${rootDomain}/`,
        slug: "home",
        title: "Wenzhou Direct Valve Factory Co., Ltd.",
        markdown:
          "We are a leading manufacturer in China. Wenzhou valve factory OEM factory direct wholesale from China. MOQ 500 pcs, FOB Ningbo, Alibaba Gold Supplier.",
        provider: "local_http",
        cacheHit: false,
        latencyMs: 60,
        statusCode: 200,
      },
    ],
  };
}

describe("@fta/csv-crm — Entry ③ Customs/CSV Revival & Unified 360° Customer Asset Hub", () => {
  it("DoD #1a: auto-repairs GB18030/UTF-8-BOM dirty CSV encodings and round-trips genuine multi-sheet XLSX", () => {
    // GBK bytes for "采购商名称,官网,国家\n" + ASCII data
    const gbkHeader = Buffer.from([
      0xb2, 0xc9, 0xb9, 0xba, 0xc9, 0xcc, 0xc3, 0xfb, 0xb3, 0xc6, // 采购商名称
      0x2c, // ,
      0xb9, 0xd9, 0xcd, 0xf8, // 官网
      0x2c, // ,
      0xb9, 0xfa, 0xbc, 0xd2, // 国家
      0x0a,
    ]);
    const gbkRow = Buffer.from("VortexValves GmbH,https://vortex-valves.de,DE\n", "ascii");
    const decoded = decodeTextBuffer(Buffer.concat([gbkHeader, gbkRow]));
    expect(decoded.encoding).toBe("gb18030");
    expect(decoded.text).toContain("采购商名称");

    const parsedGbk = parseTabularBuffer(Buffer.concat([gbkHeader, gbkRow]), "customs_gbk.csv");
    expect(parsedGbk.detectedEncoding).toBe("gb18030");
    expect(parsedGbk.headers).toEqual(["采购商名称", "官网", "国家"]);
    expect(parsedGbk.rows[0]?.["采购商名称"]).toBe("VortexValves GmbH");

    // UTF-8-BOM + semicolon European export
    const bomCsv = Buffer.from(
      "\uFEFFConsignee Name;Buyer Website;HS Code;FOB USD\r\nNordicFlow AB;nordic-flow.se;8481.80;185000\r\n",
      "utf8",
    );
    const parsedBom = parseTabularBuffer(bomCsv, "eu_export.csv");
    expect(parsedBom.detectedEncoding).toBe("utf-8-bom");
    expect(parsedBom.detectedDelimiter).toBe(";");
    expect(parsedBom.rows[0]?.["Consignee Name"]).toBe("NordicFlow AB");

    // Genuine XLSX build & parse round-trip
    const xlsxBuf = buildXlsxBuffer([
      {
        name: "海关提单",
        headers: ["Consignee Name", "Buyer Website", "Email 1", "HS Code", "FOB USD"],
        rows: [
          ["VortexValves GmbH", "https://vortex-valves.de", "k.weber@vortex-valves.de", "8481.80", 240000],
          ["Kestrel Fluid Ltd", "kestrel-fluid.co.uk", "j.thornton@kestrel-fluid.co.uk", "8481.30", 125000],
        ],
      },
      {
        name: "汇总",
        headers: ["Metric", "Value"],
        rows: [["Total", 2]],
      },
    ]);
    // Must start with PK zip magic
    expect(xlsxBuf[0]).toBe(0x50);
    expect(xlsxBuf[1]).toBe(0x4b);

    const parsedXlsx = parseXlsxBuffer(xlsxBuf);
    expect(parsedXlsx.fileFormat).toBe("xlsx");
    expect(parsedXlsx.sheetNames).toEqual(["海关提单", "汇总"]);
    expect(parsedXlsx.rows).toHaveLength(2);
    expect(parsedXlsx.rows[0]?.["Consignee Name"]).toBe("VortexValves GmbH");
    expect(parsedXlsx.rows[0]?.["FOB USD"]).toBe("240000");
  });

  it("DoD #1b: runs Customs BoL & Google Maps CSV preview, BoL aggregation, $0 cache skip, A2/A3 revival, monotonic merge & clean 3-sheet XLSX export", async () => {
    const dataDir = await makeTempDir();
    const runtime = new FtaRuntime({ dataDir });
    await runtime.ensureInitialized();

    // Seed 1: Pre-existing B-grade Hunter account to prove lossless monotonic merge + multi-source upgrade
    await runtime.db.upsertAccount({
      rootDomain: "vortex-valves.de",
      companyName: "VortexValves GmbH",
      websiteUrl: "https://vortex-valves.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "regional_distributor",
      grade: "B",
      score: { total: 74, categoryFit: 78, oemPotential: 75, volumeFit: 68, dmuReachability: 72 },
      sources: ["keyword_search"],
      status: "qualified",
    });

    // Seed 2: Pre-existing dead/peer entry in 30-day scanned-domains.jsonl ledger to verify $0 cache skip
    await runtime.cache.recordScannedDomain(
      "cached-zombie-old.de",
      "dead_site",
      "历史巡检已判死站",
      "A1",
    );

    const fetchedDomains: string[] = [];
    const engine = new CsvRevivalEngine(runtime, {
      skipLiveDnsCheck: true,
      siteFetcher: async (domain) => {
        fetchedDomains.push(domain);
        if (domain === "vortex-valves.de") {
          return mockBuyerSite(domain, "VortexValves GmbH", "Multi-brand warehouse 8000 m2 stockist.");
        }
        if (domain === "rhein-armaturen.de") {
          return mockBuyerSite(domain, "Rhein Armaturen Fachhandel GmbH", "Industrial process valves Großhandel.");
        }
        if (domain === "wenzhou-peer-valve.cn") {
          return mockPeerFactorySite(domain);
        }
        return mockDeadSite(domain);
      },
    });

    // Customs Bill-of-Lading CSV with duplicate rows for vortex-valves.de, new alive buyer via corporate email only,
    // pre-cached dead domain, newly dead domain, Chinese peer factory, and a row with only gmail (unresolved domain)
    const customsCsv = [
      "Consignee Name,Buyer Website,Email 1,Contact Name,Job Title,Country,HS Code,Container Type,TEU,FOB USD,Port of Discharge,Shipment Date,Goods Description",
      "VortexValves GmbH,https://www.vortex-valves.de/en,k.weber@vortex-valves.de,Klaus Weber,Head of Procurement,Germany,8481.80,40HQ FCL,2,180000,Hamburg,2026-10-12,316L Stainless Ball Valves DN50",
      "VortexValves GmbH,vortex-valves.de,k.weber@vortex-valves.de,Klaus Weber,Head of Procurement,Germany,8481.80,40HQ FCL,2,210000,Hamburg,2026-11-28,316L Stainless Ball Valves DN100",
      "Rhein Armaturen GmbH,,m.hoffmann@rhein-armaturen.de,Martin Hoffmann,Einkaufsleiter,DE,8481.40,20GP FCL,1,95000,Rotterdam,2026-11-15,Industrial Safety Valves",
      "Old Zombie Valves,http://cached-zombie-old.de,,,,DE,8481.80,LCL,0.5,12000,Hamburg,2024-03-01,Valves",
      "Dead Pipe Trading,https://dead-pipe-2023.de,,,,DE,8481.80,LCL,0.3,8000,Bremen,2023-05-10,Valves",
      "Wenzhou Peer Factory,https://wenzhou-peer-valve.cn,,,,DE,8481.80,40HQ,2,300000,Hamburg,2026-09-01,Valve Export",
      "Mystery Small Buyer,,mystery.buyer@gmail.com,John Doe,Buyer,US,8481.80,LCL,0.2,4000,LA,2026-08-01,Valves",
    ].join("\n");

    const preview = await engine.previewImport({
      buffer: Buffer.from(customsCsv, "utf8"),
      fileName: "germany-customs-valves-2026.csv",
    });

    expect(preview.detectedSourceKind).toBe("customs_bol");
    expect(preview.totalRows).toBe(7);
    expect(preview.estimatedUniqueDomains).toBe(5);
    expect(preview.estimatedDuplicateRows).toBe(1); // 2 rows of vortex-valves.de collapsed into 1
    expect(preview.rowsWithoutDomain).toBe(1); // gmail row cannot resolve corporate domain
    expect(preview.mappings.find((m) => m.sourceColumn === "Consignee Name")?.canonicalField).toBe("companyName");
    expect(preview.mappings.find((m) => m.sourceColumn === "HS Code")?.canonicalField).toBe("hsCode");
    expect(preview.mappings.find((m) => m.sourceColumn === "FOB USD")?.canonicalField).toBe("fobUsd");

    // Run full revival batch
    const batch = await engine.startImportBatch({
      buffer: Buffer.from(customsCsv, "utf8"),
      fileName: "germany-customs-valves-2026.csv",
      batchName: "德国阀门海关死名单复活 #1",
      category: "工业阀门",
      targetCountries: ["DE"],
      verifyDmu: true,
      runSync: true,
    });

    expect(batch.status).toBe("completed");
    expect(batch.progress).toBe(100);
    expect(batch.stats.rawRows).toBe(7);
    expect(batch.stats.aggregatedCompanies).toBe(6);
    expect(batch.stats.duplicateRowsCollapsed).toBe(1);
    expect(batch.stats.cacheSkipped).toBe(1);
    expect(batch.stats.revivedMerged).toBe(1); // vortex-valves.de merged!
    expect(batch.stats.revivedNew).toBe(1); // rhein-armaturen.de revived from email domain!
    expect(batch.stats.eliminatedDead).toBe(1);
    expect(batch.stats.eliminatedNoise).toBe(1);
    expect(batch.stats.unresolvedNoDomain).toBe(1);

    // Pre-cached dead domain was NEVER fetched ($0 cost!)
    expect(fetchedDomains).not.toContain("cached-zombie-old.de");

    // Verify BoL aggregation on vortex-valves.de
    const vortexRec = batch.records.find((r) => r.rootDomain === "vortex-valves.de")!;
    expect(vortexRec.rawRowNumbers).toEqual([2, 3]);
    expect(vortexRec.volumeSignal.shipmentCount).toBe(2);
    expect(vortexRec.volumeSignal.totalFobUsd).toBe(390000);
    expect(vortexRec.volumeSignal.fclCount).toBe(2);
    expect(vortexRec.disposition).toBe("revived_merged");
    expect(["A", "B"]).toContain(vortexRec.finalGrade);

    // Verify monotonic merge preserved keyword_search + added csv_revival + verified DMU
    const vortexProfile = await runtime.db.getAccount("vortex-valves.de");
    expect(vortexProfile?.sources).toEqual(expect.arrayContaining(["keyword_search", "csv_revival"]));
    expect(vortexProfile?.hsCodes).toContain("8481.80");
    const vortexDmu = await runtime.db.getDmuContacts("vortex-valves.de");
    expect(vortexDmu.contacts.some((c) => c.email === "k.weber@vortex-valves.de")).toBe(true);

    // Verify newly eliminated dead & peer domains were persisted to 30-day ledger
    expect((await runtime.cache.checkScannedDomain("dead-pipe-2023.de"))?.verdict).toBe("dead_site");
    expect((await runtime.cache.checkScannedDomain("wenzhou-peer-valve.cn"))?.verdict).toBe("peer_factory");

    // Verify clean 3-sheet Excel (.xlsx) export
    const exported = await engine.exportBatch(batch.id, "xlsx");
    expect(exported).not.toBeNull();
    expect(exported!.fileName).toMatch(/\.xlsx$/);
    const parsedExport = parseXlsxBuffer(exported!.buffer);
    expect(parsedExport.sheetNames).toEqual(["已复活真买家", "淘汰与缓存跳过明细", "批次清洗报告"]);
    expect(parsedExport.rows).toHaveLength(2); // 2 revived buyers
    expect(parsedExport.rows.map((r) => r["规范主域"])).toEqual(
      expect.arrayContaining(["vortex-valves.de", "rhein-armaturen.de"]),
    );
    const elimSheet = parseXlsxBuffer(exported!.buffer, "淘汰与缓存跳过明细");
    expect(elimSheet.rows).toHaveLength(4);
    expect(elimSheet.rows.some((r) => r["规范主域"] === "cached-zombie-old.de" && r["是否命中30天防空撞缓存"] === "是 ($0)")).toBe(true);

    // Also verify Google Maps CSV detection
    const mapsCsv = [
      "Business Name,Website,Category,Rating,Reviews,City,Country,Phone",
      "Nordic Valve Supply,https://nordic-valve.se,Industrial Equipment Supplier,4.7,48,Gothenburg,Sweden,+4631123456",
    ].join("\n");
    const mapsPreview = await engine.previewImport({
      buffer: Buffer.from(mapsCsv, "utf8"),
      fileName: "google_maps_valves.csv",
    });
    expect(mapsPreview.detectedSourceKind).toBe("google_maps");
    expect(mapsPreview.mappings.find((m) => m.sourceColumn === "Rating")?.canonicalField).toBe("rating");
    expect(mapsPreview.mappings.find((m) => m.sourceColumn === "Reviews")?.canonicalField).toBe("reviewCount");
  });

  it("DoD #2 & #3: provides multi-dim filtering, single-customer 360° archive (batches/evidence/DMU/expo/timeline/files) & one-click ICP rule feedback loop", async () => {
    const dataDir = await makeTempDir();
    const runtime = new FtaRuntime({ dataDir });
    await runtime.ensureInitialized();

    const hub = new CustomerHubService(runtime);
    const now = new Date().toISOString();

    // Seed two companies with rich multi-channel data
    await runtime.db.upsertAccount({
      rootDomain: "vortex-valves.de",
      companyName: "VortexValves GmbH",
      websiteUrl: "https://vortex-valves.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "regional_distributor",
      grade: "A",
      score: { total: 91, categoryFit: 92, oemPotential: 90, volumeFit: 88, dmuReachability: 94 },
      sources: ["keyword_search", "expo_batch_ocr", "csv_revival"],
      status: "qualified",
      summary: "German industrial valve stockist with 316L process valve demand.",
      tags: ["hannover-messe", "multi-source-merged"],
    });
    await runtime.db.saveCompanyPageMarkdown(
      "vortex-valves.de",
      "impressum",
      "# Impressum\nVortexValves GmbH\nUSt-IdNr: DE294810224",
    );
    await runtime.db.addEvidence("vortex-valves.de", {
      kind: "official_page",
      sourceUrl: "https://vortex-valves.de/products",
      title: "316L 工业球阀目录实证",
      excerpt: "Stocking 316L stainless steel ball valves DN15-DN200 PN40 with PED certification.",
      matchedDimensions: ["categoryFit", "compliance"],
      capturedByAgent: "A2",
    });
    await runtime.db.upsertDmuContact("vortex-valves.de", {
      fullName: "Klaus Weber",
      title: "Head of Procurement",
      email: "k.weber@vortex-valves.de",
      discoveryLevel: "expo_card",
      verification: {
        g1SyntaxOk: true,
        g2MxOk: true,
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: "valid",
        isCatchAll: false,
        isDisposable: false,
        isRoleBased: false,
        mxHosts: ["mx.vortex-valves.de"],
        confidenceScore: 94,
        gateDecision: "auto_send",
        verifiedAt: now,
      },
    });
    await runtime.db.saveExpoBatch({
      schemaVersion: 1,
      id: "expo_hannover_2026",
      expoName: "Hannover Messe 2026",
      expoDate: "2026-04-20",
      location: "Hannover, DE",
      mode: "post_expo_batch_ocr",
      totalCards: 1,
      processedCards: 1,
      mergedExistingCount: 1,
      upgradedToACount: 1,
      status: "completed",
      cards: [
        {
          id: "card_01",
          rawImagePath: "expo/card-01.jpg",
          voiceNoteTranscript: "嫌现有德国供应商交期 10 周太慢，要求 316L 球阀 35 天内交货",
          extractedName: "Klaus Weber",
          extractedTitle: "Head of Procurement",
          extractedCompany: "VortexValves GmbH",
          extractedEmail: "k.weber@vortex-valves.de",
          matchedRootDomain: "vortex-valves.de",
          mergedExistingAccount: true,
          upgradedGrade: true,
          status: "enriched",
        },
      ],
      createdAt: now,
      updatedAt: now,
    });
    await hub.addCompanyNote("vortex-valves.de", {
      kind: "expo",
      expoName: "Hannover Messe 2026",
      boothNo: "Hall 14 · B22",
      contactName: "Klaus Weber",
      note: "现场确认需要 DN80/DN100 316L 样品，周三前发报价单与 PED 证书",
      author: "anner",
    });

    // Second company: misclassified sanitary faucet company to test false_positive feedback
    await runtime.db.upsertAccount({
      rootDomain: "badshop-faucets.de",
      companyName: "BadShop Sanitär GmbH",
      websiteUrl: "https://badshop-faucets.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "b2c_shop",
      grade: "B",
      score: { total: 68, categoryFit: 65, oemPotential: 70, volumeFit: 68, dmuReachability: 60 },
      sources: ["keyword_search"],
      status: "qualified",
      summary: "Retail bathroom Badarmaturen and shower faucet store.",
    });

    // 1. Multi-dimensional filtering & 4-strip distribution
    const multiOnly = await hub.listAccountsAdvanced({
      countryCodes: ["DE"],
      grades: ["A"],
      hasVerifiedDmu: true,
      multiSourceOnly: true,
    });
    expect(multiOnly.accounts).toHaveLength(1);
    expect(multiOnly.accounts[0]?.rootDomain).toBe("vortex-valves.de");
    expect(multiOnly.accounts[0]?.multiSourceUpgraded).toBe(true);
    expect(multiOnly.distribution.total).toBe(2);
    expect(multiOnly.distribution.byCountry["DE"]).toBe(2);
    expect(multiOnly.distribution.byGrade.A).toBe(1);
    expect(multiOnly.distribution.autoSendDmuContacts).toBe(1);

    // 2. Single-customer 360° panoramic archive
    const archive = await hub.getCompany360Archive("vortex-valves.de");
    expect(archive).not.toBeNull();
    expect(archive!.multiSourceUpgraded).toBe(true);
    expect(archive!.sourceBatches.some((b) => b.batchId === "expo_hannover_2026")).toBe(true);
    expect(archive!.evidence.items.length).toBeGreaterThanOrEqual(1);
    expect(archive!.dmuVerificationSummary.autoSendCount).toBe(1);
    expect(archive!.dmuVerificationSummary.topConfidence).toBe(94);
    expect(archive!.expoNotes.length).toBeGreaterThanOrEqual(2); // batch card + manual booth note
    expect(archive!.timeline.some((e) => e.kind === "expo_note_added")).toBe(true);
    expect(archive!.timeline.some((e) => e.kind === "dmu_verified")).toBe(true);
    expect(archive!.timeline.some((e) => e.kind === "evidence_captured")).toBe(true);
    expect(archive!.fileEntries.some((f) => f.path === "pages/impressum.md")).toBe(true);

    // Native file reader + path traversal guard
    const impressumFile = await hub.readCompanyFile("vortex-valves.de", "pages/impressum.md");
    expect(impressumFile?.content).toContain("DE294810224");
    await expect(hub.readCompanyFile("vortex-valves.de", "../../icp/icp.json")).rejects.toThrow(/traversal/i);

    // Batch action: add vortex-valves.de to Radar Watchlist
    const batchRes = await hub.executeBatchAction({
      domains: ["vortex-valves.de"],
      action: "add_to_radar",
      radarCategory: "key_account",
      radarCheckIntervalHours: 12,
      actor: "anner",
    });
    expect(batchRes.succeeded).toEqual(["vortex-valves.de"]);
    const archiveAfterRadar = await hub.getCompany360Archive("vortex-valves.de");
    expect(archiveAfterRadar?.radar.watched).toBe(true);

    // 3. DoD #3: One-click "误放 (false_positive)" feedback -> persists dual-compatible rule into ICP rule repo!
    const fpResult = await hub.submitAccountFeedback("badshop-faucets.de", {
      feedbackType: "false_positive",
      userReason: '这是民用卫浴水龙头网店，包含 "Badarmaturen"，非工业阀门买家',
      autoAccept: true,
      syncScannedLedger: true,
      actor: "anner",
    });
    expect(fpResult).not.toBeNull();
    expect(fpResult!.previousGrade).toBe("B");
    expect(fpResult!.account.grade).toBe("D");
    expect(fpResult!.account.status).toBe("disqualified");
    expect(fpResult!.icpUpdated).toBe(true);
    expect(fpResult!.rule.proposedAction).toBe("add_exclusion_keyword");
    expect(fpResult!.rule.proposedValue).toBe("Badarmaturen");

    // Verify BOTH @fta/s0-playbook AND @fta/core read the persisted rule & updated ICP cleanly!
    const s0Service = new S0PlaybookService(dataDir);
    const s0Rules = await s0Service.listFeedbackRules();
    expect(s0Rules.some((r) => r.domain === "badshop-faucets.de" && r.proposedValue === "Badarmaturen")).toBe(true);
    const s0Icp = await s0Service.getIcpProfile();
    expect(s0Icp.icp.channelTier.competitorExclusionKeywords).toContain("Badarmaturen");

    const coreRules = await runtime.db.listFeedbackRules();
    expect(coreRules.some((r) => r.rootDomain === "badshop-faucets.de" && r.accepted && r.proposedRule === "Badarmaturen")).toBe(true);
    const coreIcp = await runtime.db.getIcpProfile();
    expect(coreIcp.scoringAndRules.excludeKeywords).toContain("Badarmaturen");

    // Also test "误杀 (false_negative)" revival feedback
    const fnResult = await hub.submitAccountFeedback("badshop-faucets.de", {
      feedbackType: "false_negative",
      newGrade: "B",
      userReason: '实际旗下有工业流体事业部，含 "Prozessventile" 采购需求',
      autoAccept: true,
      syncScannedLedger: true,
      actor: "anner",
    });
    expect(fnResult!.account.grade).toBe("B");
    expect(fnResult!.account.status).toBe("qualified");
    expect(fnResult!.rule.proposedAction).toBe("add_boost_signal");
    expect(fnResult!.rule.proposedValue).toBe("Prozessventile");
    expect((await runtime.cache.checkScannedDomain("badshop-faucets.de"))?.verdict).toBe("qualified_buyer");
  });
});
