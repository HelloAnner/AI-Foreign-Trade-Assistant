import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import { PdfAssetManager, S0FileStore } from "@fta/s0-playbook";
import {
  OUTREACH_LANGUAGE_LABELS,
  OutreachService,
  auditOutreachDraft,
  computeNextSendWindow,
  formatRedactedSmtpError,
  getLocalWallClock,
  normalizeWhatsappE164Digits,
  type OutreachLanguage,
  type SmtpSendPayload,
} from "../src/index.js";

const SAMPLE_MINIMAL_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf8",
);

async function seedCompanyAndAssets(runtime: FtaRuntime) {
  // 1) Supplier profile (S0-A) + 2 PDF assets
  await runtime.db.saveCompanyProfile({
    factoryCapacity: {
      companyName: "宁波锐流精密阀门厂",
      englishName: "Ningbo RuiFlow Precision Valves Co., Ltd.",
      entityType: "source_factory",
      monthlyCapacity: "18,000 valves/month",
      websiteUrl: "https://ruiflow-valves.com",
    },
    categoriesAndProcess: {
      coreCategories: ["316L Ball Valves", "Cryogenic Gate Valves"],
      flagshipModels: ["RF-316L-DN250 Ball Valve", "RF-PN40 Flanged Check Valve"],
      materialsAndSpecs: ["ASTM A351 CF8M / 316L", "EN 10204 3.1 traceable"],
      hsCodes: ["8481.80"],
    },
    tradeAndFlexibility: {
      cooperationModes: ["OEM", "ODM"],
      moq: "50 pcs",
      sampleLeadTimeDays: 10,
      bulkLeadTimeDays: 28,
      supportedIncoterms: ["FOB", "CIF", "DDP"],
      overseasWarehouses: ["Hamburg"],
    },
    certificationsAndAudits: {
      productCerts: ["CE PED 2014/68/EU", "API 6D", "TA-Luft"],
      managementSystems: ["ISO 9001:2015"],
      factoryAudits: ["TÜV Rheinland"],
      keyClientCases: ["DACH Chemical Distributor (12k units/yr)"],
    },
    senderPersona: {
      senderName: "Markus Lin",
      senderTitle: "Export Engineering Director",
      communicationStyle: "engineering_consultant",
      whatsappNumber: "+86 138 0013 8000",
      signatureBlock: "Markus Lin | RuiFlow Valves",
    },
  });

  const s0Store = new S0FileStore(runtime.dataDir);
  const pdfMgr = new PdfAssetManager(s0Store);
  const catalogUpload = await pdfMgr.uploadPdfAsset({
    buffer: SAMPLE_MINIMAL_PDF,
    originalFileName: "RuiFlow-316L-Ball-Valve-Catalog-DE.pdf",
    title: "316L Ball Valve Catalog DE",
    language: "de",
    category: "catalog",
    skuTags: ["316L", "ball valve", "DN250", "CE", "PED"],
  });
  const certUpload = await pdfMgr.uploadPdfAsset({
    buffer: SAMPLE_MINIMAL_PDF,
    originalFileName: "RuiFlow-API6D-CE-PED-Test-Report.pdf",
    title: "API 6D & CE PED Certification Pack",
    language: "en",
    category: "certification",
    skuTags: ["API 6D", "CE", "PED", "316L", "DN250"],
  });

  // 2) Buyer A: German valve buyer with Evidence + Expo notes + Proposal PDF + Radar Snapshot
  await runtime.db.upsertAccount({
    rootDomain: "vortex-valves.de",
    companyName: "Vortex Valves GmbH",
    legalName: "Vortex Industrial Valves GmbH",
    websiteUrl: "https://vortex-valves.de",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Düsseldorf",
    preferredLanguage: "de",
    timezone: "Europe/Berlin",
    channelTier: "regional_distributor",
    grade: "A",
    score: { total: 91, categoryFit: 94, oemPotential: 88, volumeFit: 90, dmuReachability: 92 },
    sources: ["keyword_search", "expo_batch_card"],
    productCategories: ["316L Ball Valves", "Industrial Piping", "DN250"],
    certifications: ["CE", "PED", "ISO 9001"],
    icebreakerReason: "Expanding DN250 316L stainless ball valve line in DACH",
    registryVerification: {
      verified: true,
      source: "de_handelsregister",
      registrationId: "HRB 84219",
      entityStatus: "active",
      legalOfficers: ["Klaus Weber"],
    },
  });

  const greenContact = await runtime.db.upsertDmuContact("vortex-valves.de", {
    fullName: "Klaus Weber",
    title: "Head of Global Procurement",
    email: "k.weber@vortex-valves.de",
    phone: "+49 (0)211 9876-543",
    whatsapp: "+49 (0)211 9876-543",
    language: "de",
    timezone: "Europe/Berlin",
    discoveryLevel: "L1_legal_page",
    verification: {
      g1SyntaxOk: true,
      g2MxOk: true,
      mxHosts: ["mx.vortex-valves.de"],
      g3SmtpChecked: true,
      smtpDeliverable: "valid",
      isCatchAll: false,
      confidenceScore: 94,
      gateDecision: "auto_send",
    },
  });

  const yellowContact = await runtime.db.upsertDmuContact("vortex-valves.de", {
    fullName: "Stefan Becker",
    title: "Category Buyer Valves",
    email: "s.becker@vortex-valves.de",
    language: "de",
    timezone: "Europe/Berlin",
    discoveryLevel: "L4_pattern_inferred",
    verification: {
      g1SyntaxOk: true,
      g2MxOk: true,
      mxHosts: ["mx.vortex-valves.de"],
      g3SmtpChecked: true,
      smtpDeliverable: "catch_all",
      isCatchAll: true,
      confidenceScore: 72,
      gateDecision: "manual_review",
    },
  });

  const redContact = await runtime.db.upsertDmuContact("vortex-valves.de", {
    fullName: "Front Desk",
    title: "General Office",
    email: "info@vortex-valves.de",
    language: "de",
    timezone: "Europe/Berlin",
    discoveryLevel: "L1_legal_page",
    verification: {
      g1SyntaxOk: true,
      g2MxOk: true,
      mxHosts: ["mx.vortex-valves.de"],
      isRoleBased: true,
      confidenceScore: 42,
      gateDecision: "hard_blocked",
    },
  });

  await runtime.db.addEvidence("vortex-valves.de", {
    kind: "official_page",
    sourceUrl: "https://vortex-valves.de/products/dn250",
    title: "DN250 316L Flanged Ball Valve Catalog Gap",
    excerpt: "Vortex Valves currently lists PN16 brass valves up to DN150 and cites upcoming DN250 316L PED-certified stainless steel series.",
    matchedDimensions: ["category", "certification"],
    capturedByAgent: "A2",
  });

  // Seed Expo notes + custom 55s proposal PDF inside data/companies/vortex-valves.de/expo/
  const expoDir = path.join(runtime.dataDir, "companies", "vortex-valves.de", "expo");
  await fs.mkdir(expoDir, { recursive: true });
  await fs.writeFile(
    path.join(expoDir, "booth-notes.json"),
    JSON.stringify({
      expoName: "Hannover Messe 2026",
      expoDate: "2026-04-21",
      boothNotes: "Need PED 2014/68/EU 316L DN250 ball valves with 30-day lead time for Q3 Hamburg stock.",
    }),
  );
  await fs.writeFile(path.join(expoDir, "proposal-hannover-vortex.pdf"), SAMPLE_MINIMAL_PDF);

  // Seed Radar snapshot
  await runtime.db.saveRadarSnapshot({
    schemaVersion: 1,
    id: "snap_vortex_dn250",
    rootDomain: "vortex-valves.de",
    watchUrl: "https://vortex-valves.de/news/dn250-line",
    contentSha256: "abc123def456",
    changed: true,
    signalType: "new_product_line",
    severity: "high",
    diffSummary: "Announced new DN250 316L Cryogenic Valve line and dual-sourcing RFQ for Q3 2026.",
    suggestedOutreachAngle: "Offer API 6D & CE PED certified DN250 316L backup production",
    capturedAt: new Date().toISOString(),
  });

  // 3) Configure two SMTP sender accounts in ProviderService + encrypted secrets
  await runtime.providers.updateConfig(
    {
      mailAccounts: [
        {
          id: "smtp-a",
          label: "Primary Export Inbox A",
          fromName: "Markus Lin",
          fromEmail: "m.lin@ruiflow-valves.com",
          smtpHost: "smtp.ruiflow-valves.com",
          smtpPort: 465,
          smtpSecure: true,
          smtpUser: "m.lin@ruiflow-valves.com",
          smtpSecretRef: "smtp.inboxA.pass",
          imapPort: 993,
          imapSecure: true,
          dailyLimit: 2, // low cap to test daily limit & rotation
          minIntervalSec: 180,
          maxIntervalSec: 480,
          enabled: true,
        },
        {
          id: "smtp-b",
          label: "Secondary Export Inbox B",
          fromName: "Elena Zhou",
          fromEmail: "e.zhou@ruiflow-valves.com",
          smtpHost: "smtp.ruiflow-valves.com",
          smtpPort: 465,
          smtpSecure: true,
          smtpUser: "e.zhou@ruiflow-valves.com",
          smtpSecretRef: "smtp.inboxB.pass",
          imapPort: 993,
          imapSecure: true,
          dailyLimit: 2,
          minIntervalSec: 180,
          maxIntervalSec: 480,
          enabled: true,
        },
      ],
    },
    {
      "smtp.inboxA.pass": "UltraSecretSmtpAuthCode_A99!",
      "smtp.inboxB.pass": "UltraSecretSmtpAuthCode_B88!",
    },
  );

  return {
    catalogAsset: catalogUpload.asset,
    certAsset: certUpload.asset,
    greenContact,
    yellowContact,
    redContact,
  };
}

describe("@fta/outreach-engine — S4 Copy Engine & Anti-Spam Send Queue", () => {
  let tmpDir: string;
  let runtime: FtaRuntime;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-outreach-test-"));
    runtime = new FtaRuntime({ dataDir: tmpDir, masterKey: "test-master-key-outreach-32bytes" });
    await runtime.ensureInitialized();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("generates all 3 scenarios × all 6 languages (EN/DE/FR/ES/AR/JA) passing Anti-AI & Fact-Anchor gates", async () => {
    const seeded = await seedCompanyAndAssets(runtime);
    const service = new OutreachService(runtime, {
      dnsResolver: async () => ({ mxOk: true, mxHosts: ["mx.vortex-valves.de"], hasSpf: true, hasDmarc: true }),
    });

    const scenarios = ["cold_outreach", "expo_followup", "radar_strike"] as const;
    const languages = Object.keys(OUTREACH_LANGUAGE_LABELS) as OutreachLanguage[];

    for (const scenario of scenarios) {
      for (const language of languages) {
        const draft = await service.generateDraft({
          rootDomain: "vortex-valves.de",
          contactId: seeded.greenContact.id,
          scenario,
          language,
          useLlm: false,
        });

        expect(draft.antiAiAudit.passed, `Failed audit for ${scenario}/${language}: ${JSON.stringify(draft.antiAiAudit.violations)}`).toBe(true);
        expect(draft.citedFacts.length).toBeGreaterThanOrEqual(1);
        expect(draft.antiAiAudit.citedTokens.length).toBeGreaterThanOrEqual(1);
        expect(draft.linkedinIcebreaker.length).toBeGreaterThan(20);
        expect(draft.linkedinIcebreaker.length).toBeLessThanOrEqual(300);
        expect(draft.whatsappMessage.length).toBeGreaterThan(20);
        expect(draft.whatsappMessage.length).toBeLessThanOrEqual(260);
        expect(draft.whatsappLink).toMatch(/^https:\/\/wa\.me\/492119876543\?text=/);

        if (scenario === "cold_outreach") {
          // PDF #3 Table 4: Cold email defaults to NO heavy attachment, yet exposes ranked candidates
          expect(draft.selectedAttachmentIds).toEqual([]);
          expect(draft.attachments.length).toBeGreaterThanOrEqual(2);
        } else if (scenario === "expo_followup") {
          // Expo auto-attaches personalized proposal PDF + best matching catalog PDF
          expect(draft.selectedAttachmentIds.length).toBeGreaterThanOrEqual(2);
          expect(draft.selectedAttachmentIds.some((id) => id.startsWith("expo:"))).toBe(true);
        } else if (scenario === "radar_strike") {
          // Radar strike auto-attaches matching catalog/cert PDF
          expect(draft.selectedAttachmentIds.length).toBe(1);
        }
      }
    }
  });

  it("supports 1-click language switch on existing draft while preserving facts and attachments", async () => {
    const seeded = await seedCompanyAndAssets(runtime);
    const service = new OutreachService(runtime);

    const draftDe = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "expo_followup",
      language: "de",
      useLlm: false,
    });
    expect(draftDe.language).toBe("de");
    expect(draftDe.emailBodyText).toContain("Sehr geehrte");

    const draftJa = await service.updateDraft(draftDe.id, {
      rootDomain: "vortex-valves.de",
      language: "ja",
      regenerateOnLanguageSwitch: true,
      useLlm: false,
    });
    expect(draftJa.language).toBe("ja");
    expect(draftJa.emailBodyText).toMatch(/[\u3040-\u30FF]/);
    expect(draftJa.emailBodyText).toContain("様");
    expect(draftJa.antiAiAudit.passed).toBe(true);
    expect(draftJa.citedFacts.length).toBeGreaterThanOrEqual(1);
    expect(draftJa.selectedAttachmentIds.length).toBeGreaterThanOrEqual(1);
    expect(draftJa.whatsappLink).toContain(encodeURIComponent(draftJa.whatsappMessage));
  });

  it("catches AI clichés & missing facts from LLM and triggers 1 automatic self-repair rewrite", async () => {
    const seeded = await seedCompanyAndAssets(runtime);
    let callCount = 0;

    const service = new OutreachService(runtime, {
      llmCaller: async ({ userPrompt }) => {
        callCount += 1;
        if (callCount === 1) {
          // Bad first attempt: banned clichés + zero real facts
          return {
            model: "mock-llm-v1",
            text: JSON.stringify({
              emailSubject: "Greetings from China",
              emailBodyText:
                "Dear Sir or Madam, I hope this email finds you well. We are a leading manufacturer offering best quality and lowest price. Let us delve into synergy and unlock your potential. Looking forward to your early reply.",
              linkedinIcebreaker: "We are a leading manufacturer with high quality and competitive price.",
              whatsappMessage: "I hope this email finds you well. Best quality and lowest price!",
            }),
          };
        }
        // Second call MUST receive violation feedback prompt
        expect(userPrompt).toContain("banned_cliche");
        expect(userPrompt).toContain("missing_verifiable_fact");
        return {
          model: "mock-llm-v1",
          text: JSON.stringify({
            emailSubject: "Vortex Valves DN250 316L PED series",
            emailBodyText:
              "Hi Klaus,\n\nSaw Vortex Valves GmbH is preparing a DN250 316L PED-certified stainless steel valve line. We machine ASTM A351 CF8M 316L ball valves with CE PED 2014/68/EU and API 6D certification, 50 pcs trial MOQ, 28-day bulk lead time.\n\nKeeping this first note light with no attachment—can I send our 1-page DN250 spec sheet?\n\nBest,\nMarkus Lin",
            linkedinIcebreaker: "Hi Klaus, noticed Vortex Valves expanding DN250 316L valves. We produce CE PED certified 316L ball valves—happy to connect.",
            whatsappMessage: "Hi Klaus, Markus from RuiFlow Valves. Saw your DN250 316L line update—we stock CE PED certified units. Mind if I send the 1-page spec PDF?",
          }),
        };
      },
    });

    const draft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "cold_outreach",
      language: "en",
      useLlm: true,
    });

    expect(callCount).toBe(2);
    expect(draft.generationMode).toBe("llm");
    expect(draft.antiAiAudit.passed).toBe(true);
    expect(draft.antiAiAudit.rewrittenCount).toBe(1);
    expect(draft.citedFacts.length).toBeGreaterThanOrEqual(1);
  });

  it("normalizes international phone numbers to pure E.164 digits for wa.me links", () => {
    expect(normalizeWhatsappE164Digits("+49 (0)211 9876-543", "DE")).toBe("492119876543");
    expect(normalizeWhatsappE164Digits("0049 170 1234567", "DE")).toBe("491701234567");
    expect(normalizeWhatsappE164Digits("03-1234-5678", "JP")).toBe("81312345678");
    expect(normalizeWhatsappE164Digits("+971 50 555 1234", "AE")).toBe("971505551234");
    expect(normalizeWhatsappE164Digits("", "US")).toBeUndefined();
  });

  it("enforces target-country IANA timezone work windows (Mon-Fri EU & Sun-Thu GCC)", () => {
    // 1) Germany Saturday 03:00 UTC -> must shift to Monday 08:30-10:00 Europe/Berlin
    const satNightUtc = new Date("2026-12-26T03:00:00Z"); // Saturday
    const deWindow = computeNextSendWindow({
      timezone: "Europe/Berlin",
      countryCode: "DE",
      referenceTime: satNightUtc,
      randomFn: () => 0.5,
    });
    expect(deWindow.isCurrentlyInWindow).toBe(false);
    expect(deWindow.scheduledLocal.weekday).toBe(1); // Monday
    expect(deWindow.scheduledLocal.hour).toBeGreaterThanOrEqual(8);
    expect(deWindow.scheduledLocal.hour).toBeLessThanOrEqual(10);

    // 2) Saudi Arabia Friday 09:00 UTC (Friday is GCC weekend!) -> must shift to Sunday 08:30-10:00 Asia/Riyadh
    const fridayMorningUtc = new Date("2026-12-25T09:00:00Z"); // Friday
    const saWindow = computeNextSendWindow({
      countryCode: "SA",
      referenceTime: fridayMorningUtc,
      randomFn: () => 0.25,
    });
    expect(saWindow.timezone).toBe("Asia/Riyadh");
    expect(saWindow.isGccWorkWeek).toBe(true);
    expect(saWindow.isCurrentlyInWindow).toBe(false);
    expect(saWindow.scheduledLocal.weekday).toBe(0); // Sunday!
    const scheduledWall = getLocalWallClock(new Date(saWindow.scheduledAt), "Asia/Riyadh");
    expect(scheduledWall.hour * 60 + scheduledWall.minute).toBeGreaterThanOrEqual(8 * 60 + 30);
    expect(scheduledWall.hour * 60 + scheduledWall.minute).toBeLessThan(10 * 60 + 1);

    // 3) Monday 10:00 UTC (11:00 Berlin) -> already inside Mon-Fri 08:30-17:30 window
    const monMorningUtc = new Date("2026-12-28T10:00:00Z");
    const deInWindow = computeNextSendWindow({
      timezone: "Europe/Berlin",
      countryCode: "DE",
      referenceTime: monMorningUtc,
    });
    expect(deInWindow.isCurrentlyInWindow).toBe(true);
    expect(deInWindow.countdownMinutes).toBe(0);
  });

  it("enforces all 4 hard preflight gates (85/55 email gate, suppression, MX+circuit breaker, <=10MB PDF)", async () => {
    const seeded = await seedCompanyAndAssets(runtime);
    const service = new OutreachService(runtime, {
      dnsResolver: async (domain) => ({
        mxOk: domain !== "no-mx-invalid.example",
        mxHosts: domain !== "no-mx-invalid.example" ? [`mx.${domain}`] : [],
        hasSpf: true,
        hasDmarc: true,
      }),
    });

    // Gate 1A: Red contact (<55) MUST be hard-blocked even if manualApproved=true
    const redDraft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.redContact.id,
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    const redEnq = await service.enqueueDrafts({
      items: [{ rootDomain: "vortex-valves.de", draftId: redDraft.id, manualApproved: true, manualApprovedBy: "admin" }],
      sendNow: false,
      dryRun: false,
      skipMxLiveCheck: false,
    });
    expect(redEnq.enqueued).toHaveLength(0);
    expect(redEnq.rejected[0]?.preflight?.errorCodes).toContain("ERR_EMAIL_GATE_BLOCKED");

    // Gate 1B: Yellow contact (72) blocked without manualApproved, PASSES with manualApprovedBy
    const yellowDraft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.yellowContact.id,
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    const yellowBlocked = await service.enqueueDrafts({
      items: [{ rootDomain: "vortex-valves.de", draftId: yellowDraft.id }],
      sendNow: false,
      dryRun: false,
      skipMxLiveCheck: false,
    });
    expect(yellowBlocked.enqueued).toHaveLength(0);
    expect(yellowBlocked.rejected[0]?.preflight?.errorCodes).toContain("ERR_EMAIL_GATE_BLOCKED");

    const yellowOk = await service.enqueueDrafts({
      items: [{ rootDomain: "vortex-valves.de", draftId: yellowDraft.id, manualApproved: true, manualApprovedBy: "anner" }],
      sendNow: false,
      dryRun: false,
      skipMxLiveCheck: false,
    });
    expect(yellowOk.enqueued).toHaveLength(1);

    // Gate 2: Suppression blacklist blocks exact email
    const greenDraft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "expo_followup",
      language: "de",
      useLlm: false,
    });
    await service.sendQueue.suppression.add({
      email: "k.weber@vortex-valves.de",
      rootDomain: "vortex-valves.de",
      reason: "recipient_unsubscribed",
    });
    const supCheck = await service.sendQueue.runPreflightChecks({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      contactEmail: "k.weber@vortex-valves.de",
      attachmentPaths: [],
    });
    expect(supCheck.passed).toBe(false);
    expect(supCheck.errorCodes).toContain("ERR_SUPPRESSED_RECIPIENT");
    await service.sendQueue.suppression.remove({ email: "k.weber@vortex-valves.de" });

    // Gate 3A: Sequence replied_circuit_broken blocks sending
    await runtime.db.circuitBreakSequenceByReply("vortex-valves.de", "<reply-1@vortex-valves.de>", "positive_rfq");
    const cbCheck = await service.sendQueue.runPreflightChecks({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      contactEmail: "k.weber@vortex-valves.de",
      attachmentPaths: [],
    });
    expect(cbCheck.passed).toBe(false);
    expect(cbCheck.errorCodes).toContain("ERR_SEQUENCE_CIRCUIT_BROKEN");

    // Gate 3B: MX re-check failure blocks sending
    await runtime.db.upsertAccount({
      rootDomain: "no-mx-invalid.example",
      companyName: "Dead MX Corp",
      websiteUrl: "https://no-mx-invalid.example",
    });
    const deadMxContact = await runtime.db.upsertDmuContact("no-mx-invalid.example", {
      fullName: "Jane Doe",
      email: "jane@no-mx-invalid.example",
      verification: { g1SyntaxOk: true, g2MxOk: false, confidenceScore: 90, gateDecision: "auto_send" },
    });
    const mxCheck = await service.sendQueue.runPreflightChecks({
      rootDomain: "no-mx-invalid.example",
      contactId: deadMxContact.id,
      contactEmail: "jane@no-mx-invalid.example",
      attachmentPaths: [],
    });
    expect(mxCheck.passed).toBe(false);
    expect(mxCheck.errorCodes).toContain("ERR_MX_INVALID");

    // Gate 4: Invalid/non-PDF attachment blocked
    const fakePdf = path.join(tmpDir, "fake.pdf");
    await fs.writeFile(fakePdf, "NOT A REAL PDF FILE");
    const attCheck = await service.sendQueue.runPreflightChecks({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      contactEmail: "k.weber@vortex-valves.de",
      attachmentPaths: [fakePdf],
    });
    expect(attCheck.gates.attachments.passed).toBe(false);
    expect(attCheck.errorCodes).toContain("ERR_ATTACHMENT_INVALID");
    expect(greenDraft.selectedAttachmentIds.length).toBeGreaterThanOrEqual(1);
  });

  it("rotates across multiple SMTP inboxes, enforces random jitter & daily limits, dispatches PDFs, and redacts SMTP secrets on failure", async () => {
    const seeded = await seedCompanyAndAssets(runtime);
    const sentPayloads: Array<{ user: string; payload: SmtpSendPayload }> = [];
    let currentClock = new Date("2026-12-28T10:00:00Z"); // Monday 11:00 Europe/Berlin (in work window)
    let failNextAuth = false;

    const service = new OutreachService(runtime, {
      nowFn: () => new Date(currentClock.getTime()),
      randomFn: () => 0.5, // deterministic 330s jitter between [180..480]
      dnsResolver: async () => ({ mxOk: true, mxHosts: ["mx.vortex-valves.de"], hasSpf: true, hasDmarc: true }),
      transportFactory: (acct) => ({
        sendMail: async (payload) => {
          if (failNextAuth) {
            const leakErr = new Error(
              `535 5.7.8 Authentication failed for ${acct.user} password=${acct.pass} AUTH PLAIN ${Buffer.from(acct.pass).toString("base64")} smtps://${acct.user}:${acct.pass}@${acct.host}`,
            ) as Error & { responseCode?: number };
            leakErr.responseCode = 535;
            throw leakErr;
          }
          sentPayloads.push({ user: acct.user, payload });
          return { messageId: payload.messageId, response: "250 2.0.0 OK queued" };
        },
      }),
    });

    // Generate 3 drafts (expo_followup with PDFs) and enqueue them
    const d1 = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "expo_followup",
      language: "de",
      useLlm: false,
    });
    const d2 = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "radar_strike",
      language: "en",
      useLlm: false,
    });
    const d3 = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      contactId: seeded.greenContact.id,
      scenario: "cold_outreach",
      language: "en",
      useLlm: false,
    });

    const enq1 = await service.enqueueDrafts({
      items: [
        { rootDomain: "vortex-valves.de", draftId: d1.id },
        { rootDomain: "vortex-valves.de", draftId: d2.id },
        { rootDomain: "vortex-valves.de", draftId: d3.id },
      ],
      sendNow: false,
      dryRun: false,
      skipMxLiveCheck: false,
    });

    expect(enq1.enqueued).toHaveLength(3);
    // Round-robin distributes across smtp-a and smtp-b!
    const assignedInboxes = enq1.enqueued.map((e) => e.job.senderAccountId);
    expect(assignedInboxes).toContain("smtp-a");
    expect(assignedInboxes).toContain("smtp-b");
    // 3rd job assigned to same inbox as 1st must be spaced by >= 180s random jitter!
    const sameInboxJobs = enq1.enqueued.filter((e) => e.job.senderAccountId === assignedInboxes[0]);
    expect(sameInboxJobs.length).toBe(2);
    const gapSec =
      (Date.parse(sameInboxJobs[1]!.job.scheduledAt) - Date.parse(sameInboxJobs[0]!.job.scheduledAt)) / 1000;
    expect(gapSec).toBeGreaterThanOrEqual(180);
    expect(gapSec).toBeLessThanOrEqual(480);

    // Process due jobs at t0 -> dispatches first 2 (one on smtp-a, one on smtp-b) with real PDF attachments!
    const sseEvents: string[] = [];
    const unsubscribe = runtime.eventBus.subscribe({}, (ev) => sseEvents.push(ev.type));
    const report1 = await service.processQueue({ now: currentClock });
    unsubscribe();

    expect(report1.sent).toBe(2);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[0]!.payload.attachments.length).toBeGreaterThanOrEqual(2);
    expect(sentPayloads[0]!.payload.messageId).toMatch(/^<fta\.seq_vortexvalvesde\.d0\./);
    expect(sseEvents).toContain("outreach.sent");

    // Verify outbound messages & sequence persisted in company folder
    const messages = await runtime.db.listMessages("vortex-valves.de");
    expect(messages.length).toBe(2);
    const seq = await runtime.db.getSequence("vortex-valves.de");
    expect(seq?.status).toBe("in_progress");
    expect(seq?.steps.find((s) => s.stepKey === "D0")?.status).toBe("sent");

    // Advance clock past jitter (+400s) and simulate SMTP auth failure leaking password
    currentClock = new Date(currentClock.getTime() + 400_000);
    failNextAuth = true;
    const report2 = await service.processQueue({ now: currentClock });
    expect(report2.failed).toBe(1);

    const failedJob = report2.results[0]!;
    expect(failedJob.status).toBe("failed");
    expect(failedJob.lastErrorCode).toBe("ERR_SMTP_AUTH_FAILED");
    expect(failedJob.diagnosticLog.length).toBeGreaterThanOrEqual(2);

    // CRITICAL SECURITY CHECK: Neither raw password nor base64 password appears ANYWHERE on disk!
    const rawQueueFile = await fs.readFile(path.join(tmpDir, "config", "outreach-queue.json"), "utf8");
    expect(rawQueueFile).not.toContain("UltraSecretSmtpAuthCode_A99!");
    expect(rawQueueFile).not.toContain("UltraSecretSmtpAuthCode_B88!");
    expect(rawQueueFile).not.toContain(Buffer.from("UltraSecretSmtpAuthCode_A99!").toString("base64"));
    expect(rawQueueFile).toContain("[REDACTED_SECRET]");

    const quota = await service.sendQueue.getQuotaSummary(currentClock);
    expect(quota.totalSentToday).toBe(2);
    expect(quota.totalDailyLimit).toBe(4);
  });

  it("redacts all credential variants in formatRedactedSmtpError & flags clichés in auditOutreachDraft", () => {
    const err = formatRedactedSmtpError(
      new Error("535 Invalid login AUTH PLAIN c2VjcmV0MTIz smtps://u:secret123@smtp.test.com"),
      ["secret123"],
    );
    expect(err.isAuthError).toBe(true);
    expect(err.message).not.toContain("secret123");
    expect(err.message).not.toContain("c2VjcmV0MTIz");

    const badAudit = auditOutreachDraft({
      scenario: "cold_outreach",
      language: "en",
      emailSubject: "Hello",
      emailBodyText: "I hope this email finds you well. We are a leading manufacturer with high quality and competitive price.",
      factAnchors: [
        { id: "f1", source: "evidence", factText: "DN250 316L valve", verifiableTokens: ["DN250", "316L"] },
      ],
    });
    expect(badAudit.passed).toBe(false);
    expect(badAudit.violations.some((v) => v.code === "banned_cliche")).toBe(true);
    expect(badAudit.violations.some((v) => v.code === "missing_verifiable_fact")).toBe(true);
  });
});
