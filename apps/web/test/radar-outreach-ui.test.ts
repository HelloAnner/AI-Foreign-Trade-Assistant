import { describe, expect, it } from "vitest";
import {
  autoPolishAntiAiCopy,
  buildFeishuInteractiveCard,
  buildRadarDedupKey,
  buildWecomMarkdownCard,
  buildWhatsAppLaunchUrl,
  classifyEmailGateTier,
  computeRadarNormalizedHash,
  computeTimezoneWindow,
  convertRadarAlertToOutreachItem,
  evaluatePreSendHardGate,
  isWithinCooldownWindow,
  lintOutreachCopy,
  localizeOutreachDraft,
  MAX_PDF_ATTACHMENT_BYTES,
  validateWhatsAppScript,
} from "../src/lib/radar-outreach/engine";
import {
  createSeedOutreachItems,
  createSeedRadarAlerts,
  createSeedRadarWatchlist,
  DEFAULT_OUTREACH_ATTACHMENTS,
} from "../src/lib/radar-outreach/seed-data";
import { computeRadarTelemetry } from "../src/lib/radar-outreach/client";

describe("D4.3 Radar Alert Center & Batch Outreach Review Workbench Engine", () => {
  it("provides 20+ monitored watchlist targets with zero-false-positive L1 hash normalization", () => {
    const watchlist = createSeedRadarWatchlist();
    const alerts = createSeedRadarAlerts();

    expect(watchlist.length).toBeGreaterThanOrEqual(20);
    expect(watchlist.filter((w) => w.entityKind === "key_buyer").length).toBeGreaterThanOrEqual(15);
    expect(alerts.filter((a) => a.severity === "high").length).toBeGreaterThanOrEqual(3);
    expect(alerts.filter((a) => a.severity === "medium").length).toBeGreaterThanOrEqual(2);

    const telemetry = computeRadarTelemetry(watchlist, alerts);
    expect(telemetry.totalMonitored).toBe(watchlist.length);
    expect(telemetry.falsePositiveRatePct).toBe(0);

    // L1 normalizer must strip copyright years, timestamps, cookies, session tokens -> identical hash
    const pageV1 = `
      Vortex Valves GmbH Industrial Portfolio
      316L Ball Valves DN15-DN125 PN40
      Copyright 2025 Vortex Valves GmbH
      Last Updated: 2026-12-26 09:00:00
      We use cookies to improve your browsing experience.
      session_id=abc123def456
    `;
    const pageV2OnlyNoiseChanged = `
      Vortex Valves GmbH Industrial Portfolio
      316L Ball Valves DN15-DN125 PN40
      © 2026 Vortex Valves GmbH All Rights Reserved
      Last Updated: 2026-12-27 14:32:10
      Accept all cookies · Cookie settings
      session_id=xyz987uvw654
    `;
    const pageV3RealChange = `
      Vortex Valves GmbH Industrial Portfolio
      NEW: Launching VortexPro 316L DN150-DN250 PN64 High-Pressure Series
      © 2026 Vortex Valves GmbH
    `;

    const h1 = computeRadarNormalizedHash(pageV1);
    const h2 = computeRadarNormalizedHash(pageV2OnlyNoiseChanged);
    const h3 = computeRadarNormalizedHash(pageV3RealChange);

    expect(h1.hash).toBe(h2.hash);
    expect(h2.strippedNoise.length).toBeGreaterThanOrEqual(3);
    expect(h3.hash).not.toBe(h1.hash);
  });

  it("enforces 14-day cooldown dedup keys and builds Feishu Interactive Card 2.0 + WeCom Markdown payloads", () => {
    const key1 = buildRadarDedupKey("vortex-valves.de", "new_product_line", "DN150-DN250 316L!");
    const key2 = buildRadarDedupKey("VORTEX-VALVES.DE", "new_product_line", "dn150 dn250 316l");
    expect(key1).toBe(key2);

    const now = Date.parse("2026-12-27T00:00:00Z");
    expect(isWithinCooldownWindow("2026-12-20T00:00:00Z", now, 14)).toBe(true);
    expect(isWithinCooldownWindow("2026-12-01T00:00:00Z", now, 14)).toBe(false);

    const alert = createSeedRadarAlerts()[0]!;
    const feishu = buildFeishuInteractiveCard(alert, "https://tp.example.com");
    expect(feishu.msg_type).toBe("interactive");
    expect(feishu.card.schema).toBe("2.0");
    expect(feishu.card.header.template).toBe("red");
    const serialized = JSON.stringify(feishu);
    expect(serialized).toContain("/outreach?draftId=");
    expect(serialized).toContain("source=radar");
    expect(serialized).toContain(alert.watchUrl);

    const wecom = buildWecomMarkdownCard(alert, "https://tp.example.com");
    expect(wecom.msgtype).toBe("markdown");
    expect(wecom.markdown.content).toContain("/outreach?draftId=");
  });

  it("converts a radar alert into a unified outreach review item in 2-step pursuit flow", () => {
    const alert = createSeedRadarAlerts()[0]!;
    const item = convertRadarAlertToOutreachItem(alert, {
      approveImmediately: true,
      attachmentIds: ["asset-catalog-de", "asset-ped-test"],
    });

    expect(item.scenario).toBe("radar_pursuit");
    expect(item.radarAlertId).toBe(alert.id);
    expect(item.boardColumn).toBe("queued_d0");
    expect(item.sequenceStatus).toBe("queued_throttled");
    expect(item.attachmentIds).toEqual(["asset-catalog-de", "asset-ped-test"]);
    expect(item.steps.find((s) => s.stepKey === "D0")?.status).toBe("scheduled");
  });

  it("detects banned AI-flavor cliches, >180-word bloat, and polishes copy cleanly", () => {
    const badCopy =
      "I hope this email finds you well. We are a leading manufacturer in China offering high quality and competitive price. Please do not hesitate to contact us for win-win cooperation.";
    const res = lintOutreachCopy(badCopy, ["316L DN50 valve"]);
    expect(res.passed).toBe(false);
    expect(res.matchedCliches.length).toBeGreaterThanOrEqual(4);
    expect(res.factAnchored).toBe(false);

    const bloatedCopy = Array.from({ length: 195 }, () => "stainless").join(" ") + " 316L";
    const bloatRes = lintOutreachCopy(bloatedCopy, ["316L"]);
    expect(bloatRes.passed).toBe(false);
    expect(bloatRes.issues.some((i) => i.category === "word_limit")).toBe(true);

    const polished = autoPolishAntiAiCopy(badCopy);
    expect(polished.toLowerCase()).not.toContain("hope this email finds you well");
    expect(polished.toLowerCase()).not.toContain("win-win cooperation");

    const goodSeed = createSeedOutreachItems()[0]!;
    const goodRes = lintOutreachCopy(goodSeed.bodyText, goodSeed.anchoredFacts);
    expect(goodRes.passed).toBe(true);
    expect(goodRes.wordCount).toBeLessThanOrEqual(180);
  });

  it("enforces all 4 deterministic pre-send hard gates (85/55, Catch-All confirm, suppression, <=10MB PDF)", () => {
    const items = createSeedOutreachItems();

    // 1. 85+ Green Auto-Pass
    const greenItem = items.find((i) => i.emailConfidence >= 85 && i.boardColumn === "draft_review")!;
    const greenGate = evaluatePreSendHardGate(greenItem, DEFAULT_OUTREACH_ATTACHMENTS);
    expect(classifyEmailGateTier(greenItem.emailConfidence)).toBe("green_auto");
    expect(greenGate.canSend).toBe(true);

    // 2. 55-84 Catch-All requires explicit manualApprovedBy
    const yellowItem = items.find((i) => i.emailGateTier === "yellow_catchall")!;
    const yellowBlocked = evaluatePreSendHardGate(yellowItem, DEFAULT_OUTREACH_ATTACHMENTS);
    expect(yellowBlocked.canSend).toBe(false);
    expect(yellowBlocked.needsManualConfirm).toBe(true);

    const yellowConfirmed = evaluatePreSendHardGate(
      { ...yellowItem, manualApprovedBy: "Anner" },
      DEFAULT_OUTREACH_ATTACHMENTS
    );
    expect(yellowConfirmed.canSend).toBe(true);

    // 3. <55 Red Hard Block
    const redItem = items.find((i) => i.emailGateTier === "red_blocked")!;
    const redGate = evaluatePreSendHardGate(redItem, DEFAULT_OUTREACH_ATTACHMENTS);
    expect(redGate.canSend).toBe(false);
    expect(redGate.checks.find((c) => c.id === "email_gate")?.code).toBe("ERR_EMAIL_GATE_BLOCKED");

    // 4. Suppression blacklist & >10MB PDF attachment ceiling
    const suppressedGate = evaluatePreSendHardGate(
      { ...greenItem, suppressed: true },
      DEFAULT_OUTREACH_ATTACHMENTS
    );
    expect(suppressedGate.canSend).toBe(false);
    expect(suppressedGate.checks.find((c) => c.id === "suppression")?.code).toBe(
      "ERR_SUPPRESSED_RECIPIENT"
    );

    const hugePdf = [
      ...DEFAULT_OUTREACH_ATTACHMENTS,
      {
        id: "asset-huge",
        filename: "Oversized_Catalog.pdf",
        language: "EN" as const,
        assetType: "catalog" as const,
        sizeBytes: MAX_PDF_ATTACHMENT_BYTES + 500_000,
        pageCount: 120,
      },
    ];
    const overSizeGate = evaluatePreSendHardGate(
      { ...greenItem, attachmentIds: ["asset-huge"] },
      hugePdf
    );
    expect(overSizeGate.canSend).toBe(false);
    expect(overSizeGate.checks.find((c) => c.id === "attachment_size")?.code).toBe(
      "ERR_ATTACHMENT_OVER_10MB"
    );
  });

  it("localizes copy across all 6 business languages and validates WhatsApp <=260 chars + wa.me links", () => {
    const sample = createSeedOutreachItems()[0]!;
    for (const lang of ["EN", "DE", "FR", "ES", "AR", "JA"] as const) {
      const out = localizeOutreachDraft(sample, lang, "engineering_consultant");
      expect(out.subject.length).toBeGreaterThan(8);
      expect(out.bodyText.length).toBeGreaterThan(40);
      expect(out.whatsappScript.length).toBeLessThanOrEqual(260);
      const waCheck = validateWhatsAppScript(out.whatsappScript);
      expect(waCheck.valid).toBe(true);
    }

    const waUrl = buildWhatsAppLaunchUrl("+49 170 482 9104", "Hi Klaus, sharing 316L spec sheet.");
    expect(waUrl).toBe(
      "https://wa.me/491704829104?text=Hi%20Klaus%2C%20sharing%20316L%20spec%20sheet."
    );
  });

  it("evaluates IANA working windows accurately including GCC Sun-Thu workweek", () => {
    // Monday 2026-12-28 09:00 UTC -> 10:00 in Europe/Berlin (inside Mon-Fri 08:30-17:30)
    const monMorningUtc = new Date("2026-12-28T09:00:00Z");
    const berlin = computeTimezoneWindow("Europe/Berlin", "DE", monMorningUtc);
    expect(berlin.inWorkingWindow).toBe(true);
    expect(berlin.workweekLabel).toContain("周一–周五");

    // Sunday 2026-12-27 07:00 UTC -> 11:00 in Asia/Dubai (GCC Sun-Thu working window!)
    const sunDubaiUtc = new Date("2026-12-27T07:00:00Z");
    const dubai = computeTimezoneWindow("Asia/Dubai", "AE", sunDubaiUtc);
    expect(dubai.inWorkingWindow).toBe(true);
    expect(dubai.workweekLabel).toContain("周日–周四");

    // Sunday in Berlin -> outside working window
    const berlinSun = computeTimezoneWindow("Europe/Berlin", "DE", sunDubaiUtc);
    expect(berlinSun.inWorkingWindow).toBe(false);
  });
});
