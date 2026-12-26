import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import {
  ExpoOrchestrator,
  PUBLIC_WEBMAIL_DOMAINS,
  VisionSlotGuardrailError,
  buildWhatsappLink,
  extractBusinessCardMultimodal,
  isPublicWebmailDomain,
  isVisionCapableModel,
  normalizePhoneToE164,
  parseXlsxRows,
  resolveVisionLlmChain,
  type RawCardImageInput,
  type RawMultimodalCardPayload,
} from "../src/index.js";

function makeSyntheticJpeg(seed: number): Buffer {
  // Valid JPEG SOI + APP0 + payload bytes + EOI (distinct SHA-256 per seed)
  const payload = Buffer.from(`SKEWED-MULTILINGUAL-CARD-${seed}-${"X".repeat(64)}`, "utf8");
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    payload,
    Buffer.from([0xff, 0xd9]),
  ]);
}

/**
 * Minimal pure-TS ZIP archive builder for constructing real OOXML .xlsx test fixtures.
 */
function buildStoredZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // Standard CRC-32 table
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const rawBuf = Buffer.from(f.content, "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt32LE(offset, 42);

    centralParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildTestXlsx(rows: string[][]): Buffer {
  const sharedStrings: string[] = [];
  const ssMap = new Map<string, number>();
  const intern = (s: string): number => {
    const existing = ssMap.get(s);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(s);
    ssMap.set(s, idx);
    return idx;
  };

  const escapeXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const rowXml = rows
    .map((r, rIdx) => {
      const cells = r
        .map((val, cIdx) => {
          const colLetter = String.fromCharCode(65 + cIdx);
          const idx = intern(val);
          return `<c r="${colLetter}${rIdx + 1}" t="s"><v>${idx}</v></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join("");

  const ssXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
${sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("")}
</sst>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
</worksheet>`;

  return buildStoredZip([
    { name: "xl/sharedStrings.xml", content: ssXml },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
  ]);
}

describe("@fta/expo-engine — D3.1 Scenario 2 Backend (Multimodal Card Recognition, Exhibitor Scraper & Domain Merge)", () => {
  let tmpDir: string;
  let runtime: FtaRuntime;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-expo-engine-test-"));
    runtime = new FtaRuntime({
      dataDir: tmpDir,
      masterKey: "test-master-key-for-expo-engine-32bytes!",
      jwtSecret: "test-jwt-secret-for-expo-engine-32bytes!",
    });
    await runtime.ensureInitialized();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("enforces Gate-2 Vision Slot Routing Guardrail (rejects text-only slots & never falls back to standalone OCR)", async () => {
    expect(isVisionCapableModel("openai", "gpt-4o")).toBe(true);
    expect(isVisionCapableModel("anthropic", "claude-3-5-sonnet-latest")).toBe(true);
    expect(isVisionCapableModel("google", "gemini-2.0-flash")).toBe(true);
    expect(isVisionCapableModel("deepseek", "deepseek-chat")).toBe(false);
    expect(isVisionCapableModel("deepseek", "deepseek-reasoner")).toBe(false);
    expect(PUBLIC_WEBMAIL_DOMAINS.size).toBeGreaterThanOrEqual(120);
    expect(isPublicWebmailDomain("gmail.com")).toBe(true);
    expect(isPublicWebmailDomain("gmx.de")).toBe(true);
    expect(isPublicWebmailDomain("vortex-valves.de")).toBe(false);

    // Configure Page 10 with ONLY a text-only DeepSeek slot bound to boothLiveSlotId
    await runtime.providers.updateConfig(
      {
        llmSlots: [
          {
            id: "slot-deepseek-text",
            name: "DeepSeek Chat",
            kind: "deepseek",
            defaultModel: "deepseek-chat",
            enabled: true,
            priority: 1,
            dailyBudgetUsd: 5,
            secretRef: "llm.deepseek",
          },
        ],
        roleRouting: { boothLiveSlotId: "slot-deepseek-text" },
      },
      { "llm.deepseek": "sk-test-deepseek-key" },
    );

    const resolved1 = await resolveVisionLlmChain(runtime.providers);
    expect(resolved1.slots).toHaveLength(0);
    expect(resolved1.rejectedSlots).toHaveLength(1);
    expect(resolved1.rejectedSlots[0].slotId).toBe("slot-deepseek-text");

    await expect(
      extractBusinessCardMultimodal({
        taskId: "batch_guardrail",
        cardId: "card_01",
        expoName: "Hannover Messe 2026",
        images: [{ data: makeSyntheticJpeg(1).toString("base64"), mimeType: "image/jpeg" }],
        db: runtime.db,
        providers: runtime.providers,
        eventBus: runtime.eventBus,
      }),
    ).rejects.toThrow(VisionSlotGuardrailError);

    // Now add a vision-capable GPT-4o slot & bind boothLiveSlotId -> resolves cleanly
    await runtime.providers.updateConfig(
      {
        llmSlots: [
          {
            id: "slot-deepseek-text",
            name: "DeepSeek Chat",
            kind: "deepseek",
            defaultModel: "deepseek-chat",
            enabled: true,
            priority: 1,
            dailyBudgetUsd: 5,
            secretRef: "llm.deepseek",
          },
          {
            id: "slot-openai-vision",
            name: "GPT-4o Vision",
            kind: "openai",
            defaultModel: "gpt-4o",
            enabled: true,
            priority: 2,
            dailyBudgetUsd: 10,
            secretRef: "llm.openai",
          },
        ],
        roleRouting: { boothLiveSlotId: "slot-openai-vision" },
      },
      { "llm.openai": "sk-test-openai-vision" },
    );

    const resolved2 = await resolveVisionLlmChain(runtime.providers);
    expect(resolved2.slots).toHaveLength(1);
    expect(resolved2.slots[0].slotId).toBe("slot-openai-vision");
    expect(resolved2.slots[0].model).toBe("gpt-4o");
  });

  it("DoD #1 & #3: concurrently processes 30 skewed multilingual cards (concurrency=6), resolves missing websites via 2-level fallback, deduplicates duplicates, quick-fixes <80 fields, and 100% merges/upgrades existing D2 accounts monotonically", async () => {
    // 1. Seed 2 existing D2 cold-outreach accounts (to verify 100% domain merge & monotonic upgrade!)
    await runtime.db.upsertAccount({
      rootDomain: "vortex-valves.de",
      companyName: "Vortex Industrial Valves GmbH",
      websiteUrl: "https://vortex-valves.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "regional_distributor",
      grade: "B",
      score: { total: 72, categoryFit: 76, oemPotential: 70, volumeFit: 72, dmuReachability: 68 },
      sources: ["keyword_search"],
      status: "qualified",
      summary: "D2 cold search found German industrial ball valve distributor.",
      tags: ["german-valves"],
    });
    await runtime.db.addEvidence("vortex-valves.de", {
      kind: "official_page",
      sourceUrl: "https://vortex-valves.de/products",
      title: "D2 Historical Official Evidence",
      excerpt: "DN50-DN200 316L Stainless Steel Ball Valves DIN/EN.",
      matchedDimensions: ["category_fit"],
      capturedByAgent: "A2",
    });
    await runtime.db.upsertDmuContact("vortex-valves.de", {
      fullName: "Hans Mueller",
      title: "Managing Director",
      email: "h.mueller@vortex-valves.de",
      discoveryLevel: "L1_legal_page",
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mx.vortex-valves.de"],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: false,
        smtpDeliverable: "skipped",
        isCatchAll: false,
        confidenceScore: 88,
        gateDecision: "auto_send",
      },
    });

    // Existing Grade A account — must NEVER be downgraded even if incoming S2 score is low!
    await runtime.db.upsertAccount({
      rootDomain: "apex-hydro.de",
      companyName: "Apex Hydro Systems GmbH",
      websiteUrl: "https://apex-hydro.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "brand_owner",
      grade: "A",
      score: { total: 91, categoryFit: 92, oemPotential: 90, volumeFit: 89, dmuReachability: 92 },
      sources: ["keyword_search"],
      status: "qualified",
      summary: "Top-tier German OEM valve brand.",
    });

    // 2. Build 30 realistic skewed/glared multilingual cards + 1 duplicate photo (31 total inputs -> 30 unique + 1 deduped)
    const fixtures = new Map<string, RawMultimodalCardPayload>();
    const rawCards: RawCardImageInput[] = [];

    const multilingualTemplates: Array<{
      lang: string;
      cc: string;
      phonePrefix: string;
      title: string;
    }> = [
      { lang: "de", cc: "DE", phonePrefix: "+49 (0) 170 ", title: "Head of Procurement" },
      { lang: "en", cc: "GB", phonePrefix: "+44 7700 ", title: "Purchasing Director" },
      { lang: "fr", cc: "FR", phonePrefix: "+33 6 ", title: "Directeur Achats" },
      { lang: "es", cc: "ES", phonePrefix: "+34 612 ", title: "Category Manager" },
      { lang: "ja", cc: "JP", phonePrefix: "+81 90-", title: "Global Sourcing Manager" },
      { lang: "ar", cc: "AE", phonePrefix: "+971 50 ", title: "VP Supply Chain" },
    ];

    for (let i = 1; i <= 30; i++) {
      const cardId = `card_${String(i).padStart(2, "0")}`;
      const tpl = multilingualTemplates[(i - 1) % multilingualTemplates.length];

      let payload: RawMultimodalCardPayload;
      if (i === 1) {
        // Hits existing D2 Grade B account (vortex-valves.de) -> MUST merge + upgrade B -> A (+15 boost)!
        payload = {
          fullName: "Klaus Weber",
          title: "Head of Procurement",
          company: "Vortex Industrial Valves GmbH",
          email: "k.weber@vortex-valves.de",
          phone: "+49 (0) 170 9876543",
          website: "www.vortex-valves.de",
          countryCode: "DE",
          language: "de",
          boothNo: "Hall 8 B24",
          confidence: { fullName: 96, title: 95, company: 97, email: 96, phoneOrWhatsapp: 94, website: 98 },
        };
      } else if (i === 2) {
        // Concurrent second card for SAME company (vortex-valves.de) -> tests mutex serialization & 2nd contact merge
        payload = {
          fullName: "Sabine Richter",
          title: "R&D Valve Engineer",
          company: "Vortex Industrial Valves GmbH",
          email: "s.richter@vortex-valves.de",
          phone: "+49 171 2233445",
          website: "https://vortex-valves.de",
          countryCode: "DE",
          language: "de",
          confidence: { fullName: 93, title: 91, company: 96, email: 95, phoneOrWhatsapp: 92, website: 97 },
        };
      } else if (i === 3) {
        // Hits existing D2 Grade A account (apex-hydro.de) with weak S2 backcheck -> MUST stay Grade A (monotonic)!
        payload = {
          fullName: "Stefan Braun",
          title: "Technical Buyer",
          company: "Apex Hydro Systems GmbH",
          email: "s.braun@apex-hydro.de",
          phone: "+49 172 3344556",
          website: "apex-hydro.de",
          countryCode: "DE",
          language: "de",
          confidence: { fullName: 95, title: 92, company: 95, email: 94, phoneOrWhatsapp: 93, website: 95 },
        };
      } else if (i === 4) {
        // Missing website -> Level 1 corporate email domain auto-completion!
        payload = {
          fullName: "Erik Lindqvist",
          title: "Procurement Director",
          company: "Nordic Flow Control AB",
          email: "e.lindqvist@nordic-flow-control.se",
          phone: "+46 70 123 4567",
          website: undefined,
          countryCode: "SE",
          language: "en",
          confidence: { fullName: 92, title: 90, company: 93, email: 94, phoneOrWhatsapp: 90, website: 0 },
        };
      } else if (i === 5) {
        // Missing website + public Gmail -> skips webmail blacklist -> Level 2 company search fallback!
        payload = {
          fullName: "Marco Rossi",
          title: "Purchasing Manager",
          company: "Milano Hydraulic Fittings Srl",
          email: "marco.rossi.buyer@gmail.com",
          phone: "+39 338 5566778",
          website: undefined,
          countryCode: "IT",
          language: "it",
          confidence: { fullName: 91, title: 89, company: 92, email: 90, phoneOrWhatsapp: 89, website: 0 },
        };
      } else if (i === 6) {
        // Glared card with invalid RFC email & <80 confidence + unresolved domain -> MUST trigger yellow-box quick-fix!
        payload = {
          fullName: "J. K?ller",
          title: "Buyer",
          company: "Unknown Glare Co",
          email: "jk..broken@@glare",
          phone: "+49 176 4455667",
          website: undefined,
          countryCode: "DE",
          language: "de",
          confidence: { fullName: 62, title: 75, company: 68, email: 88, phoneOrWhatsapp: 85, website: 0 },
          warnings: ["Strong booth spotlight glare across email and name line"],
        };
      } else {
        const domain = `buyer-corp-${i}.${tpl.cc.toLowerCase() === "gb" ? "co.uk" : tpl.cc.toLowerCase() === "us" ? "com" : tpl.cc.toLowerCase()}`;
        payload = {
          fullName: `Contact Person ${i}`,
          title: tpl.title,
          company: `Global Buyer Corp ${i} Ltd`,
          email: `buyer${i}@${domain}`,
          phone: `${tpl.phonePrefix}${String(1000000 + i * 137).slice(0, 7)}`,
          website: `https://www.${domain}`,
          countryCode: tpl.cc,
          language: tpl.lang,
          confidence: { fullName: 92, title: 88, company: 94, email: 93, phoneOrWhatsapp: 90, website: 95 },
        };
      }

      fixtures.set(cardId, payload);
      rawCards.push({
        id: cardId,
        fileName: `${cardId}.jpg`,
        imageData: makeSyntheticJpeg(i),
        // Card 10 tests dual-side (front + back) business card sent in one multimodal turn!
        backImageData: i === 10 ? makeSyntheticJpeg(1010) : undefined,
        boothNotes: i === 1 ? "关注 316L 高压球阀，嫌现有德企交期 10 周太慢" : undefined,
      });
    }

    // Add 31st card as an exact byte-for-byte duplicate of Card 1 -> MUST be SHA-256 deduplicated!
    rawCards.push({
      id: "card_31_dup",
      fileName: "card_01_duplicate.jpg",
      imageData: makeSyntheticJpeg(1),
    });

    let activeConcurrent = 0;
    let peakConcurrency = 0;
    let visionCalls = 0;
    let card10ImageCount = 0;

    const orchestrator = new ExpoOrchestrator(runtime, {
      skipEmailVerification: true,
      visionExtractor: async ({ cardId, images }) => {
        visionCalls += 1;
        activeConcurrent += 1;
        peakConcurrency = Math.max(peakConcurrency, activeConcurrent);
        if (cardId === "card_10") card10ImageCount = images.length;
        await new Promise((r) => setTimeout(r, 15));
        activeConcurrent -= 1;
        return {
          visionSlotId: "slot-gpt4o-vision",
          raw: fixtures.get(cardId)!,
        };
      },
      dnsLookup: async (hostname) => ({
        ok: hostname === "nordic-flow-control.se" || hostname.startsWith("buyer-corp-") || hostname.endsWith(".de"),
        latencyMs: 5,
      }),
      domainSearchFallback: async ({ companyName }) => {
        if (companyName.includes("Milano Hydraulic")) {
          return [
            { title: "LinkedIn Noise", url: "https://www.linkedin.com/company/milano-hydraulic" },
            { title: "Milano Hydraulic Official", url: "https://www.milano-hydraulic.it/en" },
          ];
        }
        return [];
      },
      siteBackcheck: async ({ rootDomain, companyName, countryCode }) => {
        if (rootDomain === "apex-hydro.de") {
          // Deliberately low S2 score (55, C) to prove monotonic grade protection on existing Grade A account!
          return {
            alive: true,
            companyName,
            countryCode,
            channelTier: "wholesaler_stockist",
            score: 55,
            grade: "C",
            summary: "Minimal web footprint",
          };
        }
        return {
          alive: true,
          companyName,
          countryCode,
          channelTier: "regional_distributor",
          score: 70,
          grade: "B",
          summary: `Verified B2B distributor (${rootDomain})`,
          productCategories: ["industrial ball valves"],
          certifications: ["ISO 9001", "PED"],
        };
      },
    });

    const batch = await orchestrator.createAndRunCardBatch({
      expoName: "Hannover Messe 2026",
      expoDate: "2026-12-27",
      concurrency: 6,
      cards: rawCards,
    });

    // Verify batch completion, bounded concurrency, dual-side image count, & SHA-256 dedup
    expect(batch.status).toBe("completed");
    expect(batch.totalCards).toBe(31);
    expect(batch.duplicateSkippedCount).toBe(1);
    expect(visionCalls).toBe(30); // Duplicate card #31 skipped before vision LLM!
    expect(peakConcurrency).toBeGreaterThanOrEqual(4);
    expect(peakConcurrency).toBeLessThanOrEqual(6);
    expect(card10ImageCount).toBe(2); // Front + Back sent together!

    // Verify Card 1 & Card 2 merged concurrently into existing D2 account vortex-valves.de and upgraded B -> A (with idempotent single +15 boost!)
    const card1 = batch.cards.find((c) => c.id === "card_01")!;
    const card2 = batch.cards.find((c) => c.id === "card_02")!;
    expect(card1.matchedRootDomain).toBe("vortex-valves.de");
    expect(card2.matchedRootDomain).toBe("vortex-valves.de");
    expect(card1.mergedExistingAccount).toBe(true);
    expect(card2.mergedExistingAccount).toBe(true);
    expect(card1.grade).toBe("A");
    expect(card2.grade).toBe("A");
    // Exactly the first card to acquire the per-domain mutex performed the B -> A transition;
    // the second card saw the already-upgraded A account and did not double-stack +15.
    const vortexCards = [card1, card2];
    expect(vortexCards.filter((c) => c.upgradedGrade && c.previousGrade === "B")).toHaveLength(1);
    expect(card1.totalScore).toBe(87); // 72 + 15 = 87 (no double boost!)
    expect(card2.totalScore).toBe(87);
    expect(card1.whatsappE164).toBe("+491709876543");
    expect(card1.whatsappLink).toBe("https://wa.me/491709876543");

    const vortex360 = await runtime.db.getCompany360("vortex-valves.de");
    expect(vortex360).not.toBeNull();
    expect(vortex360!.profile.grade).toBe("A");
    expect(vortex360!.profile.sources).toEqual(
      expect.arrayContaining(["keyword_search", "expo_batch_ocr", "expo_batch_card"]),
    );
    expect(vortex360!.profile.tags).toContain("多来源合并跃升");
    // Historical D2 evidence preserved alongside newly appended expo evidence!
    expect(vortex360!.evidence.items.some((e) => e.title === "D2 Historical Official Evidence")).toBe(true);
    expect(vortex360!.evidence.items.some((e) => e.kind === "expo_card_ocr")).toBe(true);
    // All 3 contacts preserved: Hans Mueller (D2) + Klaus Weber (Card 1) + Sabine Richter (Card 2)!
    expect(vortex360!.dmuContacts.contacts.length).toBe(3);
    const klaus = vortex360!.dmuContacts.contacts.find((c) => c.email === "k.weber@vortex-valves.de")!;
    expect(klaus.discoveryLevel).toBe("expo_card");
    expect(klaus.verification.confidenceScore).toBe(94);
    expect(klaus.verification.gateDecision).toBe("auto_send");
    // Expo note & image persisted in data/companies/vortex-valves.de/expo/
    const vortexNotes = await orchestrator.listCompanyExpoNotes("vortex-valves.de");
    expect(vortexNotes.length).toBe(2);
    expect(vortexNotes.some((n) => n.boothNotes.includes("316L 高压球阀"))).toBe(true);

    // Verify Card 3 (apex-hydro.de) NEVER downgraded from Grade A!
    const apexAccount = await runtime.db.getAccount("apex-hydro.de");
    expect(apexAccount!.grade).toBe("A");
    expect(apexAccount!.score.total).toBeGreaterThanOrEqual(91);

    // Verify Level-1 email domain completion (Card 4: nordic-flow-control.se)
    const card4 = batch.cards.find((c) => c.id === "card_04")!;
    expect(card4.domainResolution).toBe("email_domain");
    expect(card4.matchedRootDomain).toBe("nordic-flow-control.se");
    expect(card4.status).toBe("enriched");

    // Verify Level-2 company search fallback (Card 5: Gmail skipped -> milano-hydraulic.it)
    const card5 = batch.cards.find((c) => c.id === "card_05")!;
    expect(card5.domainResolution).toBe("search_fallback");
    expect(card5.matchedRootDomain).toBe("milano-hydraulic.it");
    expect(card5.status).toBe("enriched");

    // Verify <80 yellow-box quick-fix detection & RFC 5322 email clamp (Card 6)
    const card6 = batch.cards.find((c) => c.id === "card_06")!;
    expect(card6.needsQuickFix).toBe(true);
    expect(card6.confidence!.email).toBeLessThanOrEqual(45);
    expect(card6.lowConfidenceFields).toEqual(
      expect.arrayContaining(["fullName", "company", "email"]),
    );
    expect(card6.domainResolution).toBe("unresolved");

    // Verify 3-second Quick-Fix resolves & merges Card 6 immediately!
    const fixed = await orchestrator.quickFixCard(batch.id, "card_06", {
      extractedName: "Juergen Keller",
      extractedCompany: "Keller Armaturen GmbH",
      extractedEmail: "j.keller@keller-armaturen.de",
      extractedWebsite: "https://keller-armaturen.de",
      boothNotes: "Need DN80 flanged ball valves Q2 delivery",
      rerunEnrichment: true,
    });
    expect(fixed.merged).toBe(true);
    expect(fixed.card.needsQuickFix).toBe(false);
    expect(fixed.card.matchedRootDomain).toBe("keller-armaturen.de");
    expect(fixed.card.status).toBe("enriched");
    const kellerAcct = await runtime.db.getAccount("keller-armaturen.de");
    expect(kellerAcct).not.toBeNull();
    expect(kellerAcct!.summary).toContain("DN80 flanged ball valves");
  });

  it("DoD #2: scrapes foreign trade show exhibitor URLs (HTML table + pagination + SPA TinyAgent escalation) and Excel (.xlsx) / CSV files into S2 backcheck", async () => {
    // Spin up a realistic mock Trade Show Exhibitor Directory HTTP server (Page 1 + Page 2 + SPA page)
    const server = http.createServer((req, res) => {
      if (req.url === "/exhibitors?page=1") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`
          <html>
            <head><title>Valve World Expo 2026 Exhibitor Directory</title></head>
            <body>
              <table>
                <tr><th>Exhibitor</th><th>Booth</th><th>Country</th><th>Category</th><th>Website</th></tr>
                <tr>
                  <td>RheinValve Engineering GmbH</td>
                  <td>Hall 3 / D12</td>
                  <td>Germany</td>
                  <td>High Pressure Ball Valves</td>
                  <td><a href="https://rheinvalve.de">rheinvalve.de</a></td>
                </tr>
                <tr>
                  <td>Alpine Fluid Controls AG</td>
                  <td>Hall 3 / E05</td>
                  <td>Switzerland</td>
                  <td>Actuators & Control Valves</td>
                  <td></td>
                </tr>
              </table>
              <a rel="next" href="/exhibitors?page=2">Next</a>
            </body>
          </html>
        `);
        return;
      }
      if (req.url === "/exhibitors?page=2") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`
          <html>
            <body>
              <table>
                <tr><th>Company</th><th>Stand</th><th>Country</th><th>Product</th><th>URL</th></tr>
                <tr>
                  <td>Benelux Process Valves BV</td>
                  <td>Hall 4 / A18</td>
                  <td>Netherlands</td>
                  <td>Cryogenic Valves</td>
                  <td>https://benelux-valves.nl</td>
                </tr>
              </table>
            </body>
          </html>
        `);
        return;
      }
      if (req.url === "/spa-exhibitors") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body><div id="root"></div><script>/* SPA bundle */</script></body></html>`);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const orchestrator = new ExpoOrchestrator(runtime, {
        skipEmailVerification: true,
        domainSearchFallback: async ({ companyName }) => {
          if (companyName.includes("Alpine Fluid")) {
            return [{ title: "Alpine Fluid Controls", url: "https://alpine-fluid.ch" }];
          }
          return [];
        },
        exhibitorCloudAgent: async ({ maxSteps, maxExhibitors }) => {
          expect(maxSteps).toBeLessThanOrEqual(5);
          expect(maxExhibitors).toBeLessThanOrEqual(100);
          return [
            {
              companyName: "SPA Dynamic Valves Corp",
              boothNo: "Hall 9 / C02",
              country: "Germany",
              category: "Gate Valves",
              websiteUrl: "https://spa-valves.de",
            },
          ];
        },
        siteBackcheck: async ({ rootDomain, companyName, countryCode }) => ({
          alive: true,
          companyName,
          countryCode,
          channelTier: "importer",
          score: 74,
          grade: "B",
          summary: `S2 backcheck OK for ${rootDomain}`,
        }),
      });

      // 1. Multi-page HTML table scrape + missing-website search completion + S2 backcheck
      const urlRes = await orchestrator.scrapeAndEnrichExhibitors({
        expoName: "Valve World 2026",
        url: `${baseUrl}/exhibitors?page=1`,
        maxPages: 3,
      });

      expect(urlRes.scrapeMode).toBe("direct_html_table");
      expect(urlRes.escalatedToCloudAgent).toBe(false);
      expect(urlRes.totalExtracted).toBe(3);
      expect(urlRes.resolvedDomainCount).toBe(3);
      expect(urlRes.exhibitors.map((e) => e.matchedRootDomain)).toEqual(
        expect.arrayContaining(["rheinvalve.de", "alpine-fluid.ch", "benelux-valves.nl"]),
      );
      const rheinAcct = await runtime.db.getAccount("rheinvalve.de");
      expect(rheinAcct).not.toBeNull();
      expect(rheinAcct!.sources).toContain("expo_exhibitor");
      expect(rheinAcct!.grade).toBe("B"); // Exhibitor listing does NOT apply +15 face-to-face boost

      // 2. SPA directory auto-escalation to TinyFish TinyAgent
      const spaRes = await orchestrator.scrapeAndEnrichExhibitors({
        expoName: "Electronica 2026",
        url: `${baseUrl}/spa-exhibitors`,
      });
      expect(spaRes.scrapeMode).toBe("cloud_tinyagent");
      expect(spaRes.escalatedToCloudAgent).toBe(true);
      expect(spaRes.totalExtracted).toBe(1);
      expect(spaRes.exhibitors[0].matchedRootDomain).toBe("spa-valves.de");

      // 3. Committee Excel (.xlsx) upload parsing (pure-TS OOXML reader)
      const xlsxBuf = buildTestXlsx([
        ["Company Name", "Booth No", "Country", "Category", "Website", "Email"],
        ["Nordic Valves Oy", "Hall 5 / F11", "Finland", "Ball Valves", "https://nordic-valves.fi", "info@nordic-valves.fi"],
        ["Iberia Piping SL", "Hall 5 / F12", "Spain", "Check Valves", "iberia-piping.es", "compras@iberia-piping.es"],
      ]);
      const parsedRows = parseXlsxRows(xlsxBuf);
      expect(parsedRows).toHaveLength(3);

      const xlsxRes = await orchestrator.scrapeAndEnrichExhibitors({
        expoName: "Hannover Messe Committee List",
        fileName: "hannover-exhibitors.xlsx",
        fileBuffer: xlsxBuf,
      });
      expect(xlsxRes.scrapeMode).toBe("excel_upload");
      expect(xlsxRes.totalExtracted).toBe(2);
      expect(xlsxRes.resolvedDomainCount).toBe(2);
      expect(await runtime.db.getAccount("nordic-valves.fi")).not.toBeNull();
      expect(await runtime.db.getAccount("iberia-piping.es")).not.toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("executes WeChat Booth QR 55s live single-card pipeline: tailored proposal PDF + German WhatsApp script + atomic merge", async () => {
    await runtime.db.saveCompanyProfile({
      factoryCapacity: {
        companyName: "中阀精密制造有限公司",
        englishName: "SinoValve Precision Manufacturing Co., Ltd.",
        entityType: "source_factory",
        monthlyCapacity: "15,000 sets/month",
        industrialCluster: "Wenzhou, China",
        websiteUrl: "https://sinovalve-factory.com",
      },
      categoriesAndProcess: {
        coreCategories: ["Industrial Ball Valves", "Gate Valves"],
        flagshipModels: ["316L High-Pressure Floating Ball Valve DN50-DN200"],
        materialsAndSpecs: ["SS316L / CF8M", "PN63 / Class 600", "PTFE/RPTFE seats"],
        hsCodes: ["8481.80"],
      },
      tradeAndFlexibility: {
        cooperationModes: ["OEM", "ODM"],
        moq: "20 pcs",
        mov: "$3,000",
        sampleLeadTimeDays: 7,
        bulkLeadTimeDays: 25,
        supportedIncoterms: ["FOB", "CIF", "DDP"],
        overseasWarehouses: [],
      },
      certificationsAndAudits: {
        productCerts: ["CE/PED 2014/68/EU", "API 6D"],
        managementSystems: ["ISO 9001"],
        factoryAudits: ["TUV"],
        keyClientCases: [],
      },
      senderPersona: {
        senderName: "David Chen",
        senderTitle: "Export Director",
        communicationStyle: "engineering_consultant",
        signatureBlock: "David Chen | SinoValve Precision Manufacturing",
      },
    });

    const orchestrator = new ExpoOrchestrator(runtime, {
      skipEmailVerification: true,
      visionExtractor: async () => ({
        visionSlotId: "slot-gpt4o-vision",
        raw: {
          fullName: "Lukas Hartmann",
          title: "VP Supply Chain",
          company: "Hartmann Armaturen GmbH",
          email: "l.hartmann@hartmann-armaturen.de",
          phone: "+49 (0) 171 5544332",
          website: "https://hartmann-armaturen.de",
          countryCode: "DE",
          language: "de",
          confidence: { fullName: 97, title: 95, company: 98, email: 96, phoneOrWhatsapp: 95, website: 98 },
        },
      }),
      siteBackcheck: async () => ({
        alive: true,
        companyName: "Hartmann Armaturen GmbH",
        countryCode: "DE",
        channelTier: "regional_distributor",
        score: 78,
        grade: "B",
        summary: "German industrial valve distributor seeking backup EU/PED supplier.",
      }),
    });

    const liveRes = await orchestrator.runBoothLiveScan({
      expoName: "Valve World 2026",
      voiceNoteTranscript: "Needs 316L DN150 ball valves within 30 days, current supplier takes 10 weeks.",
      card: { imageData: makeSyntheticJpeg(99) },
    });

    expect(liveRes.card.status).toBe("pdf_ready");
    expect(liveRes.card.grade).toBe("A"); // 78 + 15 = 93 -> A!
    expect(liveRes.customPdfPath).toContain("companies/hartmann-armaturen.de/expo/proposal-");
    expect(liveRes.whatsappScript.length).toBeLessThanOrEqual(260);
    expect(liveRes.whatsappScript).toContain("Lukas");
    expect(liveRes.whatsappLink).toMatch(/^https:\/\/wa\.me\/491715544332\?text=/);

    // Verify valid PDF 1.4 binary on disk
    const pdfBuf = await fs.readFile(path.join(tmpDir, liveRes.customPdfPath!));
    const pdfStr = pdfBuf.toString("utf8");
    expect(pdfStr.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfStr).toContain("Hartmann Armaturen GmbH");
    expect(pdfStr).toContain("316L High-Pressure Floating Ball Valve");
    expect(pdfStr.trim().endsWith("%%EOF")).toBe(true);
  });

  it("validates E.164 normalization across international phone formats", () => {
    expect(normalizePhoneToE164("+49 (0) 170 123 4567", "DE")).toBe("+491701234567");
    expect(normalizePhoneToE164("0044 7700 900123", "GB")).toBe("+447700900123");
    expect(normalizePhoneToE164("090-1234-5678", "JP")).toBe("+819012345678");
    expect(normalizePhoneToE164("050 123 4567", "AE")).toBe("+971501234567");
    expect(buildWhatsappLink("+491701234567")).toBe("https://wa.me/491701234567");
  });
});
