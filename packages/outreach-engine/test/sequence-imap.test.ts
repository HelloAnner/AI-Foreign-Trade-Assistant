import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FtaRuntime } from "@fta/core";
import {
  OutreachService,
  auditFollowUpStep,
  detectAutoOoo,
  detectHardBounceDsn,
  parseRawRfc822Message,
  type ImapFetchedMessage,
  type SmtpSendPayload,
} from "../src/index.js";

async function seedSupplierAndBuyer(
  runtime: FtaRuntime,
  params: {
    domain: string;
    companyName: string;
    countryCode: string;
    language: "en" | "de" | "fr" | "es" | "ar" | "ja";
    timezone: string;
    primaryContact: { id: string; fullName: string; title: string; email: string };
    backupContacts?: Array<{
      id: string;
      fullName: string;
      title: string;
      email: string;
      dmuScore: number;
      confidenceScore: number;
    }>;
  },
) {
  await runtime.db.saveCompanyProfile({
    factoryCapacity: {
      companyName: "瑞流精密阀门制造",
      englishName: "RuiFlow Precision Valves Co., Ltd.",
      monthlyCapacity: "25,000 valves/month",
    },
    categoriesAndProcess: {
      coreCategories: ["Industrial Ball Valves", "316L Flanges"],
      flagshipModels: ["RF-DN250-PN40 Floating Ball Valve"],
      materialsAndSpecs: ["316L Stainless Steel", "EN 10204 3.1"],
    },
    certificationsAndAudits: {
      productCerts: ["CE", "PED 2014/68/EU", "API 6D"],
      managementSystems: ["ISO 9001:2015"],
      factoryAudits: ["TÜV Rheinland"],
      keyClientCases: ["a German chemical distributor (DN250 316L, 0.0% rejection across 4 lots)"],
    },
    tradeAndFlexibility: {
      moq: "50 pcs trial order",
      sampleLeadTimeDays: 7,
      bulkLeadTimeDays: 24,
      supportedIncoterms: ["FOB", "CIF", "DDP"],
    },
    senderPersona: {
      senderName: "Alex Chen",
      senderTitle: "Export Engineering Director",
      communicationStyle: "engineering_consultant",
    },
  });

  await runtime.db.upsertAccount({
    rootDomain: params.domain,
    companyName: params.companyName,
    websiteUrl: `https://${params.domain}`,
    countryCode: params.countryCode,
    preferredLanguage: params.language,
    timezone: params.timezone,
    grade: "A",
    sources: ["keyword_search"],
    productCategories: ["PN40 Ball Valves", "316L Flanges"],
    certifications: ["CE", "PED"],
  });

  await runtime.db.upsertDmuContact(params.domain, {
    id: params.primaryContact.id,
    fullName: params.primaryContact.fullName,
    title: params.primaryContact.title,
    email: params.primaryContact.email,
    language: params.language,
    timezone: params.timezone,
    dmuScore: 92,
    verification: {
      g1SyntaxOk: true,
      isDisposable: false,
      isRoleBased: false,
      g2MxOk: true,
      mxHosts: [`mx.${params.domain}`],
      hasSpf: true,
      hasDmarc: true,
      g3SmtpChecked: true,
      smtpDeliverable: "valid",
      isCatchAll: false,
      confidenceScore: 95,
      gateDecision: "auto_send",
    },
  });

  for (const b of params.backupContacts ?? []) {
    await runtime.db.upsertDmuContact(params.domain, {
      id: b.id,
      fullName: b.fullName,
      title: b.title,
      email: b.email,
      language: params.language,
      timezone: params.timezone,
      dmuScore: b.dmuScore,
      verification: {
        g1SyntaxOk: true,
        isDisposable: false,
        isRoleBased: false,
        g2MxOk: true,
        mxHosts: [`mx.${params.domain}`],
        hasSpf: true,
        hasDmarc: true,
        g3SmtpChecked: true,
        smtpDeliverable: b.confidenceScore >= 85 ? "valid" : "catch_all",
        isCatchAll: b.confidenceScore < 85,
        confidenceScore: b.confidenceScore,
        gateDecision: b.confidenceScore >= 85 ? "auto_send" : "manual_review",
      },
    });
  }

  await runtime.db.addEvidence(params.domain, {
    kind: "official_page",
    title: "PN40 Ball Valve Spec",
    excerpt: `${params.companyName} distributes DN250 PN40 316L ball valves certified to CE and PED.`,
    matchedDimensions: ["category", "certification"],
    capturedByAgent: "A2",
  });

  await runtime.cache.setMx(params.domain, {
    mxOk: true,
    mxHosts: [`mx.${params.domain}`],
    hasSpf: true,
    hasDmarc: true,
  });

  await runtime.providers.updateConfig(
    {
      mailAccounts: [
        {
          id: "mail_primary",
          label: "Export Sales",
          fromName: "Alex Chen",
          fromEmail: "alex@ruiflow.com",
          smtpHost: "smtp.ruiflow.com",
          smtpPort: 465,
          smtpSecure: true,
          smtpUser: "alex@ruiflow.com",
          smtpSecretRef: "mail.primary.smtp",
          imapHost: "imap.ruiflow.com",
          imapPort: 993,
          imapSecure: true,
          imapUser: "alex@ruiflow.com",
          imapSecretRef: "mail.primary.imap",
          dailyLimit: 50,
          minIntervalSec: 180,
          maxIntervalSec: 480,
          enabled: true,
        },
      ],
      webhooks: [
        {
          id: "wh_feishu_1",
          kind: "feishu",
          label: "外贸作战群",
          enabled: true,
          secretRef: "webhook.feishu.sales",
          signSecretRef: "webhook.feishu.sales.sign",
        },
      ],
    },
    {
      "mail.primary.smtp": "SmtpSecret#999!",
      "mail.primary.imap": "ImapSecret#888!",
      "webhook.feishu.sales": "https://open.feishu.cn/open-apis/bot/v2/hook/test-sales-hook",
      "webhook.feishu.sales.sign": "FeishuSignSecret123",
    },
  );
}

describe("@fta/outreach-engine — S5 Multi-Step Sequences, IMAP Circuit Breaker & AI Intent", () => {
  let tmpDir: string;
  let runtime: FtaRuntime;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-s5-seq-imap-"));
    runtime = new FtaRuntime({ dataDir: tmpDir, masterKey: "test-master-key-s5-seq-imap-32b" });
    await runtime.ensureInitialized();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("DoD #1: generates angle-shifted D3/D7/D14 follow-ups reading prior bodies, preserves RFC threading, and rejects mechanical clichés", async () => {
    await seedSupplierAndBuyer(runtime, {
      domain: "vortex-valves.de",
      companyName: "Vortex Valves GmbH",
      countryCode: "DE",
      language: "de",
      timezone: "Europe/Berlin",
      primaryContact: {
        id: "dmu_weber",
        fullName: "Klaus Weber",
        title: "Head of Procurement",
        email: "k.weber@vortex-valves.de",
      },
    });

    const sentPayloads: SmtpSendPayload[] = [];
    let currentClock = new Date("2026-12-28T09:00:00.000Z"); // Monday 10:00 Berlin

    const service = new OutreachService(runtime, {
      nowFn: () => currentClock,
      randomFn: () => 0.1,
      transportFactory: () => ({
        async sendMail(payload) {
          sentPayloads.push(payload);
          return { messageId: payload.messageId, response: "250 OK" };
        },
      }),
      // Simulate a bad LLM that tries to write a mechanical "Just following up" email -> must be rejected & cleanly replaced!
      llmCaller: async () => ({
        text: JSON.stringify({
          subject: "Re: Follow up",
          bodyText: "Hi Klaus, just following up on my last email. Did you get my last email?",
        }),
        model: "mock-bad-llm",
      }),
    });

    // 1) Generate & send D0
    const draft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    const enq = await service.enqueueDrafts({
      items: [{ rootDomain: "vortex-valves.de", draftId: draft.id }],
      sendNow: true,
    });
    expect(enq.dispatchReport?.sent).toBe(1);
    const d0MsgId = sentPayloads[0]!.messageId;

    const seqAfterD0 = await runtime.db.getSequence("vortex-valves.de");
    expect(seqAfterD0?.status).toBe("in_progress");
    expect(seqAfterD0?.steps.find((s) => s.stepKey === "D0")?.status).toBe("sent");
    expect(seqAfterD0?.steps.find((s) => s.stepKey === "D3")?.scheduledAt).toBeTruthy();
    expect(seqAfterD0?.steps.find((s) => s.stepKey === "D7")?.scheduledAt).toBeTruthy();
    expect(seqAfterD0?.steps.find((s) => s.stepKey === "D14")?.scheduledAt).toBeTruthy();

    // 2) Advance clock +3 days -> D3 (compliance & lead time angle)
    currentClock = new Date("2026-12-31T09:00:00.000Z");
    const tickD3 = await service.tickDueSequences({
      now: currentClock,
      autoProcessQueue: true,
      forceSendNow: true,
      useLlm: true, // exercises mechanical-cliché rejection & clean German fallback!
    });
    expect(tickD3.materialized).toHaveLength(1);
    expect(tickD3.materialized[0]!.stepKey).toBe("D3");
    expect(tickD3.materialized[0]!.angle).toBe("compliance_leadtime");
    expect(tickD3.materialized[0]!.enqueued).toBe(true);
    expect(tickD3.dispatchReport?.sent).toBe(1);

    const d3Payload = sentPayloads[1]!;
    expect(d3Payload.subject).toMatch(/^Re:/);
    expect(d3Payload.inReplyTo).toBe(d0MsgId);
    expect(d3Payload.references).toContain(d0MsgId);
    expect(d3Payload.text).toMatch(/CE|PED|ISO 9001|24/);
    expect(d3Payload.text.toLowerCase()).not.toContain("just following up");

    // 3) Advance clock +7 days from D0 -> D7 (case study & free sample angle)
    currentClock = new Date("2027-01-04T09:00:00.000Z");
    const tickD7 = await service.tickDueSequences({
      now: currentClock,
      autoProcessQueue: true,
      forceSendNow: true,
      useLlm: false,
    });
    expect(tickD7.materialized[0]!.stepKey).toBe("D7");
    expect(tickD7.materialized[0]!.angle).toBe("sample_case_study");
    const d7Payload = sentPayloads[2]!;
    expect(d7Payload.inReplyTo).toBe(d3Payload.messageId);
    expect(d7Payload.references).toEqual([d0MsgId, d3Payload.messageId]);
    expect(d7Payload.text).toMatch(/Muster|MOQ|50 pcs/);

    // 4) Advance clock +14 days from D0 -> D14 (polite 2-sentence closure) -> sequence completes!
    currentClock = new Date("2027-01-11T09:00:00.000Z");
    const tickD14 = await service.tickDueSequences({
      now: currentClock,
      autoProcessQueue: true,
      forceSendNow: true,
      useLlm: false,
    });
    expect(tickD14.materialized[0]!.stepKey).toBe("D14");
    expect(tickD14.materialized[0]!.angle).toBe("polite_breakup");
    const d14Payload = sentPayloads[3]!;
    expect(d14Payload.references).toEqual([d0MsgId, d3Payload.messageId, d7Payload.messageId]);
    expect(d14Payload.text).toMatch(/Kollege|schließe/);

    const finalSeq = await runtime.db.getSequence("vortex-valves.de");
    expect(finalSeq?.status).toBe("completed");
    expect(finalSeq?.steps.every((s) => s.status === "sent")).toBe(true);
  });

  it("DoD #2 & #4: captures colleague same-domain reply via IMAP cursor polling, atomically circuit-breaks D3/D7/D14 & queued jobs, and pushes signed Feishu Card 2.0", async () => {
    await seedSupplierAndBuyer(runtime, {
      domain: "vortex-valves.de",
      companyName: "Vortex Valves GmbH",
      countryCode: "DE",
      language: "de",
      timezone: "Europe/Berlin",
      primaryContact: {
        id: "dmu_weber",
        fullName: "Klaus Weber",
        title: "Head of Procurement",
        email: "k.weber@vortex-valves.de",
      },
    });

    const feishuPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockImapInbox: ImapFetchedMessage[] = [];
    const publishedEvents: string[] = [];
    runtime.eventBus.subscribe({}, (ev) => publishedEvents.push(ev.type));

    const service = new OutreachService(runtime, {
      nowFn: () => new Date("2026-12-28T09:00:00.000Z"),
      randomFn: () => 0.1,
      transportFactory: () => ({
        async sendMail(p) {
          return { messageId: p.messageId, response: "250 OK" };
        },
      }),
      imapClientFactory: () => ({
        async fetchNewMessages({ lastUid }) {
          const fresh = mockImapInbox.filter((m) => m.uid > lastUid);
          const highestUid = fresh.reduce((m, x) => Math.max(m, x.uid), lastUid);
          return { uidValidity: 10042, highestUid, messages: fresh };
        },
      }),
      replyPushOptions: {
        fetchFn: (async (url: string | URL, init?: RequestInit) => {
          feishuPayloads.push({
            url: String(url),
            body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
          });
          return new Response(JSON.stringify({ code: 0, msg: "ok" }), { status: 200 });
        }) as typeof fetch,
      },
    });

    // Send D0 and pre-enqueue D3 so BOTH seq.json AND outreach-queue.json have active pending work
    const draft = await service.generateDraft({
      rootDomain: "vortex-valves.de",
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    await service.enqueueDrafts({
      items: [{ rootDomain: "vortex-valves.de", draftId: draft.id }],
      sendNow: true,
    });
    await service.tickDueSequences({ forceNextStep: true, autoProcessQueue: false, useLlm: false });
    expect((await service.sendQueue.listJobs({ rootDomain: "vortex-valves.de", status: "queued" })).length).toBe(1);

    // Same-domain colleague (m.hoffmann@vortex-valves.de) starts a NEW thread (no In-Reply-To!) asking for RFQ & samples
    const rawColleagueReply = [
      "From: Marcus Hoffmann <m.hoffmann@vortex-valves.de>",
      "To: alex@ruiflow.com",
      "Subject: Anfrage DN250 PN40 Kugelhahn Angebot & Muster",
      "Message-ID: <reply.colleague.001@vortex-valves.de>",
      "Date: Mon, 28 Dec 2026 09:05:00 +0000",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "Hallo Alex,",
      "mein Kollege Klaus Weber hat mir Ihre Mail weitergeleitet. Bitte senden Sie uns ein Angebot inkl. Preisliste, MOQ und ein Muster für DN250 PN40 316L.",
    ].join("\r\n");

    mockImapInbox.push({ uid: 501, source: Buffer.from(rawColleagueReply, "utf8") });

    // Poll IMAP #1
    const poll1 = await service.pollImap({ useLlm: false });
    expect(poll1.accountsChecked).toBe(1);
    expect(poll1.messagesFetched).toBe(1);
    expect(poll1.outcomes).toHaveLength(1);

    const outcome = poll1.outcomes[0]!;
    expect(outcome.action).toBe("circuit_broken");
    expect(outcome.matchMethod).toBe("company_domain");
    expect(outcome.intent).toBe("positive_rfq");
    expect(outcome.cancelledStepKeys).toEqual(["D3", "D7", "D14"]);
    expect(outcome.cancelledQueueJobIds).toHaveLength(1);
    expect(outcome.feishuPushed).toBe(true);

    // Verify 100% of remaining steps are cancelled_by_reply in seq.json
    const brokenSeq = await runtime.db.getSequence("vortex-valves.de");
    expect(brokenSeq?.status).toBe("replied_circuit_broken");
    expect(brokenSeq?.repliedByEmail).toBe("m.hoffmann@vortex-valves.de");
    expect(brokenSeq?.matchMethod).toBe("company_domain");
    expect(brokenSeq?.steps.filter((s) => s.stepKey !== "D0").every((s) => s.status === "cancelled_by_reply")).toBe(true);

    // Verify queued D3 job was atomically cancelled in outreach-queue.json
    const queuedAfter = await service.sendQueue.listJobs({ rootDomain: "vortex-valves.de", status: "queued" });
    expect(queuedAfter).toHaveLength(0);

    // Verify signed Feishu Interactive Card 2.0 was pushed with AI reply draft
    expect(feishuPayloads).toHaveLength(1);
    expect(feishuPayloads[0]!.body.msg_type).toBe("interactive");
    expect(feishuPayloads[0]!.body.sign).toBeTruthy();
    const cardJson = JSON.stringify(feishuPayloads[0]!.body);
    expect(cardJson).toContain("高意向询盘");
    expect(cardJson).toContain("Vortex Valves GmbH");
    expect(cardJson).toContain("PED 2014/68/EU");
    expect(cardJson).toContain("ISO 9001:2015");

    // Verify SSE event published
    expect(publishedEvents).toContain("outreach.circuit_broken");

    // Poll IMAP #2 (cursor persisted at lastUid=501) -> 0 duplicate fetches or duplicate pushes!
    const poll2 = await service.pollImap({ useLlm: false });
    expect(poll2.messagesFetched).toBe(0);
    expect(feishuPayloads).toHaveLength(1);

    // Verify imap-cursors.json persisted uidValidity & lastUid cleanly
    const cursors = await service.imap.readCursors();
    expect(cursors["mail_primary"]?.uidValidity).toBe(10042);
    expect(cursors["mail_primary"]?.lastUid).toBe(501);
    expect(cursors["mail_primary"]?.totalCircuitBroken).toBe(1);
  });

  it("DoD #2 OOO guard & Free-webmail isolation: postpones next step on Auto-Submitted/OOO without Feishu noise and ignores unrelated Gmail replies", async () => {
    await seedSupplierAndBuyer(runtime, {
      domain: "rhein-hydraulik.de",
      companyName: "Rhein Hydraulik GmbH",
      countryCode: "DE",
      language: "de",
      timezone: "Europe/Berlin",
      primaryContact: {
        id: "dmu_rhein",
        fullName: "Stefan Klein",
        title: "Purchasing Manager",
        email: "s.klein@rhein-hydraulik.de",
      },
    });

    const feishuPushes: unknown[] = [];
    const service = new OutreachService(runtime, {
      nowFn: () => new Date("2026-12-28T09:00:00.000Z"),
      randomFn: () => 0.1,
      transportFactory: () => ({
        async sendMail(p) {
          return { messageId: p.messageId, response: "250 OK" };
        },
      }),
      replyPushOptions: {
        fetchFn: (async () => {
          feishuPushes.push(true);
          return new Response(JSON.stringify({ code: 0 }), { status: 200 });
        }) as typeof fetch,
      },
    });

    const draft = await service.generateDraft({
      rootDomain: "rhein-hydraulik.de",
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    await service.enqueueDrafts({
      items: [{ rootDomain: "rhein-hydraulik.de", draftId: draft.id }],
      sendNow: true,
    });

    // 1) German OOO email with explicit return date 12.01.2027
    const rawOoo = [
      "From: Stefan Klein <s.klein@rhein-hydraulik.de>",
      "To: alex@ruiflow.com",
      "Subject: Automatische Antwort: Abwesenheitsnotiz",
      "Auto-Submitted: auto-replied",
      "Message-ID: <ooo.001@rhein-hydraulik.de>",
      "Date: Mon, 28 Dec 2026 10:00:00 +0000",
      "",
      "Ich bin bis zum 12.01.2027 im Urlaub und habe keinen Zugriff auf meine E-Mails.",
    ].join("\r\n");

    const oooOutcome = await service.ingestInboundMail(rawOoo, { useLlm: false });
    expect(oooOutcome.action).toBe("ooo_postponed");
    expect(oooOutcome.intent).toBe("auto_ooo");
    expect(oooOutcome.feishuPushed).toBe(false);
    expect(oooOutcome.oooPostponedUntil?.startsWith("2027-01-12")).toBe(true);
    expect(feishuPushes).toHaveLength(0);

    // Sequence MUST remain in_progress (NOT circuit broken!) with D3 postponed to 2027-01-12
    const seqAfterOoo = await runtime.db.getSequence("rhein-hydraulik.de");
    expect(seqAfterOoo?.status).toBe("in_progress");
    expect(seqAfterOoo?.steps.find((s) => s.stepKey === "D3")?.status).toBe("pending");
    expect(seqAfterOoo?.steps.find((s) => s.stepKey === "D3")?.scheduledAt?.startsWith("2027-01-12")).toBe(true);

    // 2) Unrelated Gmail sender should NEVER match via domain
    const gmailOutcome = await service.ingestInboundMail(
      {
        fromEmail: "stranger@gmail.com",
        subject: "Random message",
        bodyText: "Hello, wrong recipient",
      },
      { useLlm: false },
    );
    expect(gmailOutcome.action).toBe("ignored_unmatched");
  });

  it("DoD #3: parses DSN 550 hard bounce, red-flags DMU contact, pauses sequence, suggests ranked backup DMU, and swaps cleanly in 1 click", async () => {
    await seedSupplierAndBuyer(runtime, {
      domain: "alpen-valves.at",
      companyName: "Alpen Valves Austria GmbH",
      countryCode: "AT",
      language: "de",
      timezone: "Europe/Vienna",
      primaryContact: {
        id: "dmu_old",
        fullName: "Peter Gruber",
        title: "Head of Procurement",
        email: "p.gruber@alpen-valves.at",
      },
      backupContacts: [
        {
          id: "dmu_backup_1",
          fullName: "Hannah Bauer",
          title: "VP Supply Chain",
          email: "h.bauer@alpen-valves.at",
          dmuScore: 94,
          confidenceScore: 91,
        },
        {
          id: "dmu_backup_2",
          fullName: "Lukas Hofer",
          title: "Category Buyer",
          email: "l.hofer@alpen-valves.at",
          dmuScore: 78,
          confidenceScore: 72,
        },
      ],
    });

    const service = new OutreachService(runtime, {
      nowFn: () => new Date("2026-12-28T09:00:00.000Z"),
      randomFn: () => 0.1,
      transportFactory: () => ({
        async sendMail(p) {
          return { messageId: p.messageId, response: "250 OK" };
        },
      }),
    });

    const draft = await service.generateDraft({
      rootDomain: "alpen-valves.at",
      scenario: "cold_outreach",
      language: "de",
      useLlm: false,
    });
    await service.enqueueDrafts({
      items: [{ rootDomain: "alpen-valves.at", draftId: draft.id }],
      sendNow: true,
    });

    // Simulate multipart/report DSN 550 5.1.1 bounce
    const rawDsn = [
      "From: Mail Delivery Subsystem <MAILER-DAEMON@mx.alpen-valves.at>",
      "To: alex@ruiflow.com",
      "Subject: Delivery Status Notification (Failure)",
      'Content-Type: multipart/report; report-type=delivery-status; boundary="dsn_bound"',
      "Message-ID: <dsn.550.001@mx.alpen-valves.at>",
      "",
      "--dsn_bound",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "Your message to p.gruber@alpen-valves.at could not be delivered.",
      "550 5.1.1 User unknown",
      "--dsn_bound",
      "Content-Type: message/delivery-status",
      "",
      "Final-Recipient: rfc822; p.gruber@alpen-valves.at",
      "Action: failed",
      "Status: 5.1.1",
      "Diagnostic-Code: smtp; 550 5.1.1 <p.gruber@alpen-valves.at>: Recipient address rejected: User unknown",
      "--dsn_bound--",
    ].join("\r\n");

    const parsed = parseRawRfc822Message(rawDsn);
    const bounceCheck = detectHardBounceDsn(parsed, ["alex@ruiflow.com"]);
    expect(bounceCheck.isHardBounce).toBe(true);
    expect(bounceCheck.bouncedEmail).toBe("p.gruber@alpen-valves.at");

    const out = await service.ingestInboundMail(rawDsn, { useLlm: false });
    expect(out.action).toBe("hard_bounce");
    expect(out.bounceAlert?.bouncedEmail).toBe("p.gruber@alpen-valves.at");
    expect(out.bounceAlert?.backupContacts).toHaveLength(2);
    expect(out.bounceAlert?.backupContacts[0]!.contactId).toBe("dmu_backup_1");

    // Verify bounced contact is now RED hard_blocked & suppressed
    const dmuAfter = await runtime.db.getDmuContacts("alpen-valves.at");
    const oldContact = dmuAfter.contacts.find((c) => c.id === "dmu_old");
    expect(oldContact?.verification.gateDecision).toBe("hard_blocked");
    expect(oldContact?.verification.confidenceScore).toBe(0);
    expect((await service.sendQueue.suppression.check("p.gruber@alpen-valves.at")).suppressed).toBe(true);

    // Verify sequence is paused with suggestedBackupContactId
    const pausedSeq = await runtime.db.getSequence("alpen-valves.at");
    expect(pausedSeq?.status).toBe("paused");
    expect(pausedSeq?.suggestedBackupContactId).toBe("dmu_backup_1");

    // 1-click switch to backup contact -> resumes cleanly & resolves alert
    const swapped = await service.switchBouncedContact({ rootDomain: "alpen-valves.at" });
    expect(swapped.switchedTo.contactId).toBe("dmu_backup_1");
    expect(swapped.sequence.contactEmail).toBe("h.bauer@alpen-valves.at");
    expect(swapped.sequence.status).toBe("in_progress");
    expect(await service.listBounceAlerts({ rootDomain: "alpen-valves.at", status: "pending_switch" })).toHaveLength(0);
  });

  it("DoD #4: accurately routes referral (auto-upserts new DMU + Feishu), question, not_now, and unsubscribe (global blacklist + permanent block)", async () => {
    const domains = [
      { d: "ref-buyer.com", name: "Ref Buyer Inc", email: "alice@ref-buyer.com" },
      { d: "q-buyer.com", name: "Tech Question Corp", email: "bob@q-buyer.com" },
      { d: "later-buyer.com", name: "Later Sourcing Ltd", email: "carol@later-buyer.com" },
      { d: "optout-buyer.com", name: "OptOut Valves LLC", email: "dave@optout-buyer.com" },
    ];

    for (const item of domains) {
      await seedSupplierAndBuyer(runtime, {
        domain: item.d,
        companyName: item.name,
        countryCode: "US",
        language: "en",
        timezone: "America/New_York",
        primaryContact: {
          id: `dmu_${item.d}`,
          fullName: item.email.split("@")[0]!,
          title: "Procurement Director",
          email: item.email,
        },
      });
    }

    const pushedCards: Array<Record<string, unknown>> = [];
    const service = new OutreachService(runtime, {
      nowFn: () => new Date("2026-12-28T15:00:00.000Z"),
      randomFn: () => 0.1,
      transportFactory: () => ({
        async sendMail(p) {
          return { messageId: p.messageId, response: "250 OK" };
        },
      }),
      replyPushOptions: {
        fetchFn: (async (_url: string | URL, init?: RequestInit) => {
          pushedCards.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return new Response(JSON.stringify({ code: 0 }), { status: 200 });
        }) as typeof fetch,
      },
    });

    const d0Ids: Record<string, string> = {};
    for (const item of domains) {
      const draft = await service.generateDraft({
        rootDomain: item.d,
        scenario: "cold_outreach",
        language: "en",
        useLlm: false,
      });
      const res = await service.enqueueDrafts({
        items: [{ rootDomain: item.d, draftId: draft.id }],
        sendNow: true,
      });
      d0Ids[item.d] = res.dispatchReport!.results[0]!.rfcMessageId!;
    }

    // 1) Referral reply (via Key 1 RFC In-Reply-To)
    const refOut = await service.ingestInboundMail(
      {
        fromEmail: "alice@ref-buyer.com",
        fromName: "Alice Miller",
        inReplyTo: d0Ids["ref-buyer.com"],
        subject: "Re: Valve inquiry",
        bodyText:
          "Hi Alex, I have forwarded this to my colleague David Parker (d.parker@ref-buyer.com), Head of Purchasing, who handles this category.",
      },
      { useLlm: false },
    );
    expect(refOut.action).toBe("circuit_broken");
    expect(refOut.matchMethod).toBe("rfc_headers");
    expect(refOut.intent).toBe("referral");
    expect(refOut.referredContactUpserted).toBe(true);
    expect(refOut.feishuPushed).toBe(true);
    const refDmu = await runtime.db.getDmuContacts("ref-buyer.com");
    expect(refDmu.contacts.some((c) => c.emailNormalized === "d.parker@ref-buyer.com")).toBe(true);

    // 2) Technical Question -> circuit-broken, pinned in inbox, NOT pushed to Feishu
    const qOut = await service.ingestInboundMail(
      {
        fromEmail: "bob@q-buyer.com",
        subject: "Re: Certification check",
        bodyText: "Do you support API 6D and EN 10204 3.1 certificates, and what are your payment terms?",
      },
      { useLlm: false },
    );
    expect(qOut.intent).toBe("question");
    expect(qOut.feishuPushed).toBe(false);
    expect(qOut.inboxItem?.suggestedReplyDraft).toContain("ISO 9001");

    // 3) Not Now -> paused + cancelled pending steps
    const laterOut = await service.ingestInboundMail(
      {
        fromEmail: "carol@later-buyer.com",
        subject: "Re: Sourcing",
        bodyText: "Thanks, we have no current budget this quarter. Please check back in Q3 2027.",
      },
      { useLlm: false },
    );
    expect(laterOut.intent).toBe("not_now");
    expect((await runtime.db.getSequence("later-buyer.com"))?.status).toBe("paused");

    // 4) Unsubscribe -> unsubscribed + suppression.jsonl + future preflight hard blocked!
    const unsubOut = await service.ingestInboundMail(
      {
        fromEmail: "dave@optout-buyer.com",
        subject: "Re: Stop",
        bodyText: "Please unsubscribe and remove me from your mailing list immediately.",
      },
      { useLlm: false },
    );
    expect(unsubOut.intent).toBe("unsubscribe");
    expect(unsubOut.suppressedEmail).toBe("dave@optout-buyer.com");
    expect((await runtime.db.getSequence("optout-buyer.com"))?.status).toBe("unsubscribed");
    expect((await service.sendQueue.suppression.check("dave@optout-buyer.com")).suppressed).toBe(true);

    const preflightAfterUnsub = await service.sendQueue.runPreflightChecks({
      rootDomain: "optout-buyer.com",
      contactId: "dmu_optout-buyer.com",
      contactEmail: "dave@optout-buyer.com",
      attachmentPaths: [],
    });
    expect(preflightAfterUnsub.passed).toBe(false);
    expect(preflightAfterUnsub.errorCodes).toContain("ERR_SUPPRESSED_RECIPIENT");
    expect(preflightAfterUnsub.errorCodes).toContain("ERR_SEQUENCE_UNSUBSCRIBED");

    // Only referral (1) pushed to Feishu (NOT question, NOT not_now, NOT unsubscribe)
    expect(pushedCards).toHaveLength(1);
    expect(JSON.stringify(pushedCards[0])).toContain("内部转介");
  });

  it("sanity checks OOO parser default +7 days & follow-up linter catches mechanical phrases", () => {
    const oooNoDate = detectAutoOoo(
      parseRawRfc822Message(
        "From: j@corp.com\r\nSubject: Automatic reply: Out of Office\r\nDate: Mon, 28 Dec 2026 08:00:00 +0000\r\n\r\nI am currently out of the office on annual leave.",
      ),
    );
    expect(oooNoDate.isAutoOoo).toBe(true);
    expect(oooNoDate.usedDefaultOffset).toBe(true);
    expect(oooNoDate.returnDateIso?.startsWith("2027-01-04")).toBe(true);

    const badAudit = auditFollowUpStep({
      stepKey: "D3",
      language: "en",
      subject: "Re: Hello",
      bodyText: "Hi John, just following up on my last email to see if you saw it.",
      priorBodies: [],
      ctx: {
        supplier: {
          certifications: ["CE", "PED"],
          materialsAndSpecs: ["316L"],
          bulkLeadTimeDays: 24,
          keyClientCases: [],
          moq: "50 pcs",
        },
      } as Parameters<typeof auditFollowUpStep>[0]["ctx"],
    });
    expect(badAudit.passed).toBe(false);
    expect(badAudit.violations.some((v) => v.includes("just following up"))).toBe(true);
  });
});
