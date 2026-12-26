import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CORE_COLLECTIONS,
  FileWorkspaceDb,
  MigrationRunner,
  ThreeTierCacheService,
} from "@fta/core";

describe("File Workspace DB, 12-Collection Migrations & 3-Tier Cache", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-db-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("migrates all 12 core collections up, rolls back cleanly, and re-migrates idempotently", async () => {
    const runner = new MigrationRunner(tmpDir);

    const before = await runner.getStatus();
    expect(before.currentVersion).toBe(0);
    expect(before.pending.length).toBe(3);

    const up1 = await runner.up();
    expect(up1.currentVersion).toBe(3);
    expect(up1.appliedNow.length).toBe(3);
    for (const col of CORE_COLLECTIONS) {
      expect(up1.collections).toContain(col);
    }

    // Idempotent second up()
    const up2 = await runner.up();
    expect(up2.appliedNow).toEqual([]);
    expect(up2.currentVersion).toBe(3);

    // Partial rollback (1 step: removes cache migration)
    const down1 = await runner.down(1);
    expect(down1.currentVersion).toBe(2);
    expect(down1.rolledBack).toEqual(["0003_init_three_tier_cache_and_ledger"]);
    expect(down1.collections).not.toContain("cache");

    // Full rollback to v0
    const downAll = await runner.down(5);
    expect(downAll.currentVersion).toBe(0);
    expect(downAll.collections).toEqual([]);

    // Re-migrate cleanly to latest
    const upAgain = await runner.up();
    expect(upAgain.currentVersion).toBe(3);
    expect(upAgain.collections.length).toBe(CORE_COLLECTIONS.length);
  });

  it("persists all 10+ business entities, enforces DMU 85/55 gates, monotonic grade upgrade & IMAP circuit breaker", async () => {
    const db = new FileWorkspaceDb(tmpDir);
    await db.init();
    const now = new Date().toISOString();

    // 1. Account creation + monotonic grade merge (B -> A, then C attempt stays A)
    const acc1 = await db.upsertAccount({
      rootDomain: "https://www.Vortex-Valves.de/en/products",
      companyName: "Vortex Industrial Valves GmbH",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "brand_owner",
      grade: "B",
      score: { total: 78, categoryFit: 85, oemPotential: 80, volumeFit: 75, dmuReachability: 70 },
      sources: ["keyword_search"],
      certifications: ["CE", "PED"],
      icebreakerReason: "Recently launched 316L sanitary valve line matching our ISO 9001 capacity.",
    });
    expect(acc1.rootDomain).toBe("vortex-valves.de");
    expect(acc1.grade).toBe("B");

    const accUpgraded = await db.upsertAccount({
      rootDomain: "vortex-valves.de",
      grade: "A",
      sources: ["expo_booth_qr"],
      score: { total: 94, categoryFit: 95, oemPotential: 92, volumeFit: 90, dmuReachability: 96 },
    });
    expect(accUpgraded.grade).toBe("A");
    expect(accUpgraded.sources).toEqual(["keyword_search", "expo_booth_qr"]);

    const accNoDowngrade = await db.upsertAccount({
      rootDomain: "vortex-valves.de",
      grade: "C",
    });
    expect(accNoDowngrade.grade).toBe("A");

    // 2. Contacts — 采购决策人 (DMU) role classification + 85/55 verification gates
    const dmuHead = await db.upsertDmuContact("vortex-valves.de", {
      fullName: "Klaus Weber",
      title: "Head of Procurement",
      email: "k.weber@vortex-valves.de",
      discoveryLevel: "L1_legal_page",
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mail.vortex-valves.de"],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: "valid",
        isCatchAll: false,
        confidenceScore: 94,
        gateDecision: "hard_blocked", // overridden deterministically to auto_send
      },
      evidenceRefs: ["https://vortex-valves.de/impressum"],
    });
    expect(dmuHead.normalizedRole).toBe("head_of_procurement");
    expect(dmuHead.dmuPriority).toBe("primary_decision_maker");
    expect(dmuHead.dmuScore).toBeGreaterThanOrEqual(90);
    expect(dmuHead.verification.gateDecision).toBe("auto_send");

    const dmuCatchAll = await db.upsertDmuContact("vortex-valves.de", {
      fullName: "Anna Schmidt",
      title: "Category Manager",
      email: "a.schmidt@vortex-valves.de",
      discoveryLevel: "L4_pattern_inferred",
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mail.vortex-valves.de"],
        hasSpf: true,
        hasDmarc: false,
        g3SmtpChecked: true,
        smtpDeliverable: "catch_all",
        isCatchAll: true,
        confidenceScore: 72,
        gateDecision: "auto_send", // overridden deterministically to manual_review
      },
    });
    expect(dmuCatchAll.verification.gateDecision).toBe("manual_review");

    const dmuBlocked = await db.upsertDmuContact("vortex-valves.de", {
      fullName: "General Info",
      title: "Customer Service",
      email: "info@vortex-valves.de",
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: true,
        g2MxOk: true,
        mxHosts: [],
        hasSpf: false,
        hasDmarc: false,
        g3SmtpChecked: false,
        smtpDeliverable: "invalid",
        isCatchAll: false,
        confidenceScore: 30,
        gateDecision: "auto_send", // overridden deterministically to hard_blocked
      },
    });
    expect(dmuBlocked.dmuPriority).toBe("generic_inbox");
    expect(dmuBlocked.verification.gateDecision).toBe("hard_blocked");

    // 3. Evidence & cached page markdown
    await db.addEvidence("vortex-valves.de", {
      kind: "impressum_legal",
      sourceUrl: "https://vortex-valves.de/impressum",
      title: "Impressum",
      excerpt: "HRB 44210 Stuttgart · USt-IdNr DE298114021",
      matchedDimensions: ["geoAndBlocs", "complianceAndEsg"],
      capturedByAgent: "A2",
    });
    const savedMdPath = await db.saveCompanyPageMarkdown(
      "vortex-valves.de",
      "impressum",
      "# Impressum\nVortex Industrial Valves GmbH",
    );
    expect(savedMdPath).toContain("vortex-valves.de");

    // 4. Expo batch
    await db.saveExpoBatch({
      schemaVersion: 1,
      id: "expo_hannover_2026",
      expoName: "Hannover Messe 2026",
      expoDate: "2026-04-20",
      mode: "booth_qr_live",
      totalCards: 1,
      processedCards: 1,
      mergedExistingCount: 1,
      upgradedToACount: 1,
      status: "completed",
      cards: [],
      createdAt: now,
      updatedAt: now,
    });
    expect((await db.listExpoBatches()).length).toBe(1);

    // 5. Radar watchlist & snapshot
    await db.upsertWatchlistItem({
      id: "wl_vortex",
      rootDomain: "vortex-valves.de",
      companyName: "Vortex Industrial Valves GmbH",
      watchUrls: ["https://vortex-valves.de/news"],
      cadenceHours: 24,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.saveRadarSnapshot({
      schemaVersion: 1,
      id: "snap_001",
      rootDomain: "vortex-valves.de",
      watchUrl: "https://vortex-valves.de/news",
      contentSha256: "abc123",
      changed: true,
      signalType: "factory_expansion",
      severity: "high",
      diffSummary: "New 316L assembly wing announced for Q3.",
      capturedAt: now,
    });

    // 6 & 7. Outreach sequence + messages + atomic IMAP reply hard circuit breaker
    await db.saveSequence({
      schemaVersion: 1,
      id: "seq_vortex_01",
      rootDomain: "vortex-valves.de",
      contactId: dmuHead.id,
      contactEmail: "k.weber@vortex-valves.de",
      status: "in_progress",
      currentStepIndex: 1,
      timezone: "Europe/Berlin",
      sendWindowStart: "08:30",
      sendWindowEnd: "17:30",
      steps: [
        { stepKey: "D0", dayOffset: 0, channel: "email", subject: "316L Valve Supply", bodyText: "Hi Klaus", attachmentAssetIds: [], status: "sent", sentAt: now },
        { stepKey: "D3", dayOffset: 3, channel: "email", subject: "Follow-up", bodyText: "Checking in", attachmentAssetIds: [], status: "scheduled" },
        { stepKey: "D7", dayOffset: 7, channel: "email", subject: "Samples", bodyText: "Free sample", attachmentAssetIds: [], status: "pending" },
      ],
      createdAt: now,
      updatedAt: now,
    });
    await db.appendMessage({
      id: "msg_in_001",
      rootDomain: "vortex-valves.de",
      sequenceId: "seq_vortex_01",
      contactId: dmuHead.id,
      direction: "inbound",
      channel: "email",
      from: "k.weber@vortex-valves.de",
      to: "sales@ourfactory.com",
      subject: "Re: 316L Valve Supply",
      bodyText: "Please send your DN50 316L quote and CE certificates.",
      attachments: [],
      deliveryStatus: "received",
      sentOrReceivedAt: now,
    });

    const broken = await db.circuitBreakSequenceByReply("vortex-valves.de", "msg_in_001", "positive_rfq");
    expect(broken?.status).toBe("replied_circuit_broken");
    expect(broken?.steps[0]?.status).toBe("sent");
    expect(broken?.steps[1]?.status).toBe("cancelled_by_reply");
    expect(broken?.steps[2]?.status).toBe("cancelled_by_reply");

    // 8 & 9. ICP + Company profile + PDF Assets
    const icp = await db.saveIcpProfile({
      benchmarkUrls: ["https://vortex-valves.de"],
    });
    expect(icp.benchmarkUrls).toEqual(["https://vortex-valves.de"]);
    await db.addFeedbackRule({
      rootDomain: "fake-peer.cn",
      feedbackType: "false_positive",
      userNote: "Peer Chinese factory with English site",
      proposedRule: "Exclude Zhejiang industrial park footer addresses",
      ruleCategory: "knockout",
      accepted: true,
    });
    await db.saveCompanyProfile({
      factoryCapacity: {
        companyName: "宁波精密阀门制造厂",
        englishName: "Ningbo Precision Valve Co.",
        entityType: "source_factory",
        monthlyCapacity: "50,000 pcs",
        industrialCluster: "Ningbo",
      },
    });
    await db.registerCompanyAsset({
      id: "asset_cat_2026",
      filename: "2026-316L-Valve-Catalog.pdf",
      storedPath: "company/assets/2026-316L-Valve-Catalog.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1_200_000,
      kind: "product_catalog",
      language: "en",
      skuTags: ["316L", "DN50"],
      uploadedAt: now,
    });

    // Rebuild index from disk and verify Page 07 distribution + 360 bundle
    const freshDb = new FileWorkspaceDb(tmpDir);
    const count = await freshDb.rebuildIndex();
    expect(count).toBe(1);

    const dist = await freshDb.getDistributionStats();
    expect(dist.total).toBe(1);
    expect(dist.byGrade.A).toBe(1);
    expect(dist.byCountry.DE).toBe(1);
    expect(dist.totalDmuContacts).toBe(3);
    expect(dist.autoSendDmuContacts).toBe(1);

    const bundle = await freshDb.getCompany360("vortex-valves.de");
    expect(bundle).not.toBeNull();
    expect(bundle!.dmuContacts.contacts.length).toBe(3);
    expect(bundle!.evidence.items.length).toBe(1);
    expect(bundle!.messages.length).toBe(1);
    expect(bundle!.radarSnapshots.length).toBe(1);
    expect(bundle!.files).toContain("profile.json");
    expect(bundle!.files).toContain("dmu-contacts.json");
  });

  it("caches search/pages/registry/mx and prevents redundant scans via scanned-domains.jsonl", async () => {
    const cache = new ThreeTierCacheService(tmpDir);

    await cache.setSearch("tinyfish_search", "Kugelhahn 316L Großhandel", [
      { title: "Vortex Valves", url: "https://vortex-valves.de", snippet: "German brand" },
    ]);
    const searchHit = await cache.getSearch("tinyfish_search", "kugelhahn 316l großhandel");
    expect(searchHit?.results.length).toBe(1);

    await cache.setPage("https://vortex-valves.de/impressum", "# Impressum", {
      provider: "tinyfish_fetch",
      title: "Impressum",
    });
    const pageHit = await cache.getPage("https://vortex-valves.de/impressum");
    expect(pageHit?.markdown).toBe("# Impressum");

    await cache.setRegistry("eu_vies", "DE298114021", { valid: true, name: "Vortex GmbH" });
    expect((await cache.getRegistry("eu_vies", "DE298114021"))?.data).toEqual({
      valid: true,
      name: "Vortex GmbH",
    });

    await cache.setMx("vortex-valves.de", {
      mxOk: true,
      mxHosts: ["mx1.vortex-valves.de"],
      hasSpf: true,
      hasDmarc: true,
    });
    expect((await cache.getMx("https://www.vortex-valves.de/about"))?.mxOk).toBe(true);

    await cache.recordScannedDomain("peer-factory.cn", "peer_factory", "Matched Chinese OEM footer", "A2");
    const ledgerHit = await cache.checkScannedDomain("https://www.peer-factory.cn");
    expect(ledgerHit?.verdict).toBe("peer_factory");

    const stats = await cache.getStats();
    expect(stats.searchEntries).toBe(1);
    expect(stats.pageEntries).toBe(1);
    expect(stats.registryEntries).toBe(1);
    expect(stats.mxEntries).toBe(1);
    expect(stats.scannedDomainsCount).toBe(1);
    expect(stats.sessionHits.scannedDomains).toBe(1);
    expect(stats.estimatedSavedUsd).toBeGreaterThan(0);
  });
});
