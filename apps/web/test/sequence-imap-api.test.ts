import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";
import { POST as generateDraftRoute } from "../src/app/api/outreach/drafts/generate/route";
import { POST as enqueueRoute } from "../src/app/api/outreach/queue/enqueue/route";
import { POST as processQueueRoute } from "../src/app/api/outreach/queue/process/route";
import { GET as sequencesRoute } from "../src/app/api/outreach/sequences/route";
import { POST as sequencesTickRoute } from "../src/app/api/outreach/sequences/tick/route";
import { POST as previewStepRoute } from "../src/app/api/outreach/sequences/[domain]/preview-step/route";
import { POST as switchContactRoute } from "../src/app/api/outreach/sequences/[domain]/switch-contact/route";
import { GET as imapPollStatusRoute, POST as imapPollRoute } from "../src/app/api/outreach/imap/poll/route";
import { POST as imapIngestRoute } from "../src/app/api/outreach/imap/ingest/route";
import { GET as inboxListRoute } from "../src/app/api/outreach/inbox/route";
import { GET as inboxGetRoute, PATCH as inboxPatchRoute } from "../src/app/api/outreach/inbox/[replyId]/route";
import { GET as bouncesRoute } from "../src/app/api/outreach/bounces/route";
import { GET as boardRoute } from "../src/app/api/outreach/board/route";

function resetGlobals() {
  const g = globalThis as Record<string, unknown>;
  delete g.__ftaRuntime;
  delete g.__ftaOutreachService;
  delete g.__ftaOutreachDataDir;
}

describe("Next.js /api/outreach/* S5 Sequence, IMAP Circuit Breaker, Inbox & Bounces API routes", () => {
  let tmpDir: string;
  const origDataDir = process.env.FTA_DATA_DIR;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-s5-api-"));
    process.env.FTA_DATA_DIR = tmpDir;
    resetGlobals();

    const runtime = await getFtaRuntime();
    await runtime.db.upsertAccount({
      rootDomain: "nordic-valves.de",
      companyName: "Nordic Valves GmbH",
      websiteUrl: "https://nordic-valves.de",
      countryCode: "DE",
      tradeBloc: "DACH",
      preferredLanguage: "de",
      timezone: "Europe/Berlin",
      grade: "A",
      sources: ["keyword_search"],
      productCategories: ["PN40 Ball Valves"],
      certifications: ["CE", "PED"],
    });
    await runtime.db.upsertDmuContact("nordic-valves.de", {
      id: "dmu_nordic_1",
      fullName: "Tobias Richter",
      title: "Head of Procurement",
      email: "t.richter@nordic-valves.de",
      language: "de",
      timezone: "Europe/Berlin",
      dmuScore: 90,
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mx.nordic-valves.de"],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: "valid",
        isCatchAll: false,
        confidenceScore: 94,
        gateDecision: "auto_send",
      },
    });
    await runtime.db.upsertDmuContact("nordic-valves.de", {
      id: "dmu_nordic_backup",
      fullName: "Julia Becker",
      title: "VP Supply Chain",
      email: "j.becker@nordic-valves.de",
      language: "de",
      timezone: "Europe/Berlin",
      dmuScore: 92,
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: ["mx.nordic-valves.de"],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: "valid",
        isCatchAll: false,
        confidenceScore: 91,
        gateDecision: "auto_send",
      },
    });
    await runtime.db.addEvidence("nordic-valves.de", {
      kind: "official_page",
      title: "DN250 PN40 Valve Range",
      excerpt: "Nordic Valves supplies PN40 316L valves certified to CE and PED across Northern Europe.",
      matchedDimensions: ["category", "certification"],
      capturedByAgent: "A2",
    });
    await runtime.cache.setMx("nordic-valves.de", {
      mxOk: true,
      mxHosts: ["mx.nordic-valves.de"],
      hasSpf: true,
      hasDmarc: true,
    });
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

  it("exercises full S5 HTTP lifecycle: D0 send -> preview D3 -> tick D3 -> bounce + switch contact -> colleague high-intent reply circuit break -> inbox PATCH -> board", async () => {
    // 1) Generate & dry-run send D0
    const genRes = await generateDraftRoute(
      new NextRequest("http://localhost:3000/api/outreach/drafts/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rootDomain: "nordic-valves.de", language: "de", useLlm: false }),
      }),
    );
    const { draft } = await genRes.json();

    await enqueueRoute(
      new NextRequest("http://localhost:3000/api/outreach/queue/enqueue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ rootDomain: "nordic-valves.de", draftId: draft.id }], sendNow: false }),
      }),
    );
    await processQueueRoute(
      new NextRequest("http://localhost:3000/api/outreach/queue/process", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ forceSendNow: true, dryRun: true }),
      }),
    );

    // 2) GET /api/outreach/sequences
    const seqListRes = await sequencesRoute(new NextRequest("http://localhost:3000/api/outreach/sequences"));
    const seqListJson = await seqListRes.json();
    expect(seqListJson.count).toBe(1);
    expect(seqListJson.sequences[0].status).toBe("in_progress");

    // 3) POST /api/outreach/sequences/nordic-valves.de/preview-step (D3 compliance & lead time)
    const prevRes = await previewStepRoute(
      new NextRequest("http://localhost:3000/api/outreach/sequences/nordic-valves.de/preview-step", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stepKey: "D3", useLlm: false }),
      }),
      { params: Promise.resolve({ domain: "nordic-valves.de" }) },
    );
    const prevJson = await prevRes.json();
    expect(prevRes.status).toBe(200);
    expect(prevJson.step.angle).toBe("compliance_leadtime");
    expect(prevJson.step.audit.passed).toBe(true);
    expect(prevJson.step.inReplyTo).toBeTruthy();

    // 4) POST /api/outreach/sequences/tick -> enqueue D3
    const tickRes = await sequencesTickRoute(
      new NextRequest("http://localhost:3000/api/outreach/sequences/tick", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rootDomain: "nordic-valves.de", forceNextStep: true, useLlm: false }),
      }),
    );
    const tickJson = await tickRes.json();
    expect(tickJson.report.materialized[0].enqueued).toBe(true);

    // 5) Hard bounce via POST /api/outreach/imap/ingest -> GET /api/outreach/bounces -> POST switch-contact
    const bounceRes = await imapIngestRoute(
      new NextRequest("http://localhost:3000/api/outreach/imap/ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fromEmail: "MAILER-DAEMON@mx.nordic-valves.de",
          subject: "Delivery Status Notification (Failure)",
          bodyText: "Final-Recipient: rfc822; t.richter@nordic-valves.de\nStatus: 5.1.1\n550 5.1.1 User unknown",
          useLlm: false,
        }),
      }),
    );
    const bounceJson = await bounceRes.json();
    expect(bounceJson.outcome.action).toBe("hard_bounce");

    const bouncesListRes = await bouncesRoute(
      new NextRequest("http://localhost:3000/api/outreach/bounces?status=pending_switch"),
    );
    const bouncesListJson = await bouncesListRes.json();
    expect(bouncesListJson.count).toBe(1);
    expect(bouncesListJson.alerts[0].backupContacts[0].contactId).toBe("dmu_nordic_backup");

    const swapRes = await switchContactRoute(
      new NextRequest("http://localhost:3000/api/outreach/sequences/nordic-valves.de/switch-contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ newContactId: "dmu_nordic_backup", resume: true }),
      }),
      { params: Promise.resolve({ domain: "nordic-valves.de" }) },
    );
    const swapJson = await swapRes.json();
    expect(swapRes.status).toBe(200);
    expect(swapJson.sequence.contactEmail).toBe("j.becker@nordic-valves.de");

    // 6) High-intent colleague reply -> circuit break + unified inbox + PATCH status=replied
    const replyRes = await imapIngestRoute(
      new NextRequest("http://localhost:3000/api/outreach/imap/ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fromEmail: "m.schmidt@nordic-valves.de",
          fromName: "Martin Schmidt",
          subject: "Anfrage Preisliste & Muster PN40",
          bodyText: "Bitte senden Sie uns ein Angebot mit MOQ und ein Muster für PN40.",
          useLlm: false,
          dryRunWebhook: true,
        }),
      }),
    );
    const replyJson = await replyRes.json();
    expect(replyJson.outcome.action).toBe("circuit_broken");
    expect(replyJson.outcome.intent).toBe("positive_rfq");
    const replyId: string = replyJson.outcome.inboxItem.id;

    const inboxRes = await inboxListRoute(
      new NextRequest("http://localhost:3000/api/outreach/inbox?intent=positive_rfq"),
    );
    const inboxJson = await inboxRes.json();
    expect(inboxJson.count).toBe(1);
    expect(inboxJson.items[0].id).toBe(replyId);

    const getOneRes = await inboxGetRoute(
      new NextRequest(`http://localhost:3000/api/outreach/inbox/${replyId}`),
      { params: Promise.resolve({ replyId }) },
    );
    expect((await getOneRes.json()).item.id).toBe(replyId);

    const patchInboxRes = await inboxPatchRoute(
      new NextRequest(`http://localhost:3000/api/outreach/inbox/${replyId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "replied" }),
      }),
      { params: Promise.resolve({ replyId }) },
    );
    expect((await patchInboxRes.json()).item.status).toBe("replied");

    // 7) IMAP poller start/stop & status + enriched Board snapshot
    const pollStartRes = await imapPollRoute(
      new NextRequest("http://localhost:3000/api/outreach/imap/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "start", pollIntervalMs: 60_000 }),
      }),
    );
    expect((await pollStartRes.json()).status.active).toBe(true);

    const pollStopRes = await imapPollRoute(
      new NextRequest("http://localhost:3000/api/outreach/imap/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      }),
    );
    expect((await pollStopRes.json()).status.active).toBe(false);

    const statusRes = await imapPollStatusRoute();
    expect((await statusRes.json()).ok).toBe(true);

    const boardRes = await boardRoute();
    const boardJson = await boardRes.json();
    expect(boardJson.board.columns.replied_circuit_broken).toHaveLength(1);
    expect(boardJson.board.inboxSummary.total).toBe(1);
  });
});
