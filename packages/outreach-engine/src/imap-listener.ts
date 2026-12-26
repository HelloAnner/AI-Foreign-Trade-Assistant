import crypto from "node:crypto";
import path from "node:path";
import { ImapFlow } from "imapflow";
import {
  normalizeRootDomain,
  type DmuContact,
  type MailAccountConfig,
  type OutreachSequence,
  type SequenceMatchMethod,
} from "@fta/shared";
import {
  AsyncKeyLock,
  atomicWriteJson,
  readJsonFile,
  type FtaRuntime,
} from "@fta/core";
import {
  BackupContactSuggestionSchema,
  BounceAlertRecordSchema,
  BounceAlertsFileSchema,
  ImapCursorRecordSchema,
  ImapCursorsFileSchema,
  UnifiedReplyInboxFileSchema,
  UnifiedReplyInboxItemSchema,
  type BackupContactSuggestion,
  type BounceAlertRecord,
  type ImapCursorRecord,
  type OutreachLanguage,
  type UnifiedReplyInboxItem,
} from "./schemas.js";
import {
  detectAutoOoo,
  detectHardBounceDsn,
  normalizeStructuredInboundMail,
  parseRawRfc822Message,
  type ParsedInboundMail,
} from "./imap-parser.js";
import { classifyReplyIntent } from "./reply-intent-classifier.js";
import {
  pushHotReplyCards,
  type ReplyPushOptions,
} from "./reply-notifier.js";
import { computeNextSendWindow } from "./timezone-scheduler.js";
import { redactSensitiveText } from "./secret-redactor.js";
import type { OutreachLlmCaller } from "./copy-engine.js";
import type { OutreachSendQueue } from "./send-queue.js";

/**
 * Public / free webmail domains EXCLUDED from Key-3 (same-domain colleague) matching
 * so a Gmail/Outlook/QQ reply never cross-matches a different buyer's sequence.
 */
export const FREE_WEBMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.jp",
  "yahoo.de",
  "yahoo.fr",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "sina.com",
  "sohu.com",
  "aliyun.com",
  "gmx.de",
  "gmx.net",
  "gmx.com",
  "web.de",
  "t-online.de",
  "freenet.de",
  "orange.fr",
  "wanadoo.fr",
  "free.fr",
  "sfr.fr",
  "libero.it",
  "naver.com",
  "daum.net",
  "hanmail.net",
]);

export interface ImapFetchedMessage {
  uid: number;
  source: Buffer | string;
}

export interface ImapFetchResult {
  uidValidity: number;
  highestUid: number;
  messages: ImapFetchedMessage[];
}

export interface ImapMailboxAdapter {
  fetchNewMessages(params: {
    mailbox: string;
    lastUid: number;
    previousUidValidity: number;
    maxMessages: number;
  }): Promise<ImapFetchResult>;
  close?(): Promise<void>;
}

export type ImapClientFactory = (account: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}) => ImapMailboxAdapter;

export interface ImapListenerOptions {
  imapClientFactory?: ImapClientFactory;
  llmCaller?: OutreachLlmCaller;
  replyPushOptions?: ReplyPushOptions;
  nowFn?: () => Date;
  defaultPollIntervalMs?: number;
}

export interface InboundProcessOutcome {
  action:
    | "ignored_self"
    | "ignored_duplicate"
    | "ignored_unmatched"
    | "hard_bounce"
    | "ooo_postponed"
    | "circuit_broken";
  rfcMessageId: string;
  fromEmail: string;
  rootDomain?: string;
  sequenceId?: string;
  matchMethod?: SequenceMatchMethod;
  intent?: UnifiedReplyInboxItem["intent"];
  cancelledStepKeys?: string[];
  cancelledQueueJobIds?: string[];
  oooPostponedUntil?: string;
  bounceAlert?: BounceAlertRecord;
  inboxItem?: UnifiedReplyInboxItem;
  feishuPushed?: boolean;
  referredContactUpserted?: boolean;
  suppressedEmail?: string;
}

export interface ImapPollReport {
  polledAt: string;
  accountsChecked: number;
  messagesFetched: number;
  outcomes: InboundProcessOutcome[];
  accountResults: Array<{
    accountId: string;
    fromEmail: string;
    ok: boolean;
    fetched: number;
    lastUid: number;
    uidValidity: number;
    error?: string;
  }>;
}

function defaultImapClientFactory(account: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): ImapMailboxAdapter {
  const client = new ImapFlow({
    host: account.host,
    port: account.port,
    secure: account.secure,
    auth: { user: account.user, pass: account.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });

  return {
    async fetchNewMessages({ mailbox, lastUid, previousUidValidity, maxMessages }) {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox);
      try {
        const mb = client.mailbox;
        const uidValidity = Number((mb && typeof mb === "object" && "uidValidity" in mb ? mb.uidValidity : 0) ?? 0);
        const uidNext = Number((mb && typeof mb === "object" && "uidNext" in mb ? mb.uidNext : 1) ?? 1);
        const exists = Number((mb && typeof mb === "object" && "exists" in mb ? mb.exists : 0) ?? 0);

        const effectiveLastUid =
          previousUidValidity > 0 && uidValidity > 0 && previousUidValidity !== uidValidity
            ? 0
            : lastUid;

        const messages: ImapFetchedMessage[] = [];
        let highestUid = effectiveLastUid;

        if (exists > 0) {
          let range: string | null = null;
          if (effectiveLastUid > 0) {
            if (uidNext > effectiveLastUid + 1) {
              range = `${effectiveLastUid + 1}:*`;
            }
          } else {
            // Initial bootstrap: scan at most the latest `maxMessages` UIDs
            const startUid = Math.max(1, uidNext - maxMessages);
            range = `${startUid}:*`;
          }

          if (range) {
            for await (const msg of client.fetch(range, { uid: true, source: true }, { uid: true })) {
              if (msg.uid <= effectiveLastUid) continue;
              if (msg.uid > highestUid) highestUid = msg.uid;
              if (msg.source) {
                messages.push({ uid: msg.uid, source: msg.source });
              }
              if (messages.length >= maxMessages) break;
            }
          }
        }

        if (highestUid === 0 && uidNext > 1) {
          highestUid = uidNext - 1;
        }

        return { uidValidity, highestUid, messages };
      } finally {
        lock.release();
      }
    },
    async close() {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    },
  };
}

function rankBackupContacts(contacts: DmuContact[], excludeEmail: string): BackupContactSuggestion[] {
  const excluded = excludeEmail.trim().toLowerCase();
  const gateRank = (g: DmuContact["verification"]["gateDecision"]) =>
    g === "auto_send" ? 3 : g === "manual_review" ? 2 : 0;

  return contacts
    .filter((c) => {
      const email = c.email?.trim().toLowerCase();
      if (!email || email === excluded) return false;
      if (c.verification.gateDecision === "hard_blocked" || c.verification.confidenceScore < 55) {
        return false;
      }
      return true;
    })
    .sort(
      (a, b) =>
        gateRank(b.verification.gateDecision) - gateRank(a.verification.gateDecision) ||
        b.dmuScore - a.dmuScore ||
        b.verification.confidenceScore - a.verification.confidenceScore,
    )
    .map((c) =>
      BackupContactSuggestionSchema.parse({
        contactId: c.id,
        fullName: c.fullName,
        title: c.title,
        email: c.email!,
        dmuScore: c.dmuScore,
        confidenceScore: c.verification.confidenceScore,
        gateDecision: c.verification.gateDecision,
      }),
    );
}

/**
 * S5 IMAP Periodic Listener, Three-Key Cascade Matcher, Hard-Bounce Handler,
 * OOO Postponer & Atomic Circuit-Breaker Engine (VDGS9D6Q §5.1–§5.2 & D5.1 DoD #2/#3/#4).
 */
export class ImapCircuitBreakerListener {
  private readonly cursorsPath: string;
  private readonly bouncesPath: string;
  private readonly inboxPath: string;
  private readonly lock = new AsyncKeyLock();
  private readonly imapClientFactory: ImapClientFactory;
  private readonly llmCaller?: OutreachLlmCaller;
  private readonly replyPushOptions?: ReplyPushOptions;
  private readonly nowFn: () => Date;

  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private pollIntervalMs: number;
  private lastPollAt: string | null = null;
  private lastPollReport: ImapPollReport | null = null;

  constructor(
    private readonly runtime: FtaRuntime,
    private readonly sendQueue: OutreachSendQueue,
    options: ImapListenerOptions = {},
  ) {
    this.cursorsPath = path.join(runtime.dataDir, "config", "imap-cursors.json");
    this.bouncesPath = path.join(runtime.dataDir, "config", "outreach-bounces.json");
    this.inboxPath = path.join(runtime.dataDir, "config", "outreach-inbox.json");
    this.imapClientFactory = options.imapClientFactory ?? defaultImapClientFactory;
    this.llmCaller = options.llmCaller;
    this.replyPushOptions = options.replyPushOptions;
    this.nowFn = options.nowFn ?? (() => new Date());
    this.pollIntervalMs = options.defaultPollIntervalMs ?? 60_000;
  }

  // ==================== Cursor, Bounce & Inbox Persistence ====================

  async readCursors(): Promise<Record<string, ImapCursorRecord>> {
    const file = await readJsonFile(this.cursorsPath, ImapCursorsFileSchema);
    return file?.accounts ?? {};
  }

  private async writeCursors(accounts: Record<string, ImapCursorRecord>): Promise<void> {
    await atomicWriteJson(this.cursorsPath, {
      schemaVersion: 1,
      accounts,
      updatedAt: this.nowFn().toISOString(),
    });
  }

  async listBounceAlerts(filter?: {
    rootDomain?: string;
    status?: BounceAlertRecord["status"];
  }): Promise<BounceAlertRecord[]> {
    const file = await readJsonFile(this.bouncesPath, BounceAlertsFileSchema);
    let alerts = file?.alerts ?? [];
    if (filter?.rootDomain) {
      const dom = normalizeRootDomain(filter.rootDomain);
      alerts = alerts.filter((a) => a.rootDomain === dom);
    }
    if (filter?.status) {
      alerts = alerts.filter((a) => a.status === filter.status);
    }
    return alerts.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  }

  private async upsertBounceAlert(alert: BounceAlertRecord): Promise<BounceAlertRecord> {
    return this.lock.run("global:outreach-bounces", async () => {
      const file = await readJsonFile(this.bouncesPath, BounceAlertsFileSchema);
      const alerts = file?.alerts ?? [];
      const idx = alerts.findIndex(
        (a) => a.id === alert.id || (a.rootDomain === alert.rootDomain && a.bouncedEmail === alert.bouncedEmail && a.status === "pending_switch"),
      );
      if (idx >= 0) alerts[idx] = alert;
      else alerts.push(alert);
      await atomicWriteJson(this.bouncesPath, {
        schemaVersion: 1,
        alerts,
        updatedAt: this.nowFn().toISOString(),
      });
      return alert;
    });
  }

  async listInboxItems(filter?: {
    intent?: UnifiedReplyInboxItem["intent"];
    status?: UnifiedReplyInboxItem["status"];
    rootDomain?: string;
  }): Promise<UnifiedReplyInboxItem[]> {
    const file = await readJsonFile(this.inboxPath, UnifiedReplyInboxFileSchema);
    let items = file?.items ?? [];
    if (filter?.intent) {
      items = items.filter((i) => i.intent === filter.intent);
    }
    if (filter?.status) {
      items = items.filter((i) => i.status === filter.status);
    }
    if (filter?.rootDomain) {
      const dom = normalizeRootDomain(filter.rootDomain);
      items = items.filter((i) => i.rootDomain === dom);
    }
    // Priority ordering: unread positive_rfq / referral / question first, then recency
    const priorityRank = (item: UnifiedReplyInboxItem) => {
      if (item.status === "archived") return 0;
      if (item.intent === "positive_rfq") return 5;
      if (item.intent === "referral") return 4;
      if (item.intent === "question") return 3;
      if (item.intent === "not_now") return 2;
      return 1;
    };
    return items.sort(
      (a, b) =>
        priorityRank(b) - priorityRank(a) || b.receivedAt.localeCompare(a.receivedAt),
    );
  }

  async getInboxItem(replyId: string): Promise<UnifiedReplyInboxItem | null> {
    const items = await this.listInboxItems();
    return items.find((i) => i.id === replyId) ?? null;
  }

  async updateInboxItem(
    replyId: string,
    patch: {
      status?: UnifiedReplyInboxItem["status"];
      suggestedReplySubject?: string;
      suggestedReplyDraft?: string;
    },
  ): Promise<UnifiedReplyInboxItem | null> {
    return this.lock.run("global:outreach-inbox", async () => {
      const file = await readJsonFile(this.inboxPath, UnifiedReplyInboxFileSchema);
      const items = file?.items ?? [];
      const idx = items.findIndex((i) => i.id === replyId);
      if (idx === -1) return null;
      const nowIso = this.nowFn().toISOString();
      const updated = UnifiedReplyInboxItemSchema.parse({
        ...items[idx]!,
        ...patch,
        updatedAt: nowIso,
      });
      items[idx] = updated;
      await atomicWriteJson(this.inboxPath, {
        schemaVersion: 1,
        items,
        updatedAt: nowIso,
      });
      return updated;
    });
  }

  private async upsertInboxItem(item: UnifiedReplyInboxItem): Promise<UnifiedReplyInboxItem> {
    return this.lock.run("global:outreach-inbox", async () => {
      const file = await readJsonFile(this.inboxPath, UnifiedReplyInboxFileSchema);
      const items = file?.items ?? [];
      const idx = items.findIndex(
        (i) => i.id === item.id || (item.rfcMessageId && i.rfcMessageId === item.rfcMessageId && i.rootDomain === item.rootDomain),
      );
      if (idx >= 0) items[idx] = item;
      else items.push(item);
      await atomicWriteJson(this.inboxPath, {
        schemaVersion: 1,
        items,
        updatedAt: this.nowFn().toISOString(),
      });
      return item;
    });
  }

  // ==================== Three-Key Cascade Sequence Matcher ====================

  private async matchActiveSequence(msg: ParsedInboundMail): Promise<{
    sequence: OutreachSequence;
    matchMethod: SequenceMatchMethod;
  } | null> {
    const accounts = await this.runtime.db.listAccounts();
    const sequences: OutreachSequence[] = [];
    for (const acct of accounts) {
      const seq = await this.runtime.db.getSequence(acct.rootDomain);
      if (!seq) continue;
      // Only match sequences that have been enqueued/sent/paused/completed (skip draft_review)
      if (seq.status === "draft_review") continue;
      sequences.push(seq);
    }

    if (sequences.length === 0) return null;

    // Key 1: RFC In-Reply-To / References exact Message-ID match (highest precision)
    const inboundRefs = new Set(
      [...(msg.inReplyTo ? [msg.inReplyTo] : []), ...msg.references]
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    );
    if (inboundRefs.size > 0) {
      for (const seq of sequences) {
        // Fast check on seq.steps[].messageId
        const stepHit = seq.steps.some(
          (s) => s.messageId && inboundRefs.has(s.messageId.trim().toLowerCase()),
        );
        if (stepHit) {
          return { sequence: seq, matchMethod: "rfc_headers" };
        }
        // Deep check on company outreach/messages.jsonl
        const messages = await this.runtime.db.listMessages(seq.rootDomain);
        const msgHit = messages.some(
          (m) =>
            m.direction === "outbound" &&
            m.rfcMessageId &&
            inboundRefs.has(m.rfcMessageId.trim().toLowerCase()),
        );
        if (msgHit) {
          return { sequence: seq, matchMethod: "rfc_headers" };
        }
      }
    }

    // Key 2: Original contact email exact match
    const senderLower = msg.fromEmail.trim().toLowerCase();
    if (senderLower) {
      const exactMatch = sequences.find(
        (seq) => seq.contactEmail.trim().toLowerCase() === senderLower,
      );
      if (exactMatch) {
        return { sequence: exactMatch, matchMethod: "contact_email" };
      }
    }

    // Key 3: Same-domain colleague match (excludes free/public webmail domains!)
    const emailDomain = senderLower.includes("@") ? senderLower.split("@")[1] ?? "" : "";
    const normalizedSenderDomain = emailDomain ? normalizeRootDomain(emailDomain) : "";
    if (
      normalizedSenderDomain &&
      !FREE_WEBMAIL_DOMAINS.has(emailDomain) &&
      !FREE_WEBMAIL_DOMAINS.has(normalizedSenderDomain)
    ) {
      const domainMatch = sequences.find(
        (seq) =>
          seq.rootDomain === normalizedSenderDomain &&
          (seq.status === "in_progress" ||
            seq.status === "queued_throttled" ||
            seq.status === "paused" ||
            seq.status === "completed"),
      );
      if (domainMatch) {
        return { sequence: domainMatch, matchMethod: "company_domain" };
      }
    }

    return null;
  }

  // ==================== Hard Bounce (DSN / 550) Branch ====================

  private async handleHardBounce(
    msg: ParsedInboundMail,
    bounce: {
      bouncedEmail?: string;
      bounceCode?: string;
      diagnostic?: string;
      originalMessageId?: string;
    },
  ): Promise<InboundProcessOutcome> {
    const bouncedEmail = bounce.bouncedEmail?.trim().toLowerCase();
    let rootDomain = "";
    let sequence: OutreachSequence | null = null;
    let bouncedContact: DmuContact | undefined;

    const accounts = await this.runtime.db.listAccounts();

    // Locate company & contact via bouncedEmail OR originalMessageId
    for (const acct of accounts) {
      const [seq, dmuFile] = await Promise.all([
        this.runtime.db.getSequence(acct.rootDomain),
        this.runtime.db.getDmuContacts(acct.rootDomain),
      ]);

      const hitByEmail =
        bouncedEmail &&
        (seq?.contactEmail.toLowerCase() === bouncedEmail ||
          dmuFile.contacts.some((c) => c.emailNormalized === bouncedEmail));

      const hitByOrigMsg =
        !hitByEmail &&
        bounce.originalMessageId &&
        seq?.steps.some(
          (s) => s.messageId?.toLowerCase() === bounce.originalMessageId!.toLowerCase(),
        );

      if (hitByEmail || hitByOrigMsg) {
        rootDomain = acct.rootDomain;
        sequence = seq;
        bouncedContact =
          dmuFile.contacts.find(
            (c) =>
              (bouncedEmail && c.emailNormalized === bouncedEmail) ||
              (seq && c.id === seq.contactId),
          ) ?? undefined;
        break;
      }
    }

    if (!rootDomain && bouncedEmail) {
      const dom = normalizeRootDomain(bouncedEmail.split("@")[1] ?? "");
      if (dom && (await this.runtime.db.getAccount(dom))) {
        rootDomain = dom;
        sequence = await this.runtime.db.getSequence(dom);
      }
    }

    const finalBouncedEmail = bouncedEmail ?? sequence?.contactEmail;
    if (!rootDomain || !finalBouncedEmail) {
      return {
        action: "ignored_unmatched",
        rfcMessageId: msg.rfcMessageId,
        fromEmail: msg.fromEmail,
      };
    }

    const nowIso = this.nowFn().toISOString();
    const profile = await this.runtime.db.getAccount(rootDomain);
    const companyName = profile?.companyName ?? rootDomain;

    // 1) Mark bounced DMU contact RED hard_blocked (confidence=0, smtpDeliverable=invalid)
    if (bouncedContact) {
      await this.runtime.db.upsertDmuContact(rootDomain, {
        ...bouncedContact,
        verification: {
          ...bouncedContact.verification,
          g3SmtpChecked: true,
          smtpDeliverable: "invalid",
          confidenceScore: 0,
          gateDecision: "hard_blocked",
          verifiedAt: nowIso,
        },
        notes: [bouncedContact.notes, `[${nowIso.slice(0, 10)}] Hard bounced (${bounce.bounceCode ?? "550"})`]
          .filter(Boolean)
          .join(" | "),
      });
    }

    // 2) Add bounced email to global suppression.jsonl
    await this.sendQueue.suppression.add({
      email: finalBouncedEmail,
      rootDomain,
      reason: "hard_bounce",
      note: `${bounce.bounceCode ?? "550 5.1.1"}: ${bounce.diagnostic ?? "Permanent hard bounce"}`.slice(0, 180),
    });

    // 3) Re-read dmu-contacts.json to rank backup green/yellow DMU contacts
    const updatedDmu = await this.runtime.db.getDmuContacts(rootDomain);
    const backupContacts = rankBackupContacts(updatedDmu.contacts, finalBouncedEmail);
    const topBackup = backupContacts[0];

    // 4) Pause sequence & cancel any pending queued jobs for this domain
    await this.runtime.db.pauseSequenceForHardBounce(
      rootDomain,
      finalBouncedEmail,
      topBackup?.contactId,
      `hard_bounce:${bounce.bounceCode ?? "550"}`,
    );
    const cancelledJobs = await this.sendQueue.cancelPendingJobsForDomain(
      rootDomain,
      `Hard bounce (${bounce.bounceCode ?? "550"}) on ${finalBouncedEmail}`,
    );

    // 5) Archive DSN inbound message in messages.jsonl
    const savedMsg = await this.runtime.db.appendMessage({
      id: `msg_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain,
      sequenceId: sequence?.id,
      contactId: bouncedContact?.id ?? sequence?.contactId,
      direction: "inbound",
      channel: "email",
      from: msg.fromEmail || "mailer-daemon@unknown",
      to: msg.toEmail || "unknown",
      subject: msg.subject || "Delivery Status Notification (Hard Bounce)",
      bodyText: msg.bodyText,
      rfcMessageId: msg.rfcMessageId,
      inReplyTo: msg.inReplyTo,
      references: msg.references,
      attachments: [],
      deliveryStatus: "bounced",
      isHardBounce: true,
      bounceCode: bounce.bounceCode ?? "550 5.1.1",
      imapUid: msg.uid,
      imapAccountId: msg.accountId,
      sentOrReceivedAt: msg.receivedAt,
    });

    // 6) Persist BounceAlertRecord for Page 08 "一键切换备选采购负责人" prompt
    const bounceAlert = BounceAlertRecordSchema.parse({
      id: `bnc_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain,
      companyName,
      sequenceId: sequence?.id,
      bouncedContactId: bouncedContact?.id ?? sequence?.contactId,
      bouncedContactName: bouncedContact?.fullName ?? finalBouncedEmail,
      bouncedEmail: finalBouncedEmail,
      bounceCode: bounce.bounceCode ?? "550 5.1.1",
      diagnostic: bounce.diagnostic ?? "550 5.1.1 User unknown",
      inboundMessageId: savedMsg.id,
      backupContacts,
      status: "pending_switch",
      detectedAt: nowIso,
    });
    await this.upsertBounceAlert(bounceAlert);

    this.runtime.eventBus.publish({
      type: "outreach.circuit_broken",
      topic: "outreach",
      rootDomain,
      agentId: "A6",
      data: {
        kind: "hard_bounce",
        sequenceId: sequence?.id,
        bouncedEmail: finalBouncedEmail,
        bounceCode: bounceAlert.bounceCode,
        backupContactsCount: backupContacts.length,
        suggestedBackupEmail: topBackup?.email,
        suggestedBackupName: topBackup?.fullName,
        bounceAlertId: bounceAlert.id,
      },
    });

    return {
      action: "hard_bounce",
      rfcMessageId: msg.rfcMessageId,
      fromEmail: msg.fromEmail,
      rootDomain,
      sequenceId: sequence?.id,
      cancelledQueueJobIds: cancelledJobs.map((j) => j.id),
      bounceAlert,
      suppressedEmail: finalBouncedEmail,
    };
  }

  /**
   * One-click swap from a hard-bounced contact to a ranked backup DMU contact on Page 08.
   */
  async switchBouncedContact(params: {
    rootDomain: string;
    newContactId?: string;
    resume?: boolean;
  }): Promise<{
    sequence: OutreachSequence;
    switchedTo: BackupContactSuggestion;
    resolvedAlertIds: string[];
  }> {
    const rootDomain = normalizeRootDomain(params.rootDomain);
    if (!rootDomain) throw new Error(`Invalid rootDomain: ${params.rootDomain}`);

    const [seq, dmuFile] = await Promise.all([
      this.runtime.db.getSequence(rootDomain),
      this.runtime.db.getDmuContacts(rootDomain),
    ]);
    if (!seq) throw new Error(`Sequence not found for ${rootDomain}.`);

    const ranked = rankBackupContacts(dmuFile.contacts, seq.bouncedEmail ?? seq.contactEmail);
    const chosen = params.newContactId
      ? ranked.find((c) => c.contactId === params.newContactId)
      : ranked[0];

    if (!chosen) {
      throw new Error(
        `No eligible green/yellow backup DMU contact available for ${rootDomain}.`,
      );
    }

    const profile = await this.runtime.db.getAccount(rootDomain);
    const nextWin = computeNextSendWindow({
      timezone: seq.timezone,
      countryCode: profile?.countryCode ?? "UN",
      referenceTime: this.nowFn(),
    });

    const updatedSeq = await this.runtime.db.switchSequenceContact(
      rootDomain,
      chosen.contactId,
      chosen.email,
      { resume: params.resume ?? true, nextScheduledAt: nextWin.scheduledAt },
    );
    if (!updatedSeq) throw new Error(`Failed to update sequence for ${rootDomain}.`);

    // Resolve open bounce alerts for this domain
    const resolvedAlertIds: string[] = [];
    const alerts = await this.listBounceAlerts({ rootDomain, status: "pending_switch" });
    const nowIso = this.nowFn().toISOString();
    for (const alert of alerts) {
      await this.upsertBounceAlert({
        ...alert,
        status: "switched",
        switchedToContactId: chosen.contactId,
        switchedToEmail: chosen.email,
        resolvedAt: nowIso,
      });
      resolvedAlertIds.push(alert.id);
    }

    return { sequence: updatedSeq, switchedTo: chosen, resolvedAlertIds };
  }

  // ==================== Core Inbound Processing Pipeline ====================

  /**
   * Processes a single inbound email (raw RFC-5322 string/Buffer OR structured object):
   *  1. Exclude own sender emails (unless DSN bounce)
   *  2. Deduplicate by rfcMessageId
   *  3. Hard Bounce (DSN / 550) branch -> red-flag DMU + pause + backup DMU suggestion
   *  4. Three-Key Cascade Match (RFC headers -> original contact email -> same-domain colleague)
   *  5. Auto-Submitted / OOO check BEFORE AI intent -> postpone next step (+7d or parsed date), zero Feishu noise
   *  6. Real Human Reply -> AI Intent Classification + DomainMutex Atomic Circuit Break + Action Routing
   */
  async processInboundMessage(
    rawOrStructured:
      | Buffer
      | string
      | Parameters<typeof normalizeStructuredInboundMail>[0],
    options?: {
      useLlm?: boolean;
      dryRunWebhook?: boolean;
      appBaseUrl?: string;
      skipDedup?: boolean;
    },
  ): Promise<InboundProcessOutcome> {
    const msg: ParsedInboundMail =
      typeof rawOrStructured === "string" || Buffer.isBuffer(rawOrStructured)
        ? parseRawRfc822Message(rawOrStructured)
        : normalizeStructuredInboundMail(rawOrStructured);

    const config = await this.runtime.providers.getRawConfig();
    const ownSenderEmails = config.mailAccounts.map((a) => a.fromEmail.trim().toLowerCase());
    const ownEmailSet = new Set(ownSenderEmails);

    // 1) Check Hard Bounce DSN FIRST (bounces can come from MAILER-DAEMON or postmaster)
    const bounce = detectHardBounceDsn(msg, ownSenderEmails);
    if (bounce.isHardBounce) {
      return this.handleHardBounce(msg, bounce);
    }

    // 2) Exclude messages sent by our own sender accounts
    if (msg.fromEmail && ownEmailSet.has(msg.fromEmail.toLowerCase())) {
      return {
        action: "ignored_self",
        rfcMessageId: msg.rfcMessageId,
        fromEmail: msg.fromEmail,
      };
    }

    // 3) Three-key cascade match against active sequences
    const matched = await this.matchActiveSequence(msg);
    if (!matched) {
      return {
        action: "ignored_unmatched",
        rfcMessageId: msg.rfcMessageId,
        fromEmail: msg.fromEmail,
      };
    }

    const { sequence, matchMethod } = matched;
    const rootDomain = sequence.rootDomain;

    // 4) Idempotency / duplicate check against already archived inbound messages
    if (!options?.skipDedup) {
      const existingMessages = await this.runtime.db.listMessages(rootDomain);
      const alreadySeen = existingMessages.some(
        (m) =>
          m.direction === "inbound" &&
          m.rfcMessageId &&
          m.rfcMessageId.trim().toLowerCase() === msg.rfcMessageId.trim().toLowerCase(),
      );
      if (alreadySeen) {
        return {
          action: "ignored_duplicate",
          rfcMessageId: msg.rfcMessageId,
          fromEmail: msg.fromEmail,
          rootDomain,
          sequenceId: sequence.id,
        };
      }
    }

    const profile = await this.runtime.db.getAccount(rootDomain);
    const companyName = profile?.companyName ?? rootDomain;
    const countryCode = profile?.countryCode ?? "UN";
    const accountGrade = profile?.grade ?? "C";
    const nowIso = this.nowFn().toISOString();

    // 5) Step 1 after match: Detect RFC Auto-Submitted / OOO BEFORE AI classification & circuit break!
    const ooo = detectAutoOoo(msg, new Date(msg.receivedAt));
    if (ooo.isAutoOoo && ooo.returnDateIso) {
      const aligned = computeNextSendWindow({
        timezone: sequence.timezone,
        countryCode,
        referenceTime: new Date(ooo.returnDateIso),
      });

      const savedMsg = await this.runtime.db.appendMessage({
        id: `msg_${crypto.randomBytes(6).toString("hex")}`,
        rootDomain,
        sequenceId: sequence.id,
        contactId: sequence.contactId,
        direction: "inbound",
        channel: "email",
        from: msg.fromEmail,
        to: msg.toEmail || "inbox",
        subject: msg.subject,
        bodyText: msg.bodyText,
        rfcMessageId: msg.rfcMessageId,
        inReplyTo: msg.inReplyTo,
        references: msg.references,
        autoSubmitted: msg.autoSubmitted,
        attachments: [],
        deliveryStatus: "received",
        replyIntent: "auto_ooo",
        intentConfidence: 0.99,
        intentSummary: `自动休假回复 (${ooo.reason})，已自动将下一步发送顺延至 ${aligned.scheduledAt}，不触发高意向告警。`,
        imapUid: msg.uid,
        imapAccountId: msg.accountId,
        sentOrReceivedAt: msg.receivedAt,
      });

      await this.runtime.db.postponeNextSequenceStep(rootDomain, aligned.scheduledAt);
      await this.sendQueue.reschedulePendingJobsForDomain(
        rootDomain,
        aligned.scheduledAt,
        `Auto-OOO reply detected (${ooo.reason})`,
      );

      const inboxItem = UnifiedReplyInboxItemSchema.parse({
        id: `rep_${crypto.randomBytes(6).toString("hex")}`,
        messageId: savedMsg.id,
        rootDomain,
        companyName,
        countryCode,
        accountGrade,
        sequenceId: sequence.id,
        fromEmail: msg.fromEmail,
        fromName: msg.fromName,
        toEmail: msg.toEmail,
        subject: msg.subject,
        bodyText: msg.bodyText,
        cleanReplyText: msg.cleanReplyText,
        rfcMessageId: msg.rfcMessageId,
        inReplyTo: msg.inReplyTo,
        matchMethod,
        intent: "auto_ooo",
        intentConfidence: 0.99,
        intentSummaryZh: `自动休假回复（${ooo.usedDefaultOffset ? "未注明归期，默认顺延 +7 天" : "已解析归期"}），原序列未熔断，自动顺延至 ${aligned.scheduledAt.slice(0, 10)}。`,
        suggestedAction: "无需人工介入，系统将在对方复工后按目标时区自动发送下一轮。",
        suggestedReplySubject: "",
        suggestedReplyDraft: "",
        oooReturnDate: aligned.scheduledAt,
        cancelledStepKeys: [],
        feishuPushed: false,
        notificationDeliveries: [],
        status: "reviewed",
        receivedAt: msg.receivedAt,
        processedAt: nowIso,
        updatedAt: nowIso,
      });
      await this.upsertInboxItem(inboxItem);

      return {
        action: "ooo_postponed",
        rfcMessageId: msg.rfcMessageId,
        fromEmail: msg.fromEmail,
        rootDomain,
        sequenceId: sequence.id,
        matchMethod,
        intent: "auto_ooo",
        oooPostponedUntil: aligned.scheduledAt,
        inboxItem,
        feishuPushed: false,
      };
    }

    // 6) Step 2: Real Human Reply -> AI Intent Classification + DomainMutex Atomic Circuit Break!
    const fallbackLanguage = (
      ["en", "de", "fr", "es", "ar", "ja"].includes(sequence.language ?? "")
        ? sequence.language
        : "en"
    ) as OutreachLanguage;

    const classification = await classifyReplyIntent({
      runtime: this.runtime,
      msg,
      rootDomain,
      companyName,
      fallbackLanguage,
      ownSenderEmails,
      useLlm: options?.useLlm,
      llmCaller: this.llmCaller,
    });

    // Determine which steps are about to be cancelled before circuit breaking
    const pendingStepKeys = sequence.steps
      .filter((s) => s.status === "pending" || s.status === "scheduled")
      .map((s) => s.stepKey);

    // Archive inbound message with full intent metadata
    const savedMsg = await this.runtime.db.appendMessage({
      id: `msg_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain,
      sequenceId: sequence.id,
      contactId: sequence.contactId,
      direction: "inbound",
      channel: "email",
      from: msg.fromEmail,
      to: msg.toEmail || "inbox",
      subject: msg.subject,
      bodyText: msg.bodyText,
      rfcMessageId: msg.rfcMessageId,
      inReplyTo: msg.inReplyTo,
      references: msg.references,
      autoSubmitted: msg.autoSubmitted,
      attachments: [],
      deliveryStatus: "received",
      replyIntent: classification.label,
      intentConfidence: classification.confidence,
      intentSummary: classification.summaryZh,
      suggestedReplySubject: classification.suggestedReplySubject,
      suggestedReplyDraft: classification.suggestedReplyDraft,
      referredContact: classification.referredContact,
      imapUid: msg.uid,
      imapAccountId: msg.accountId,
      sentOrReceivedAt: msg.receivedAt,
    });

    // Atomically circuit-break seq.json under per-domain DomainMutex
    const targetSeqStatus =
      classification.label === "unsubscribe"
        ? "unsubscribed"
        : classification.label === "not_now"
          ? "paused"
          : "replied_circuit_broken";

    const broken = await this.runtime.db.circuitBreakSequenceByReply(
      rootDomain,
      msg.rfcMessageId,
      classification.label,
      {
        targetStatus: targetSeqStatus,
        repliedByEmail: msg.fromEmail,
        matchMethod,
        pausedReason:
          classification.label === "not_now" ? "not_now_90d_reminder" : undefined,
      },
    );

    // Immediately cancel ALL queued follow-up jobs for this company in outreach-queue.json
    const cancelledJobs = await this.sendQueue.cancelPendingJobsForDomain(
      rootDomain,
      `Circuit-broken by ${matchMethod} reply from ${msg.fromEmail} (intent=${classification.label})`,
    );

    // Execute intent-specific side effects
    let suppressedEmail: string | undefined;
    let referredContactUpserted = false;

    if (classification.label === "unsubscribe") {
      await this.sendQueue.suppression.add({
        email: msg.fromEmail,
        rootDomain,
        reason: "recipient_unsubscribed",
        note: `Auto-unsubscribed via IMAP reply (${msg.rfcMessageId})`,
      });
      suppressedEmail = msg.fromEmail;
      // If a colleague replied unsubscribe on behalf of original contact, suppress original contact too
      if (sequence.contactEmail.toLowerCase() !== msg.fromEmail.toLowerCase()) {
        await this.sendQueue.suppression.add({
          email: sequence.contactEmail,
          rootDomain,
          reason: "recipient_unsubscribed",
          note: `Company colleague (${msg.fromEmail}) requested unsubscribe`,
        });
      }
    } else if (classification.label === "referral" && classification.referredContact) {
      const refEmailDomain = normalizeRootDomain(
        classification.referredContact.email.split("@")[1] ?? "",
      );
      await this.runtime.db.upsertDmuContact(rootDomain, {
        fullName: classification.referredContact.fullName,
        title: classification.referredContact.title ?? "Referred Purchasing Contact",
        email: classification.referredContact.email,
        discoveryLevel: "manual",
        verification: {
          g1SyntaxOk: true,
          isDisposable: false,
          isRoleBased: false,
          g2MxOk: refEmailDomain === rootDomain,
          mxHosts: [],
          hasSpf: false,
          hasDmarc: false,
          g3SmtpChecked: false,
          smtpDeliverable: "unknown",
          isCatchAll: false,
          confidenceScore: refEmailDomain === rootDomain ? 88 : 75,
          gateDecision: refEmailDomain === rootDomain ? "auto_send" : "manual_review",
          verifiedAt: nowIso,
        },
        notes: `Referred by ${msg.fromName || msg.fromEmail} on ${nowIso.slice(0, 10)} via IMAP reply`,
      });
      referredContactUpserted = true;
    }

    // Build unified inbox item
    let inboxItem = UnifiedReplyInboxItemSchema.parse({
      id: `rep_${crypto.randomBytes(6).toString("hex")}`,
      messageId: savedMsg.id,
      rootDomain,
      companyName,
      countryCode,
      accountGrade,
      sequenceId: broken?.id ?? sequence.id,
      fromEmail: msg.fromEmail,
      fromName: msg.fromName,
      toEmail: msg.toEmail,
      subject: msg.subject,
      bodyText: msg.bodyText,
      cleanReplyText: msg.cleanReplyText,
      rfcMessageId: msg.rfcMessageId,
      inReplyTo: msg.inReplyTo,
      matchMethod,
      intent: classification.label,
      intentConfidence: classification.confidence,
      intentSummaryZh: classification.summaryZh,
      suggestedAction: classification.suggestedAction,
      suggestedReplySubject: classification.suggestedReplySubject,
      suggestedReplyDraft: classification.suggestedReplyDraft,
      referredContact: classification.referredContact,
      cancelledStepKeys: pendingStepKeys,
      suppressedEmail,
      feishuPushed: false,
      notificationDeliveries: [],
      status: classification.label === "unsubscribe" ? "reviewed" : "unread",
      receivedAt: msg.receivedAt,
      processedAt: nowIso,
      updatedAt: nowIso,
    });

    // Instant Feishu / WeCom push for high-intent (`positive_rfq`) and internal referral (`referral`)
    let feishuPushed = false;
    if (classification.label === "positive_rfq" || classification.label === "referral") {
      const deliveries = await pushHotReplyCards(inboxItem, this.runtime.providers, {
        ...this.replyPushOptions,
        dryRun: options?.dryRunWebhook ?? this.replyPushOptions?.dryRun,
        appBaseUrl: options?.appBaseUrl ?? this.replyPushOptions?.appBaseUrl,
      });
      feishuPushed = deliveries.some((d) => d.ok);
      inboxItem = UnifiedReplyInboxItemSchema.parse({
        ...inboxItem,
        feishuPushed,
        notificationDeliveries: deliveries,
      });
    }

    await this.upsertInboxItem(inboxItem);

    // Publish SSE real-time circuit-breaker event for Page 08 & Page 01 Dashboard
    this.runtime.eventBus.publish({
      type: "outreach.circuit_broken",
      topic: "outreach",
      rootDomain,
      agentId: "A6",
      data: {
        kind: "reply_circuit_broken",
        sequenceId: broken?.id ?? sequence.id,
        inboxItemId: inboxItem.id,
        intent: classification.label,
        matchMethod,
        from: msg.fromEmail,
        cancelledStepKeys: pendingStepKeys,
        cancelledQueueJobs: cancelledJobs.length,
        feishuPushed,
        referredContact: classification.referredContact,
      },
    });

    return {
      action: "circuit_broken",
      rfcMessageId: msg.rfcMessageId,
      fromEmail: msg.fromEmail,
      rootDomain,
      sequenceId: broken?.id ?? sequence.id,
      matchMethod,
      intent: classification.label,
      cancelledStepKeys: pendingStepKeys,
      cancelledQueueJobIds: cancelledJobs.map((j) => j.id),
      inboxItem,
      feishuPushed,
      referredContactUpserted,
      suppressedEmail,
    };
  }

  // ==================== Periodic IMAP Account Polling ====================

  async pollAllAccounts(options?: {
    accountId?: string;
    maxMessagesPerAccount?: number;
    useLlm?: boolean;
    dryRunWebhook?: boolean;
    appBaseUrl?: string;
  }): Promise<ImapPollReport> {
    return this.lock.run("global:imap-poll", async () => {
      const polledAt = this.nowFn().toISOString();
      const config = await this.runtime.providers.getRawConfig();
      const cursors = await this.readCursors();
      const maxPerAccount = options?.maxMessagesPerAccount ?? 50;

      const imapAccounts = config.mailAccounts.filter((acct) => {
        if (!acct.enabled) return false;
        if (!acct.imapHost || !acct.imapHost.trim()) return false;
        if (options?.accountId && acct.id !== options.accountId) return false;
        return true;
      });

      const outcomes: InboundProcessOutcome[] = [];
      const accountResults: ImapPollReport["accountResults"] = [];
      let totalFetched = 0;

      for (const acct of imapAccounts) {
        const res = await this.pollSingleAccount(acct, cursors[acct.id], {
          maxMessages: maxPerAccount,
          useLlm: options?.useLlm,
          dryRunWebhook: options?.dryRunWebhook,
          appBaseUrl: options?.appBaseUrl,
        });
        cursors[acct.id] = res.cursor;
        totalFetched += res.fetched;
        outcomes.push(...res.outcomes);
        accountResults.push({
          accountId: acct.id,
          fromEmail: acct.fromEmail,
          ok: res.ok,
          fetched: res.fetched,
          lastUid: res.cursor.lastUid,
          uidValidity: res.cursor.uidValidity,
          error: res.error,
        });
      }

      await this.writeCursors(cursors);

      const report: ImapPollReport = {
        polledAt,
        accountsChecked: imapAccounts.length,
        messagesFetched: totalFetched,
        outcomes,
        accountResults,
      };
      this.lastPollAt = polledAt;
      this.lastPollReport = report;
      return report;
    });
  }

  private async pollSingleAccount(
    acct: MailAccountConfig,
    prevCursor: ImapCursorRecord | undefined,
    options: {
      maxMessages: number;
      useLlm?: boolean;
      dryRunWebhook?: boolean;
      appBaseUrl?: string;
    },
  ): Promise<{
    ok: boolean;
    fetched: number;
    cursor: ImapCursorRecord;
    outcomes: InboundProcessOutcome[];
    error?: string;
  }> {
    const nowIso = this.nowFn().toISOString();
    const baseCursor: ImapCursorRecord = ImapCursorRecordSchema.parse({
      ...(prevCursor ?? {}),
      accountId: acct.id,
      fromEmail: acct.fromEmail,
      imapHost: acct.imapHost ?? "imap.unknown",
      mailbox: prevCursor?.mailbox ?? "INBOX",
      lastPolledAt: nowIso,
    });

    const secretRef = acct.imapSecretRef || acct.smtpSecretRef;
    const pass = await this.runtime.vault.getSecret(secretRef);
    if (!pass) {
      const errMsg = `Missing encrypted IMAP secret for ref "${secretRef}".`;
      return {
        ok: false,
        fetched: 0,
        cursor: {
          ...baseCursor,
          lastError: errMsg,
          consecutiveErrors: baseCursor.consecutiveErrors + 1,
        },
        outcomes: [],
        error: errMsg,
      };
    }

    const adapter = this.imapClientFactory({
      host: acct.imapHost!,
      port: acct.imapPort ?? 993,
      secure: acct.imapSecure ?? true,
      user: acct.imapUser || acct.smtpUser || acct.fromEmail,
      pass,
    });

    const outcomes: InboundProcessOutcome[] = [];
    try {
      const fetched = await adapter.fetchNewMessages({
        mailbox: baseCursor.mailbox,
        lastUid: baseCursor.lastUid,
        previousUidValidity: baseCursor.uidValidity,
        maxMessages: options.maxMessages,
      });

      const processedSet = new Set(baseCursor.processedMessageIds);
      let matchedCount = 0;
      let brokenCount = 0;
      let oooCount = 0;
      let bounceCount = 0;

      for (const rawMsg of fetched.messages) {
        const parsed = parseRawRfc822Message(rawMsg.source, {
          uid: rawMsg.uid,
          accountId: acct.id,
        });
        const dedupKey = parsed.rfcMessageId.toLowerCase();
        if (processedSet.has(dedupKey)) {
          outcomes.push({
            action: "ignored_duplicate",
            rfcMessageId: parsed.rfcMessageId,
            fromEmail: parsed.fromEmail,
          });
          continue;
        }

        const out = await this.processInboundMessage(parsed, {
          useLlm: options.useLlm,
          dryRunWebhook: options.dryRunWebhook,
          appBaseUrl: options.appBaseUrl,
        });
        outcomes.push(out);
        processedSet.add(dedupKey);

        if (out.action === "circuit_broken") {
          matchedCount += 1;
          brokenCount += 1;
        } else if (out.action === "ooo_postponed") {
          matchedCount += 1;
          oooCount += 1;
        } else if (out.action === "hard_bounce") {
          bounceCount += 1;
        }
      }

      const nextProcessedIds = Array.from(processedSet).slice(-500);
      const nextCursor = ImapCursorRecordSchema.parse({
        ...baseCursor,
        uidValidity: fetched.uidValidity || baseCursor.uidValidity,
        lastUid: Math.max(baseCursor.lastUid, fetched.highestUid),
        processedMessageIds: nextProcessedIds,
        lastSuccessAt: nowIso,
        lastError: undefined,
        consecutiveErrors: 0,
        totalFetched: baseCursor.totalFetched + fetched.messages.length,
        totalMatched: baseCursor.totalMatched + matchedCount,
        totalCircuitBroken: baseCursor.totalCircuitBroken + brokenCount,
        totalOooPostponed: baseCursor.totalOooPostponed + oooCount,
        totalHardBounces: baseCursor.totalHardBounces + bounceCount,
      });

      return {
        ok: true,
        fetched: fetched.messages.length,
        cursor: nextCursor,
        outcomes,
      };
    } catch (err) {
      const safeErr = redactSensitiveText((err as Error).message || String(err), [pass]);
      return {
        ok: false,
        fetched: 0,
        cursor: {
          ...baseCursor,
          lastError: safeErr.slice(0, 240),
          consecutiveErrors: baseCursor.consecutiveErrors + 1,
        },
        outcomes,
        error: safeErr,
      };
    } finally {
      await adapter.close?.().catch(() => {});
    }
  }

  // ==================== Background Periodic Polling Control ====================

  start(pollIntervalMs = 60_000): void {
    this.stop();
    // Cap at 120s per DoD ("<= 2 minutes IMAP capture")
    this.pollIntervalMs = Math.max(10_000, Math.min(120_000, pollIntervalMs));
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      this.pollAllAccounts()
        .catch(() => {})
        .finally(() => {
          this.polling = false;
        });
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async getStatus() {
    const [cursors, inbox, bounces] = await Promise.all([
      this.readCursors(),
      this.listInboxItems(),
      this.listBounceAlerts({ status: "pending_switch" }),
    ]);

    return {
      active: Boolean(this.timer),
      polling: this.polling,
      pollIntervalMs: this.pollIntervalMs,
      lastPollAt: this.lastPollAt,
      lastPollReport: this.lastPollReport,
      cursors: Object.values(cursors),
      inboxUnreadCount: inbox.filter((i) => i.status === "unread").length,
      pendingBounceAlertsCount: bounces.length,
    };
  }
}
