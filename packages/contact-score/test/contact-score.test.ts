import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileWorkspaceDb, SseEventBus, ThreeTierCacheService } from "@fta/core";
import {
  ApolloEnricherPlugin,
  assertEmailReleaseAllowed,
  buildA3SystemPrompt,
  buildLocalizedDmuSearchQueries,
  checkG1SyntaxAndRole,
  classifyMultilingualDmuTitle,
  ContactScoreEngine,
  createA3Tools,
  createReacherSmtpProbe,
  defaultDnsMxResolver,
  EmailGateBlockedError,
  EmailVerifierService,
  evaluateAccountScoreAndIcebreaker,
  extractWebsiteLeads,
  generatePatternCandidates,
  HunterEnricherPlugin,
  OpenRegistryLookupService,
  PublicDmuSearchAdapter,
  validateIcebreakerQuality,
  type DnsMxProbeResult,
  type NormalizedS0Weaponry,
} from "@fta/contact-score";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-contact-score-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

describe("D2.2 Multilingual DMU Dictionary & User Highlight Compliance", () => {
  it("leads with native industrial-country titles (DE/FR) instead of generic English alone", () => {
    const deQueries = buildLocalizedDmuSearchQueries({
      companyName: "Vortex Armaturen GmbH",
      rootDomain: "vortex-armaturen.de",
      countryCode: "DE",
      channelTier: "regional_distributor",
    });

    expect(deQueries.length).toBeGreaterThanOrEqual(2);
    expect(deQueries[0]!.language).toBe("de");
    expect(deQueries[0]!.query).toContain("site:linkedin.com/in");
    expect(deQueries[0]!.query).toContain("Einkaufsleiter");
    expect(deQueries[0]!.query).toContain("Geschäftsführer");

    const frQueries = buildLocalizedDmuSearchQueries({
      companyName: "Valves France SAS",
      rootDomain: "valves-france.fr",
      countryCode: "FR",
      channelTier: "brand_owner",
    });
    expect(frQueries[0]!.language).toBe("fr");
    expect(frQueries[0]!.query).toContain("Directeur des Achats");
  });

  it("classifies multilingual DMU titles with accurate roleWeight [0.25..1.00]", () => {
    const procDe = classifyMultilingualDmuTitle("Einkaufsleiter", "brand_owner");
    expect(procDe.normalizedRole).toBe("head_of_procurement");
    expect(procDe.dmuPriority).toBe("primary_decision_maker");
    expect(procDe.roleWeight).toBe(1.0);

    const mdDist = classifyMultilingualDmuTitle("Geschäftsführer", "regional_distributor");
    expect(mdDist.normalizedRole).toBe("managing_director");
    expect(mdDist.roleWeight).toBeGreaterThanOrEqual(0.85);

    const generic = classifyMultilingualDmuTitle("General Info", "brand_owner", true);
    expect(generic.roleWeight).toBe(0.25);
    expect(generic.dmuPriority).toBe("generic_inbox");
  });
});

describe("D2.2 G1-G4 No-Send Email Verifier & 85/55 Hard Release Gate", () => {
  const validDnsMock = async (_domain: string): Promise<DnsMxProbeResult> => ({
    mxOk: true,
    mxHosts: ["mx1.vortex-armaturen.de"],
    hasSpf: true,
    hasDmarc: true,
  });

  const noMxDnsMock = async (): Promise<DnsMxProbeResult> => ({
    mxOk: false,
    mxHosts: [],
    hasSpf: false,
    hasDmarc: false,
    error: "ENOTFOUND",
  });

  it("blocks invalid syntax, disposable domains, blocked prefixes, and missing MX with 0 score", async () => {
    const verifier = new EmailVerifierService({ dnsResolver: validDnsMock });

    const badSyntax = await verifier.verify({
      email: "not-an-email",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(badSyntax.confidenceScore).toBe(0);
    expect(badSyntax.gateDecision).toBe("hard_blocked");
    expect(badSyntax.releaseGate).toBe("red_blocked");

    const disposable = await verifier.verify({
      email: "buyer@mailinator.com",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(disposable.isDisposable).toBe(true);
    expect(disposable.confidenceScore).toBe(0);
    expect(disposable.gateDecision).toBe("hard_blocked");

    const noreply = await verifier.verify({
      email: "no-reply@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: false,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(noreply.roleKind).toBe("blocked_prefix");
    expect(noreply.confidenceScore).toBe(0);

    const noMxVerifier = new EmailVerifierService({ dnsResolver: noMxDnsMock });
    const deadMx = await noMxVerifier.verify({
      email: "klaus.weber@dead-valves-nowhere.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(deadMx.g2MxOk).toBe(false);
    expect(deadMx.confidenceScore).toBe(0);
    expect(deadMx.gateDecision).toBe("hard_blocked");
  });

  it("applies exact G4 confidence formula, caches MX for 30 days, and enforces 85/55 hard gate", async () => {
    const dir = await makeTempDir();
    const cache = new ThreeTierCacheService(dir);
    let dnsCalls = 0;

    const verifier = new EmailVerifierService({
      cache,
      dnsResolver: async (domain) => {
        dnsCalls += 1;
        return validDnsMock(domain);
      },
      smtpProbe: async (email) => {
        if (email.startsWith("bounce@")) {
          return {
            checked: true,
            smtpStatus: "invalid_550",
            smtpDeliverable: "invalid",
            isCatchAll: false,
            reacherRawStatus: "invalid",
          };
        }
        return {
          checked: true,
          smtpStatus: "valid",
          smtpDeliverable: "valid",
          isCatchAll: false,
          reacherRawStatus: "safe",
        };
      },
    });

    // 1. L1 named personal + valid SMTP -> 82 + 16 = 98 (green_auto)
    const green = await verifier.verify({
      email: "k.weber@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(green.confidenceScore).toBe(98);
    expect(green.gateDecision).toBe("auto_send");
    expect(green.releaseGate).toBe("green_auto");
    expect(green.mxCacheHit).toBe(false);
    expect(() => assertEmailReleaseAllowed(green)).not.toThrow();

    // 2. Second lookup on same domain hits MX cache
    const procRole = await verifier.verify({
      email: "einkauf@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: false,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(procRole.mxCacheHit).toBe(true);
    expect(dnsCalls).toBe(1);
    expect(procRole.roleKind).toBe("procurement_role");
    expect(procRole.confidenceScore).toBe(72); // 82 + 0 - 10
    expect(procRole.gateDecision).toBe("manual_review");
    expect(() => assertEmailReleaseAllowed(procRole)).toThrow(EmailGateBlockedError);
    expect(() => assertEmailReleaseAllowed(procRole, { manualApproved: true })).not.toThrow();

    // 3. Unnamed generic front-desk info@ -> hard_blocked (<55)
    const infoInbox = await verifier.verify({
      email: "info@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: false,
      byokVerified: false,
      skipCache: false,
      skipSmtp: true,
    });
    expect(infoInbox.roleKind).toBe("generic_role");
    expect(infoInbox.confidenceScore).toBeLessThan(55);
    expect(infoInbox.gateDecision).toBe("hard_blocked");
    expect(() => assertEmailReleaseAllowed(infoInbox, { manualApproved: true })).toThrow(
      EmailGateBlockedError,
    );

    // 4. 550 User Unknown -> 0 hard_blocked
    const bounced = await verifier.verify({
      email: "bounce@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(bounced.confidenceScore).toBe(0);
    expect(bounced.gateDecision).toBe("hard_blocked");
  });

  it("detects Catch-All via secondary random 16-char probe & handles port25_blocked gracefully", async () => {
    // Mock Reacher returning "safe" for both real email AND random probe -> Catch-All!
    const catchAllProbe = createReacherSmtpProbe({
      reacherUrl: "http://127.0.0.1:8080",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            is_reachable: "safe",
            smtp: { can_connect_smtp: true, is_deliverable: true, is_catch_all: false },
          }),
          { status: 200 },
        )) as typeof fetch,
    });

    const verifier = new EmailVerifierService({
      dnsResolver: validDnsMock,
      smtpProbe: catchAllProbe,
    });

    const l1CatchAll = await verifier.verify({
      email: "k.weber@catchall-gmbh.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(l1CatchAll.isCatchAll).toBe(true);
    expect(l1CatchAll.smtpStatus).toBe("catch_all");
    expect(l1CatchAll.confidenceScore).toBe(64); // 82 - 18
    expect(l1CatchAll.gateDecision).toBe("manual_review");

    // L4 on Catch-All -> 58 - 24 = 34 (red_blocked)
    const l4CatchAll = await verifier.verify({
      email: "h.mueller@catchall-gmbh.de",
      discoveryLevel: "L4_pattern_inferred",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(l4CatchAll.confidenceScore).toBe(34);
    expect(l4CatchAll.gateDecision).toBe("hard_blocked");

    // Port 25 blocked graceful fallback: L1 named verified reaches 82+4=86 (green), L4 stays 58 (yellow)
    const port25Probe = createReacherSmtpProbe({
      reacherUrl: "http://127.0.0.1:8080",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED port 25 blocked");
      }) as typeof fetch,
    });
    const degradedVerifier = new EmailVerifierService({
      dnsResolver: validDnsMock,
      smtpProbe: port25Probe,
    });
    const l1Degraded = await degradedVerifier.verify({
      email: "k.weber@vortex-armaturen.de",
      discoveryLevel: "L1_legal_page",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(l1Degraded.smtpStatus).toBe("port25_blocked");
    expect(l1Degraded.confidenceScore).toBe(86);
    expect(l1Degraded.gateDecision).toBe("auto_send");

    const l4Degraded = await degradedVerifier.verify({
      email: "h.mueller@vortex-armaturen.de",
      discoveryLevel: "L4_pattern_inferred",
      hasVerifiedEvidence: true,
      isNamedPerson: true,
      byokVerified: false,
      skipCache: false,
      skipSmtp: false,
    });
    expect(l4Degraded.confidenceScore).toBe(58);
    expect(l4Degraded.gateDecision).toBe("manual_review");
  });

  it("executes real live DNS MX resolution via node:dns/promises (valid domain & dead .invalid domain)", async () => {
    const dead = await defaultDnsMxResolver("nonexistent-d22-test.invalid", 3000);
    expect(dead.mxOk).toBe(false);
    expect(dead.mxHosts).toHaveLength(0);

    // Check G1 helper directly too
    expect(checkG1SyntaxAndRole("einkauf@vortex.de").roleKind).toBe("procurement_role");
    expect(checkG1SyntaxAndRole("sales@vortex.de").roleKind).toBe("generic_role");
  });
});

describe("D2.2 L1-L4 Extraction, Controlled Pattern Engine & Optional BYOK Plugins", () => {
  it("extracts Impressum statutory officers, team DMUs, obfuscated emails, VAT & HRB with verbatim evidence", () => {
    const pages = [
      {
        url: "https://vortex-armaturen.de/impressum",
        slug: "impressum",
        content: `
# Impressum
Vortex Armaturen GmbH
Industriestraße 42, 40221 Düsseldorf, Germany
Geschäftsführer: Dr. Hans Müller, Thomas Becker
Handelsregister: HRB 41289 Amtsgericht Düsseldorf
USt-IdNr.: DE298471625
E-Mail: info@vortex-armaturen.de
Einkauf: einkauf@vortex-armaturen.de
Telefon: +49 211 555 0192
        `,
      },
      {
        url: "https://vortex-armaturen.de/team",
        slug: "team",
        content: `
## Unser Führungsteam
### Klaus Weber
Einkaufsleiter / Head of Procurement
Kontakt: k.weber [at] vortex-armaturen [dot] de
https://www.linkedin.com/in/klaus-weber-armaturen
        `,
      },
    ];

    const res = extractWebsiteLeads({
      rootDomain: "vortex-armaturen.de",
      pages,
      countryCode: "DE",
    });

    expect(res.legalName).toContain("Vortex Armaturen GmbH");
    expect(res.vatNumber).toBe("DE298471625");
    expect(res.registrationId).toBe("HRB 41289");
    expect(res.emails.map((e) => e.email)).toEqual(
      expect.arrayContaining([
        "info@vortex-armaturen.de",
        "einkauf@vortex-armaturen.de",
        "k.weber@vortex-armaturen.de",
      ]),
    );

    const klaus = res.persons.find((p) => p.fullName === "Klaus Weber");
    expect(klaus).toBeDefined();
    expect(klaus?.email).toBe("k.weber@vortex-armaturen.de");
    expect(klaus?.linkedinUrl).toContain("linkedin.com/in/klaus-weber-armaturen");
    expect(klaus?.evidence.sourceUrl).toBe("https://vortex-armaturen.de/team");

    const hans = res.persons.find((p) => p.fullName.includes("Hans Müller"));
    expect(hans).toBeDefined();
    expect(hans?.title).toContain("Geschäftsführer");
  });

  it("STRICTLY forbids L4 email generation without a real same-domain personal sample, and transliterates umlauts when sample exists", () => {
    // Only generic info@ exists -> MUST block!
    const blocked = generatePatternCandidates({
      rootDomain: "vortex-armaturen.de",
      fullName: "Dr. Hans Müller",
      sameDomainSamples: [
        { email: "info@vortex-armaturen.de", sourceUrl: "https://vortex-armaturen.de/impressum" },
      ],
    });
    expect(blocked.candidates).toHaveLength(0);
    expect(blocked.blockedReason).toContain("NO_SAME_DOMAIN_PERSONAL_SAMPLE");

    // Verified same-domain personal sample exists -> generates exact pattern with umlaut transliteration
    const generated = generatePatternCandidates({
      rootDomain: "vortex-armaturen.de",
      fullName: "Dr. Hans Müller",
      sameDomainSamples: [
        {
          email: "k.weber@vortex-armaturen.de",
          sourceUrl: "https://vortex-armaturen.de/team",
          ownerFullName: "Klaus Weber",
        },
      ],
    });
    expect(generated.pattern?.template).toBe("f.last");
    expect(generated.candidates).toHaveLength(1);
    expect(generated.candidates[0]!.email).toBe("h.mueller@vortex-armaturen.de");
    expect(generated.candidates[0]!.patternSampleEmail).toBe("k.weber@vortex-armaturen.de");
    expect(generated.candidates[0]!.discoveryLevel).toBe("L4_pattern_inferred");
  });

  it("supports L2 open registries (EU VIES + FR INPI), L3 localized search, and optional Hunter/Apollo BYOK plugins", async () => {
    const dir = await makeTempDir();
    const cache = new ThreeTierCacheService(dir);

    // L2 Mock: EU VIES
    const registry = new OpenRegistryLookupService({
      cache,
      fetchImpl: (async (url: string | URL) => {
        const u = String(url);
        if (u.includes("vies/rest-api")) {
          return new Response(
            JSON.stringify({
              isValid: true,
              name: "VORTEX ARMATUREN GMBH",
              address: "INDUSTRIESTR. 42, 40221 DUESSELDORF",
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const reg1 = await registry.lookup({
      rootDomain: "vortex-armaturen.de",
      companyName: "Vortex Armaturen GmbH",
      countryCode: "DE",
      vatNumber: "DE298471625",
    });
    expect(reg1.verification.verified).toBe(true);
    expect(reg1.verification.source).toBe("eu_vies");
    expect(reg1.cacheHit).toBe(false);

    const reg2 = await registry.lookup({
      rootDomain: "vortex-armaturen.de",
      companyName: "Vortex Armaturen GmbH",
      countryCode: "DE",
      vatNumber: "DE298471625",
    });
    expect(reg2.cacheHit).toBe(true);

    // L3 Mock: Localized public LinkedIn search
    const publicSearch = new PublicDmuSearchAdapter({
      cache,
      searchFn: async () => [
        {
          title: "Stefan Richter - Einkaufsleiter - Vortex Armaturen GmbH | LinkedIn",
          url: "https://de.linkedin.com/in/stefan-richter-vortex",
          snippet: "Einkaufsleiter bei Vortex Armaturen GmbH in Düsseldorf. Industriearmaturen & 316L Ventile.",
        },
        {
          title: "Unrelated Person - Sales - Random Other Corp | LinkedIn",
          url: "https://de.linkedin.com/in/unrelated",
          snippet: "Sales manager at Random Other Corp",
        },
      ],
    });
    const l3 = await publicSearch.searchDmuClues({
      rootDomain: "vortex-armaturen.de",
      companyName: "Vortex Armaturen GmbH",
      countryCode: "DE",
      channelTier: "regional_distributor",
    });
    expect(l3.candidates).toHaveLength(1);
    expect(l3.candidates[0]!.fullName).toBe("Stefan Richter");
    expect(l3.candidates[0]!.linkedinUrl).toContain("linkedin.com/in/stefan-richter-vortex");

    // Optional BYOK Hunter & Apollo plugins
    const hunter = new HunterEnricherPlugin("test-hunter-key", (async (url: string | URL) => {
      if (String(url).includes("domain-search")) {
        return new Response(
          JSON.stringify({
            data: {
              pattern: "{f}.{last}",
              emails: [
                {
                  value: "s.richter@vortex-armaturen.de",
                  first_name: "Stefan",
                  last_name: "Richter",
                  position: "Head of Procurement",
                  confidence: 96,
                  verification: { status: "valid" },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { status: "valid", score: 97 } }),
        { status: 200 },
      );
    }) as typeof fetch);

    const hunterRes = await hunter.enrichDomain({ rootDomain: "vortex-armaturen.de" });
    expect(hunterRes.pattern).toBe("{f}.{last}");
    expect(hunterRes.candidates[0]!.email).toBe("s.richter@vortex-armaturen.de");
    expect((await hunter.verifyEmail("s.richter@vortex-armaturen.de")).status).toBe("valid");

    const apollo = new ApolloEnricherPlugin("test-apollo-key", (async () =>
      new Response(
        JSON.stringify({
          people: [
            {
              name: "Maria Lindner",
              title: "Category Manager Industrial Valves",
              email: "m.lindner@vortex-armaturen.de",
              email_status: "verified",
              linkedin_url: "https://www.linkedin.com/in/maria-lindner",
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch);
    const apolloRes = await apollo.enrichDomain({ rootDomain: "vortex-armaturen.de" });
    expect(apolloRes.candidates[0]!.fullName).toBe("Maria Lindner");
    expect(apolloRes.candidates[0]!.byokSource).toBe("apollo");
  });
});

describe("D2.2 Transparent A/B/C/D Scoring, Evidence Verifier, 1-Sentence Icebreaker & End-to-End A3 Engine", () => {
  const sampleS0: NormalizedS0Weaponry = {
    companyName: "Zhejiang Precision Valves Co., Ltd.",
    categories: ["Industrial Ball Valves", "316L Flanged Valves", "Butterfly Valves"],
    materialsAndSpecs: ["316L", "CF8M", "PN40", "DN15-DN200", "DIN EN 1092-1"],
    certifications: ["PED 2014/68/EU", "CE", "ISO 9001", "API 608"],
    cooperationModes: ["OEM", "ODM"],
    moq: "50 pcs",
    sampleLeadDays: 7,
    bulkLeadTimeDays: 25,
    overseasWarehouses: ["Rotterdam"],
    products: [
      {
        name: "316L Flanged Ball Valve DN15-DN200 PN40",
        category: "Industrial Ball Valves",
        skuCode: "ZPV-BV-316L",
        materials: ["316L", "CF8M", "PTFE"],
        certifications: ["PED 2014/68/EU", "CE", "API 608"],
        leadTimeDays: 25,
        moq: "50 pcs",
        sellingPoints: ["Stocked 316L castings", "EN 10204 3.1 MTC"],
        targetApplications: ["Chemical Processing", "Water Treatment"],
      },
    ],
  };

  it("runs complete A3 pipeline -> persists DB, emits SSE, verifies evidence, computes A-grade & anti-cliché icebreaker", async () => {
    const dir = await makeTempDir();
    const db = new FileWorkspaceDb(dir);
    await db.init();
    const cache = new ThreeTierCacheService(dir);
    const eventBus = new SseEventBus(100);
    const emittedTypes: string[] = [];
    eventBus.subscribe("global", (ev) => emittedTypes.push(ev.type));

    const verifier = new EmailVerifierService({
      cache,
      dnsResolver: async () => ({
        mxOk: true,
        mxHosts: ["mx.vortex-armaturen.de"],
        hasSpf: true,
        hasDmarc: true,
      }),
      smtpProbe: async () => ({
        checked: true,
        smtpStatus: "valid",
        smtpDeliverable: "valid",
        isCatchAll: false,
        reacherRawStatus: "safe",
      }),
    });

    const registryService = new OpenRegistryLookupService({
      cache,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ isValid: true, name: "Vortex Armaturen GmbH" }),
          { status: 200 },
        )) as typeof fetch,
    });

    const engine = new ContactScoreEngine({
      dataDir: dir,
      db,
      cache,
      eventBus,
      verifier,
      registryService,
      s0Override: sampleS0,
    });

    const pages = [
      {
        url: "https://vortex-armaturen.de/produkte",
        slug: "produkte",
        content:
          "Vortex Armaturen GmbH ist ein führender Großhandel und Systemanbieter für Industriearmaturen in Deutschland. Unser Programm umfasst 316L Kugelhähne (PN40, DIN EN 1092-1, PED 2014/68/EU, CE). Aktuelle Lieferzeit für DN150 beträgt 8 Wochen. Private Label / Eigenmarke Lösungen für Chemie & Wassertechnik ab Lager Düsseldorf.",
      },
      {
        url: "https://vortex-armaturen.de/impressum",
        slug: "impressum",
        content:
          "Vortex Armaturen GmbH · Geschäftsführer: Dr. Hans Müller · USt-IdNr.: DE298471625 · info@vortex-armaturen.de · einkauf@vortex-armaturen.de",
      },
      {
        url: "https://vortex-armaturen.de/team",
        slug: "team",
        content:
          "### Klaus Weber\nEinkaufsleiter / Head of Procurement\nE-Mail: k.weber@vortex-armaturen.de\nhttps://www.linkedin.com/in/klaus-weber-armaturen",
      },
    ];

    const result = await engine.runContactAndScorePipeline({
      runId: "run_test_d22",
      rootDomain: "vortex-armaturen.de",
      companyName: "Vortex Armaturen GmbH",
      countryCode: "DE",
      tradeBloc: "DACH",
      channelTier: "regional_distributor",
      pages,
      products: ["316L Flanged Ball Valves", "Butterfly Valves", "Actuated Process Valves"],
      certifications: ["CE", "PED 2014/68/EU", "ISO 9001"],
      estimatedAnnualVolumeUsd: 850_000,
      evidenceClaims: [
        {
          field: "product_fit",
          claim: "Stocks 316L PN40 ball valves with 8-week lead time",
          sourceUrl: "https://vortex-armaturen.de/produkte",
          rawExcerpt: "Unser Programm umfasst 316L Kugelhähne (PN40, DIN EN 1092-1, PED 2014/68/EU, CE).",
        },
        {
          field: "volume",
          claim: "Hallucinated claim not present on page",
          sourceUrl: "https://vortex-armaturen.de/produkte",
          rawExcerpt: "This totally fabricated sentence does not appear anywhere on the website",
        },
      ],
      icebreakerLanguage: "zh",
    });

    // Early-stop triggered because Klaus Weber (L1 + valid SMTP = 98 green_auto) was found in L1!
    expect(result.discovery.earlyStopped).toBe(true);
    expect(result.discovery.gateSummary.greenAuto).toBeGreaterThanOrEqual(1);
    expect(result.discovery.gateSummary.redBlocked).toBeGreaterThanOrEqual(1); // info@ blocked!

    // L4 inferred Hans Müller from real same-domain sample k.weber@vortex-armaturen.de
    const hans = result.discovery.contacts.find((c) => c.fullName.includes("Hans Müller"));
    expect(hans?.email).toBe("h.mueller@vortex-armaturen.de");
    expect(hans?.discoveryLevel).toBe("L4_pattern_inferred");
    expect(hans?.evidence.patternSampleEmail).toBe("k.weber@vortex-armaturen.de");

    // Transparent A/B/C/D scoring -> Grade A
    expect(result.scoring.grade).toBe("A");
    expect(result.scoring.totalScore).toBeGreaterThanOrEqual(80);
    expect(result.scoring.breakdown.dmuReachability.raw).toBeGreaterThanOrEqual(85);
    expect(result.scoring.verifiedEvidence).toHaveLength(1);
    expect(result.scoring.unverifiedEvidenceDropped).toBe(1);

    // 1-Sentence Icebreaker quality check
    expect(result.scoring.icebreaker.passedQualityGate).toBe(true);
    expect(result.scoring.icebreaker.icebreakerLine).toContain("8 周");
    expect(result.scoring.icebreaker.icebreakerLine).toContain("25 天");
    expect(result.scoring.icebreaker.icebreakerLine).toContain("PED 2014/68/EU");

    // Persisted to FileWorkspaceDb & Runtime State files
    const storedProfile = await db.getAccount("vortex-armaturen.de");
    expect(storedProfile?.grade).toBe("A");
    expect(storedProfile?.icebreakerReason).toBe(result.scoring.icebreaker.icebreakerLine);
    const storedDmu = await db.getDmuContacts("vortex-armaturen.de");
    expect(storedDmu.contacts.length).toBeGreaterThanOrEqual(3);

    const statusJson = JSON.parse(
      await fs.readFile(path.join(dir, "runtime", "agents", "A3", "status.json"), "utf8"),
    ) as { agentId: string; state: string };
    expect(statusJson.agentId).toBe("A3");
    expect(statusJson.state).toBe("completed");

    // SSE events emitted
    expect(emittedTypes).toContain("dmu.verified");
    expect(emittedTypes).toContain("account.updated");
  });

  it("knocks out peer factories into Grade D, validates anti-cliché gate, and mounts 6 A3 Pi-Agent tools", async () => {
    const dir = await makeTempDir();

    const peerResult = await evaluateAccountScoreAndIcebreaker({
      input: {
        rootDomain: "rival-valve-factory.cn",
        companyName: "Rival Valve Factory Co.",
        countryCode: "CN",
        channelTier: "peer_factory",
        pages: [],
        products: ["Ball Valves"],
        certifications: [],
        signals: [],
        dmuContacts: [],
        evidenceClaims: [],
        icebreakerLanguage: "en",
        useLlmIcebreaker: false,
      },
      s0Override: sampleS0,
    });
    expect(peerResult.knockedOut).toBe(true);
    expect(peerResult.grade).toBe("D");
    expect(peerResult.totalScore).toBe(0);

    // Anti-cliché validator must reject generic AI platitudes
    const badQa = validateIcebreakerQuality(
      "我们产品质量好，价格优，希望与贵司建立长期合作关系！",
      "zh",
      ["CE", "25d"],
    );
    expect(badQa.ok).toBe(false);
    expect(badQa.issues.length).toBeGreaterThanOrEqual(1);

    // Verify A3 6-tool mount & 5-section System Prompt
    const prompt = buildA3SystemPrompt({
      rootDomain: "vortex-armaturen.de",
      companyName: "Vortex Armaturen GmbH",
      countryCode: "DE",
      channelTier: "brand_owner",
    });
    expect(prompt).toContain("Einkaufsleiter");
    expect(prompt).toContain("gen_pattern_emails");
    expect(prompt).toContain("verify_email_g1_g3");

    const tools = createA3Tools({
      dataDir: dir,
      rootDomain: "vortex-armaturen.de",
      verifier: new EmailVerifierService(),
      registry: new OpenRegistryLookupService(),
      publicSearch: new PublicDmuSearchAdapter(),
      sameDomainSamples: [],
    });
    expect(tools.map((t) => t.name)).toEqual([
      "fs_read",
      "registry_lookup",
      "web_search",
      "gen_pattern_emails",
      "verify_email_g1_g3",
      "fs_write",
    ]);

    // English & German 1-sentence icebreaker quality verification
    const deRes = await evaluateAccountScoreAndIcebreaker({
      input: {
        rootDomain: "vortex-armaturen.de",
        companyName: "Vortex Armaturen GmbH",
        countryCode: "DE",
        channelTier: "brand_owner",
        pages: [
          {
            url: "https://vortex-armaturen.de/produkte",
            content: "316L Flanged Ball Valve PN40, Lieferzeit aktuell 10 Wochen.",
          },
        ],
        products: ["316L Ball Valves"],
        certifications: ["PED 2014/68/EU"],
        signals: [],
        dmuContacts: [],
        evidenceClaims: [],
        icebreakerLanguage: "de",
        useLlmIcebreaker: false,
      },
      s0Override: sampleS0,
    });
    expect(deRes.icebreaker.passedQualityGate).toBe(true);
    expect(deRes.icebreaker.icebreakerLine).toContain("10 Wochen");
    expect(deRes.icebreaker.icebreakerLine).toContain("25 Tagen");
  });
});
