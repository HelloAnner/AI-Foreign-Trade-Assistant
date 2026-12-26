import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";
import { POST as generateDraftRoute } from "../src/app/api/outreach/drafts/generate/route";
import { GET as listDraftsRoute } from "../src/app/api/outreach/drafts/route";
import { PATCH as patchDraftRoute } from "../src/app/api/outreach/drafts/[draftId]/route";
import { POST as enqueueRoute } from "../src/app/api/outreach/queue/enqueue/route";
import { GET as listQueueRoute } from "../src/app/api/outreach/queue/route";
import { POST as processQueueRoute } from "../src/app/api/outreach/queue/process/route";
import {
  GET as getSuppressionRoute,
  POST as addSuppressionRoute,
  DELETE as deleteSuppressionRoute,
} from "../src/app/api/outreach/suppression/route";
import { POST as whatsappRoute } from "../src/app/api/outreach/whatsapp/route";
import { GET as boardRoute } from "../src/app/api/outreach/board/route";

const SAMPLE_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf8",
);

function resetGlobals() {
  const g = globalThis as Record<string, unknown>;
  delete g.__ftaRuntime;
  delete g.__ftaOutreachService;
  delete g.__ftaOutreachDataDir;
}

describe("Next.js /api/outreach/* end-to-end API routes", () => {
  let tmpDir: string;
  const origDataDir = process.env.FTA_DATA_DIR;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-outreach-api-"));
    process.env.FTA_DATA_DIR = tmpDir;
    resetGlobals();

    const runtime = await getFtaRuntime();
    await runtime.db.upsertAccount({
      rootDomain: "rheinfluid.de",
      companyName: "RheinFluid Technik GmbH",
      websiteUrl: "https://rheinfluid.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      preferredLanguage: "de",
      timezone: "Europe/Berlin",
      grade: "A",
      sources: ["expo_batch_card"],
      productCategories: ["PN40 Gate Valves", "316L Flanges"],
      certifications: ["CE", "PED"],
    });
    await runtime.db.upsertDmuContact("rheinfluid.de", {
      id: "dmu_rhein_1",
      fullName: "Lukas Hartmann",
      title: "VP Supply Chain",
      email: "l.hartmann@rheinfluid.de",
      whatsapp: "+49 221 5550199",
      language: "de",
      timezone: "Europe/Berlin",
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mx.rheinfluid.de"],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: "valid",
        isCatchAll: false,
        confidenceScore: 93,
        gateDecision: "auto_send",
      },
    });
    await runtime.db.addEvidence("rheinfluid.de", {
      kind: "official_page",
      title: "PN40 Valve Catalog",
      excerpt: "RheinFluid sources PN40 316L flanges and gate valves for chemical plants in Cologne.",
      matchedDimensions: ["category", "certification"],
      capturedByAgent: "A2",
    });

    // Seed MX cache so preflight works offline without external DNS
    await runtime.cache.setMx("rheinfluid.de", {
      mxOk: true,
      mxHosts: ["mx.rheinfluid.de"],
      hasSpf: true,
      hasDmarc: true,
    });

    // Seed company PDF asset
    const pdfPath = path.join(tmpDir, "company", "assets", "pn40-catalog.pdf");
    await fs.mkdir(path.dirname(pdfPath), { recursive: true });
    await fs.writeFile(pdfPath, SAMPLE_PDF);
    await runtime.db.registerCompanyAsset({
      id: "asset_pn40",
      filename: "PN40-316L-Catalog.pdf",
      storedPath: pdfPath,
      mimeType: "application/pdf",
      sizeBytes: SAMPLE_PDF.length,
      kind: "product_catalog",
      language: "de",
      skuTags: ["PN40", "316L", "valve"],
      uploadedAt: new Date().toISOString(),
    });

    // Seed sender account
    await runtime.providers.updateConfig(
      {
        mailAccounts: [
          {
            id: "mail_1",
            label: "Export Sales",
            fromName: "Alex Chen",
            fromEmail: "alex@ruiflow.com",
            smtpHost: "smtp.ruiflow.com",
            smtpPort: 465,
            smtpSecure: true,
            smtpUser: "alex@ruiflow.com",
            smtpSecretRef: "smtp.mail1",
            imapPort: 993,
            imapSecure: true,
            dailyLimit: 40,
            minIntervalSec: 180,
            maxIntervalSec: 480,
            enabled: true,
          },
        ],
      },
      { "smtp.mail1": "TopSecretPass123!" },
    );
  });

  afterEach(async () => {
    resetGlobals();
    if (origDataDir === undefined) delete process.env.FTA_DATA_DIR;
    else process.env.FTA_DATA_DIR = origDataDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("executes full HTTP flow: generate -> switch language -> enqueue -> dryRun process -> suppression -> whatsapp -> board", async () => {
    // 1) POST /api/outreach/drafts/generate
    const genRes = await generateDraftRoute(
      new NextRequest("http://localhost:3000/api/outreach/drafts/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rootDomain: "rheinfluid.de",
          scenario: "expo_followup",
          language: "de",
          customExpoNote: "Valve World Düsseldorf: need PN40 316L gate valves",
          useLlm: false,
        }),
      }),
    );
    expect(genRes.status).toBe(201);
    const genJson = await genRes.json();
    expect(genJson.ok).toBe(true);
    expect(genJson.draft.antiAiAudit.passed).toBe(true);
    expect(genJson.draft.selectedAttachmentIds).toContain("asset_pn40");
    expect(genJson.draft.whatsappLink).toMatch(/^https:\/\/wa\.me\/492215550199\?text=/);
    const draftId: string = genJson.draft.id;

    // 2) PATCH /api/outreach/drafts/:draftId -> 1-click switch to French (fr)
    const patchRes = await patchDraftRoute(
      new NextRequest(`http://localhost:3000/api/outreach/drafts/${draftId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rootDomain: "rheinfluid.de", language: "fr", useLlm: false }),
      }),
      { params: Promise.resolve({ draftId }) },
    );
    expect(patchRes.status).toBe(200);
    const patchJson = await patchRes.json();
    expect(patchJson.draft.language).toBe("fr");
    expect(patchJson.draft.antiAiAudit.passed).toBe(true);

    // 3) GET /api/outreach/drafts
    const listRes = await listDraftsRoute(
      new NextRequest("http://localhost:3000/api/outreach/drafts?rootDomain=rheinfluid.de"),
    );
    expect((await listRes.json()).count).toBe(1);

    // 4) POST /api/outreach/queue/enqueue + dryRun process
    const enqRes = await enqueueRoute(
      new NextRequest("http://localhost:3000/api/outreach/queue/enqueue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [{ rootDomain: "rheinfluid.de", draftId }],
          sendNow: false,
        }),
      }),
    );
    expect(enqRes.status).toBe(201);
    const enqJson = await enqRes.json();
    expect(enqJson.enqueued).toHaveLength(1);

    const queueRes = await listQueueRoute(new NextRequest("http://localhost:3000/api/outreach/queue"));
    expect((await queueRes.json()).count).toBe(1);

    const procRes = await processQueueRoute(
      new NextRequest("http://localhost:3000/api/outreach/queue/process", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ forceSendNow: true, dryRun: true }),
      }),
    );
    expect(procRes.status).toBe(200);
    const procJson = await procRes.json();
    expect(procJson.report.sent).toBe(1);
    expect(procJson.quota.totalSentToday).toBe(1);

    // 5) Suppression CRUD
    const addSupRes = await addSuppressionRoute(
      new NextRequest("http://localhost:3000/api/outreach/suppression", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "optout@rheinfluid.de", reason: "recipient_unsubscribed" }),
      }),
    );
    expect(addSupRes.status).toBe(201);
    const listSupRes = await getSuppressionRoute();
    expect((await listSupRes.json()).count).toBe(1);
    const delSupRes = await deleteSuppressionRoute(
      new NextRequest("http://localhost:3000/api/outreach/suppression", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "optout@rheinfluid.de" }),
      }),
    );
    expect((await delSupRes.json()).removed).toBe(true);

    // 6) Standalone WhatsApp endpoint (Arabic)
    const waRes = await whatsappRoute(
      new NextRequest("http://localhost:3000/api/outreach/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scenario: "radar_strike",
          language: "ar",
          contactName: "Tariq Al-Mansoor",
          buyerCompany: "Gulf Energy Valves",
          supplierName: "RuiFlow Valves",
          senderName: "Alex",
          factSnippet: "API 6D DN250 expansion",
          valueHook: "316L Ball Valves (CE/API 6D)",
          rawPhone: "+971 50 998 1122",
          countryCode: "AE",
        }),
      }),
    );
    expect(waRes.status).toBe(200);
    const waJson = await waRes.json();
    expect(waJson.e164Digits).toBe("971509981122");
    expect(waJson.charCount).toBeLessThanOrEqual(260);
    expect(waJson.whatsappLink).toMatch(/^https:\/\/wa\.me\/971509981122\?text=/);

    // 7) GET /api/outreach/board
    const boardRes = await boardRoute();
    expect(boardRes.status).toBe(200);
    const boardJson = await boardRes.json();
    expect(boardJson.board.quota.totalSentToday).toBe(1);
    expect(boardJson.board.availablePdfAssets.length).toBeGreaterThanOrEqual(1);
    expect(boardJson.board.columns.in_progress.length).toBe(1);
  });
});
