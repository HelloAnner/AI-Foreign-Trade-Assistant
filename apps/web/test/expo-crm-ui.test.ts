import { describe, expect, it } from "vitest";
import {
  autoMapCsvColumns,
  buildUtf8BomCsv,
  buildWaMeUrl,
  calibrateCardConfidence,
  computeMergedGrade,
  mergeGradeMonotonic,
  normalizeDomainFromInput,
  normalizeE164Phone,
  parseCsvText,
  resolveCardDomain,
} from "../src/lib/expo-crm/merge-engine";
import {
  create30SampleExpoCards,
  createSeedCustomerAssets,
  SAMPLE_50_CUSTOMS_CSV,
} from "../src/lib/expo-crm/sample-datasets";
import { runCsvRevivalCleaning } from "../src/lib/expo-crm/client";

describe("D3.3 Expo Card Wall, CSV Revival & Customer Asset Hub Engine", () => {
  it("calibrates confidence per VDGS9D6Q: malformed email <= 45 and any core field < 80 triggers yellow quick-fix", () => {
    const res = calibrateCardConfidence(
      {
        fullName: "Sabine Lindner",
        title: "Head of Procurement",
        company: "RheinArmaturen GmbH",
        email: "bad-email-without-at",
        phoneOrWhatsapp: "+49 211 884210",
        whatsappE164: "+49211884210",
        website: "https://rhein-armaturen.de",
        countryCode: "DE",
        language: "de",
      },
      {
        fullName: 96,
        title: 91,
        company: 95,
        email: 92,
        phoneOrWhatsapp: 90,
        website: 96,
      }
    );

    expect(res.confidence.email).toBeLessThanOrEqual(45);
    expect(res.needsQuickFix).toBe(true);
    expect(res.lowFields).toContain("email");
  });

  it("resolves missing card website via two-tier strategy while excluding free consumer email domains", () => {
    expect(
      resolveCardDomain({
        website: "https://www.vortex-valves.de/en",
        email: "k.weber@vortex-valves.de",
        company: "VortexValves GmbH",
      })
    ).toEqual({ rootDomain: "vortex-valves.de", method: "card_url" });

    expect(
      resolveCardDomain({
        website: "",
        email: "j.thornton@kestrel-fluid.co.uk",
        company: "Kestrel Fluid Engineering Ltd",
      })
    ).toEqual({ rootDomain: "kestrel-fluid.co.uk", method: "email_domain" });

    expect(
      resolveCardDomain(
        {
          website: "",
          email: "m.oconnor@gmail.com",
          company: "Celtic Water Solutions Ltd",
        },
        "celtic-water.co.uk"
      )
    ).toEqual({ rootDomain: "celtic-water.co.uk", method: "search_fallback" });

    expect(
      resolveCardDomain({
        website: "",
        email: "tnowak@outlook.com",
        company: "EuroTech Trade Partner",
      })
    ).toEqual({ rootDomain: "", method: "unresolved" });
  });

  it("enforces monotonic grade upgrades (never downgrades) and +15 face-to-face expo boost", () => {
    expect(mergeGradeMonotonic("A", "C")).toBe("A");
    expect(mergeGradeMonotonic("B", "A")).toBe("A");

    const upgraded = computeMergedGrade(76, "B", 74, true);
    expect(upgraded.totalScore).toBe(91);
    expect(upgraded.grade).toBe("A");
    expect(upgraded.upgraded).toBe(true);

    const noDowngrade = computeMergedGrade(88, "A", 55, false);
    expect(noDowngrade.grade).toBe("A");
    expect(noDowngrade.upgraded).toBe(false);
  });

  it("normalizes E.164 WhatsApp numbers and generates wa.me links", () => {
    const e164 = normalizeE164Phone("0170 482 9104", "DE");
    expect(e164).toBe("+491704829104");
    expect(buildWaMeUrl(e164, "Hi Klaus")).toBe("https://wa.me/491704829104?text=Hi%20Klaus");
    expect(normalizeDomainFromInput("https://sub.kestrel-fluid.co.uk/products")).toBe(
      "kestrel-fluid.co.uk"
    );
  });

  it("provides 30 skewed multilingual sample expo cards with B->A upgrades, yellow quick-fix cards, and missing-website backfills", () => {
    const cards = create30SampleExpoCards("gpt-4o");
    expect(cards).toHaveLength(30);
    expect(cards.filter((c) => c.upgradedGrade).length).toBeGreaterThanOrEqual(2);
    expect(cards.filter((c) => c.needsQuickFix).length).toBeGreaterThanOrEqual(5);
    expect(
      cards.filter(
        (c) => c.domainResolution === "email_domain" || c.domainResolution === "search_fallback"
      ).length
    ).toBeGreaterThanOrEqual(6);
  });

  it("parses 50-row mixed customs CSV, aggregates duplicate B/L rows by rootDomain, skips cached dead/peer rows, and preserves multi-source upgrades", () => {
    const parsed = parseCsvText(SAMPLE_50_CUSTOMS_CSV, "sample-50.csv");
    expect(parsed.rows).toHaveLength(50);

    const mappings = autoMapCsvColumns(parsed);
    expect(mappings.find((m) => m.targetField === "companyName")?.sourceHeader).toBe("Consignee Name");
    expect(mappings.find((m) => m.targetField === "websiteUrl")?.sourceHeader).toBe("采购商官网");
    expect(mappings.find((m) => m.targetField === "email")?.sourceHeader).toBe("Buyer Email");

    const seeds = createSeedCustomerAssets();
    const cleaned = runCsvRevivalCleaning(parsed, mappings, seeds);

    // Duplicate B/L rows (e.g. VortexValves 2 rows, Apex 2 rows) must aggregate into fewer unique companies
    expect(cleaned.length).toBeLessThan(50);
    const vortex = cleaned.find((r) => r.rootDomain === "vortex-valves.de");
    expect(vortex?.shipmentCount).toBe(2);
    expect(vortex?.disposition).toBe("merged_upgrade");
    expect(vortex?.grade).toBe("A");

    const skipped = cleaned.filter((r) => r.disposition === "cache_skipped");
    const eliminated = cleaned.filter((r) => r.disposition === "eliminated");
    const revived = cleaned.filter((r) => r.disposition === "revived_buyer");
    expect(skipped.length).toBeGreaterThanOrEqual(5);
    expect(eliminated.length).toBeGreaterThanOrEqual(3);
    expect(revived.length).toBeGreaterThanOrEqual(15);

    const exported = buildUtf8BomCsv(["Company", "Domain"], [["VortexValves, GmbH", "vortex-valves.de"]]);
    expect(exported.startsWith("\uFEFF")).toBe(true);
    expect(exported).toContain('"VortexValves, GmbH"');
  });
});
