import crypto from "node:crypto";
import path from "node:path";
import nodemailer from "nodemailer";
import type { MailAccountConfig, OutreachSequence } from "@fta/shared";
import { normalizeRootDomain } from "@fta/shared";
import { AsyncKeyLock, atomicWriteJson, readJsonFile, type FtaRuntime } from "@fta/core";
import {
  defaultDnsMxResolver,
  type DnsResolverFn,
} from "@fta/contact-score";
import {
  OutreachQueueFileSchema,
  OutreachQueueJobSchema,
  PreflightCheckResultSchema,
  SenderAccountDailyStateSchema,
  SenderStateFileSchema,
  type OutreachDraft,
  type OutreachQueueJob,
  type PreflightCheckResult,
  type SenderAccountDailyState,
} from "./schemas.js";
import { SuppressionStore } from "./suppression-store.js";
import { verifyAttachmentFiles } from "./pdf-matcher.js";
import { computeNextSendWindow, computeRandomJitterSeconds } from "./timezone-scheduler.js";
import { formatRedactedSmtpError, redactSensitiveText } from "./secret-redactor.js";

export interface SmtpSendPayload {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  headers?: Record<string, string>;
  attachments: Array<{
    filename: string;
    path: string;
    contentType: string;
  }>;
}

export interface SmtpTransportAdapter {
  sendMail(payload: SmtpSendPayload): Promise<{ messageId?: string; response?: string }>;
  close?(): void;
}

export type SmtpTransportFactory = (account: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}) => SmtpTransportAdapter;

export interface OutreachQueueOptions {
  dnsResolver?: DnsResolverFn;
  transportFactory?: SmtpTransportFactory;
  nowFn?: () => Date;
  randomFn?: () => number;
  warmupEnabled?: boolean;
}

export interface SenderQuotaSummary {
  dateKey: string;
  totalSentToday: number;
  totalDailyLimit: number;
  totalHardBouncesToday: number;
  hardBounceRatePct: number;
  bounceRedlinePct: number;
  accounts: Array<{
    accountId: string;
    label: string;
    fromEmail: string;
    enabled: boolean;
    sentToday: number;
    effectiveDailyLimit: number;
    configuredDailyLimit: number;
    remainingToday: number;
    warmupDay: number;
    lastSentAt?: string;
    nextAvailableAt?: string;
    cooldownUntil?: string;
    minIntervalSec: number;
    maxIntervalSec: number;
  }>;
  queueCounts: Record<OutreachQueueJob["status"], number>;
}

function defaultTransportFactory(account: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): SmtpTransportAdapter {
  const transporter = nodemailer.createTransport({
    host: account.host,
    port: account.port,
    secure: account.secure,
    auth: { user: account.user, pass: account.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    sendMail: (payload) =>
      transporter.sendMail({
        from: payload.from,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        messageId: payload.messageId,
        inReplyTo: payload.inReplyTo,
        references: payload.references,
        headers: payload.headers,
        attachments: payload.attachments,
      }),
    close: () => transporter.close(),
  };
}

function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function daysBetweenDateKeys(startKey: string, endKey: string): number {
  const s = Date.parse(`${startKey}T00:00:00Z`);
  const e = Date.parse(`${endKey}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 7;
  return Math.max(1, Math.floor((e - s) / 86_400_000) + 1);
}

/**
 * First-week warmup ramp: Day 1-2 -> 15/day, Day 3-5 -> 30/day, Day 6+ -> configured dailyLimit.
 */
export function computeWarmupEffectiveLimit(
  configuredDailyLimit: number,
  warmupDay: number,
  warmupEnabled: boolean,
): number {
  if (!warmupEnabled) return configuredDailyLimit;
  if (warmupDay <= 2) return Math.min(15, configuredDailyLimit);
  if (warmupDay <= 5) return Math.min(30, configuredDailyLimit);
  return configuredDailyLimit;
}

/**
 * Anti-Spam Throttled Timezone Send Queue & Four-Gate Preflight Guard
 * Implements PDF #3 (VDGS9D6Q §4.2 & Fig 4) + D4.2 DoD.
 */
export class OutreachSendQueue {
  private readonly queuePath: string;
  private readonly senderStatePath: string;
  private readonly lock = new AsyncKeyLock();
  private readonly dnsResolver: DnsResolverFn;
  private readonly transportFactory: SmtpTransportFactory;
  private readonly nowFn: () => Date;
  private readonly randomFn: () => number;
  private readonly warmupEnabled: boolean;
  readonly suppression: SuppressionStore;

  constructor(
    private readonly runtime: FtaRuntime,
    options: OutreachQueueOptions = {},
  ) {
    this.queuePath = path.join(runtime.dataDir, "config", "outreach-queue.json");
    this.senderStatePath = path.join(runtime.dataDir, "config", "outreach-sender-state.json");
    this.suppression = new SuppressionStore(runtime.dataDir);
    this.dnsResolver = options.dnsResolver ?? ((domain) => defaultDnsMxResolver(domain, 4000));
    this.transportFactory = options.transportFactory ?? defaultTransportFactory;
    this.nowFn = options.nowFn ?? (() => new Date());
    this.randomFn = options.randomFn ?? Math.random;
    this.warmupEnabled = options.warmupEnabled ?? false;
  }

  // ==================== Four-Gate Deterministic Preflight Wall ====================

  /**
   * Synchronous-contract preflight guard executed BOTH at enqueue and immediately before
   * nodemailer.sendMail(). Cannot be bypassed by any Agent or prompt.
   */
  async runPreflightChecks(params: {
    rootDomain: string;
    contactId: string;
    contactEmail: string;
    attachmentPaths: string[];
    manualApproved?: boolean;
    manualApprovedBy?: string;
    skipMxLiveCheck?: boolean;
  }): Promise<PreflightCheckResult> {
    const checkedAt = this.nowFn().toISOString();
    const errorCodes: string[] = [];
    const normEmail = params.contactEmail.trim().toLowerCase();
    const emailDomain = normEmail.split("@")[1] ?? "";
    const rootDomain =
      normalizeRootDomain(params.rootDomain) ??
      normalizeRootDomain(emailDomain) ??
      params.rootDomain.trim().toLowerCase();

    // ---- Gate 1: 85/55 Email Verification Confidence Gate ----
    const dmuFile = await this.runtime.db.getDmuContacts(rootDomain);
    const contact =
      dmuFile.contacts.find((c) => c.id === params.contactId) ??
      dmuFile.contacts.find((c) => c.emailNormalized === normEmail);

    let emailGate = { passed: false, code: "ERR_EMAIL_GATE_BLOCKED", detail: "" };
    if (!contact) {
      emailGate.detail = `Contact "${params.contactEmail}" not found in ${rootDomain}/dmu-contacts.json.`;
      errorCodes.push(emailGate.code);
    } else if (
      contact.verification.gateDecision === "hard_blocked" ||
      contact.verification.confidenceScore < 55
    ) {
      emailGate.detail = `Contact ${normEmail} is RED hard-blocked (confidence=${contact.verification.confidenceScore} < 55).`;
      errorCodes.push(emailGate.code);
    } else if (contact.verification.gateDecision === "manual_review") {
      if (params.manualApproved && params.manualApprovedBy?.trim()) {
        emailGate = {
          passed: true,
          code: "OK_YELLOW_MANUAL_APPROVED",
          detail: `Yellow contact (${contact.verification.confidenceScore}) explicitly approved by ${params.manualApprovedBy}.`,
        };
      } else {
        emailGate.detail = `Yellow contact (${contact.verification.confidenceScore}, 55-84) requires explicit manualApproved + manualApprovedBy.`;
        errorCodes.push(emailGate.code);
      }
    } else {
      emailGate = {
        passed: true,
        code: "OK_GREEN_AUTO",
        detail: `Green auto-send contact verified (confidence=${contact.verification.confidenceScore} >= 85).`,
      };
    }

    // ---- Gate 2: Global Unsubscribe / Suppression Blacklist ----
    const supCheck = await this.suppression.check(normEmail, rootDomain);
    const suppression = supCheck.suppressed
      ? {
          passed: false,
          code: "ERR_SUPPRESSED_RECIPIENT",
          detail: `Blocked by suppression.jsonl (${supCheck.matchType}: ${supCheck.matchedEntry?.reason ?? "unsubscribed"}).`,
        }
      : {
          passed: true,
          code: "OK_NOT_SUPPRESSED",
          detail: "Recipient email and rootDomain clear of suppression blacklist.",
        };
    if (!suppression.passed) errorCodes.push(suppression.code);

    // ---- Gate 3: MX Re-check & Sequence Circuit-Breaker Guard ----
    const seq = await this.runtime.db.getSequence(rootDomain);
    let mxAndSequence = { passed: true, code: "OK_MX_AND_SEQUENCE", detail: "" };

    if (seq && (seq.status === "replied_circuit_broken" || seq.status === "unsubscribed" || seq.status === "paused")) {
      mxAndSequence = {
        passed: false,
        code:
          seq.status === "replied_circuit_broken"
            ? "ERR_SEQUENCE_CIRCUIT_BROKEN"
            : seq.status === "unsubscribed"
              ? "ERR_SEQUENCE_UNSUBSCRIBED"
              : "ERR_SEQUENCE_PAUSED",
        detail: `Sequence for ${rootDomain} is locked in "${seq.status}" state${seq.pausedReason ? ` (${seq.pausedReason})` : ""}; sending is prohibited.`,
      };
      errorCodes.push(mxAndSequence.code);
    } else {
      // Check MX via 30d ThreeTierCacheService first, fallback to live DNS MX resolver
      let mxOk = false;
      let mxHosts: string[] = [];
      let sourceLabel = "cache";
      const targetDomain = emailDomain || rootDomain;

      const cachedMx = await this.runtime.cache.getMx(targetDomain).catch(() => null);
      if (cachedMx) {
        mxOk = cachedMx.mxOk;
        mxHosts = cachedMx.mxHosts;
      } else if (params.skipMxLiveCheck && contact?.verification.g2MxOk) {
        mxOk = true;
        mxHosts = contact.verification.mxHosts;
        sourceLabel = "contact_verified";
      } else {
        sourceLabel = "dns_live";
        const dnsRes = await this.dnsResolver(targetDomain);
        mxOk = dnsRes.mxOk;
        mxHosts = dnsRes.mxHosts;
        await this.runtime.cache
          .setMx(targetDomain, {
            mxOk: dnsRes.mxOk,
            mxHosts: dnsRes.mxHosts,
            hasSpf: dnsRes.hasSpf,
            hasDmarc: dnsRes.hasDmarc,
          })
          .catch(() => {});
      }

      if (!mxOk) {
        mxAndSequence = {
          passed: false,
          code: "ERR_MX_INVALID",
          detail: `Recipient domain "${targetDomain}" failed MX re-check (${sourceLabel}); no valid mail exchanger.`,
        };
        errorCodes.push(mxAndSequence.code);
      } else {
        mxAndSequence = {
          passed: true,
          code: "OK_MX_AND_SEQUENCE",
          detail: `MX verified via ${sourceLabel} (${mxHosts[0] ?? "valid MX"}); sequence open.`,
        };
      }
    }

    // ---- Gate 4: PDF Attachment Integrity & <= 10 MB Guard ----
    let attachments = {
      passed: true,
      code: "OK_NO_ATTACHMENTS",
      detail: "No attachments selected.",
    };
    if (params.attachmentPaths.length > 0) {
      const check = await verifyAttachmentFiles(params.attachmentPaths);
      if (!check.ok) {
        attachments = {
          passed: false,
          code: "ERR_ATTACHMENT_INVALID",
          detail: check.errors.join(" "),
        };
        errorCodes.push(attachments.code);
      } else {
        attachments = {
          passed: true,
          code: "OK_ATTACHMENTS_VERIFIED",
          detail: `${check.files.length} PDF attachment(s) verified (${(check.totalBytes / 1024).toFixed(1)} KB <= 10 MB).`,
        };
      }
    }

    return PreflightCheckResultSchema.parse({
      passed: errorCodes.length === 0,
      checkedAt,
      gates: {
        emailGate,
        suppression,
        mxAndSequence,
        attachments,
      },
      errorCodes,
    });
  }

  // ==================== Sender State & Multi-Inbox Round-Robin ====================

  private async readSenderStates(): Promise<Record<string, SenderAccountDailyState>> {
    const file = await readJsonFile(this.senderStatePath, SenderStateFileSchema);
    return file?.accounts ?? {};
  }

  private async writeSenderStates(accounts: Record<string, SenderAccountDailyState>): Promise<void> {
    await atomicWriteJson(this.senderStatePath, {
      schemaVersion: 1,
      accounts,
      updatedAt: this.nowFn().toISOString(),
    });
  }

  private normalizeDailyState(
    account: MailAccountConfig,
    prev: SenderAccountDailyState | undefined,
    todayKey: string,
  ): SenderAccountDailyState {
    const firstActiveDate = prev?.firstActiveDate ?? todayKey;
    const warmupDay = daysBetweenDateKeys(firstActiveDate, todayKey);
    const effectiveDailyLimit = computeWarmupEffectiveLimit(
      account.dailyLimit,
      warmupDay,
      this.warmupEnabled,
    );

    if (prev && prev.dateKey === todayKey) {
      return SenderAccountDailyStateSchema.parse({
        ...prev,
        fromEmail: account.fromEmail,
        configuredDailyLimit: account.dailyLimit,
        effectiveDailyLimit,
        warmupEnabled: this.warmupEnabled,
        firstActiveDate,
        warmupDay,
      });
    }

    // New UTC day: reset sentToday & hardBouncesToday while preserving warmup history
    return SenderAccountDailyStateSchema.parse({
      accountId: account.id,
      fromEmail: account.fromEmail,
      dateKey: todayKey,
      sentToday: 0,
      hardBouncesToday: 0,
      configuredDailyLimit: account.dailyLimit,
      effectiveDailyLimit,
      warmupEnabled: this.warmupEnabled,
      firstActiveDate,
      warmupDay,
      lastSentAt: prev?.lastSentAt,
      nextAvailableAt: prev?.nextAvailableAt,
      consecutiveFailures: 0,
      cooldownUntil: undefined,
    });
  }

  /**
   * Selects the best enabled sender account using highest remaining daily quota
   * with fair round-robin tie-breaking (earliest lastSentAt / fewest reserved jobs).
   */
  async selectSenderAccount(params: {
    preferredAccountId?: string;
    reservedCounts?: Map<string, number>;
    now?: Date;
  }): Promise<{
    account: MailAccountConfig;
    state: SenderAccountDailyState;
  } | null> {
    const now = params.now ?? this.nowFn();
    const todayKey = utcDateKey(now);
    const config = await this.runtime.providers.getRawConfig();
    const enabled = config.mailAccounts.filter((a) => a.enabled);
    if (enabled.length === 0) return null;

    const states = await this.readSenderStates();
    const eligible: Array<{
      account: MailAccountConfig;
      state: SenderAccountDailyState;
      remaining: number;
    }> = [];

    for (const account of enabled) {
      if (params.preferredAccountId && account.id !== params.preferredAccountId) {
        continue;
      }
      const state = this.normalizeDailyState(account, states[account.id], todayKey);
      const inCooldown = Boolean(state.cooldownUntil && Date.parse(state.cooldownUntil) > now.getTime());
      const reserved = params.reservedCounts?.get(account.id) ?? 0;
      const remaining = state.effectiveDailyLimit - state.sentToday - reserved;
      if (!inCooldown && remaining > 0) {
        eligible.push({ account, state, remaining });
      }
    }

    if (eligible.length === 0) return null;

    // Highest remaining quota first, then earliest lastSentAt (fair round-robin)
    eligible.sort((a, b) => {
      if (b.remaining !== a.remaining) return b.remaining - a.remaining;
      const aLast = a.state.lastSentAt ? Date.parse(a.state.lastSentAt) : 0;
      const bLast = b.state.lastSentAt ? Date.parse(b.state.lastSentAt) : 0;
      return aLast - bLast;
    });

    return { account: eligible[0]!.account, state: eligible[0]!.state };
  }

  // ==================== Queue Storage & Enqueue ====================

  async listJobs(filter?: {
    rootDomain?: string;
    status?: OutreachQueueJob["status"];
  }): Promise<OutreachQueueJob[]> {
    const file = await readJsonFile(this.queuePath, OutreachQueueFileSchema);
    let jobs = file?.jobs ?? [];
    if (filter?.rootDomain) {
      const dom = normalizeRootDomain(filter.rootDomain);
      jobs = jobs.filter((j) => j.rootDomain === dom);
    }
    if (filter?.status) {
      jobs = jobs.filter((j) => j.status === filter.status);
    }
    return jobs.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }

  private async saveJobs(jobs: OutreachQueueJob[]): Promise<void> {
    await atomicWriteJson(this.queuePath, {
      schemaVersion: 1,
      jobs,
      updatedAt: this.nowFn().toISOString(),
    });
  }

  /**
   * Validates all 4 preflight gates, selects a sender account via multi-inbox round-robin,
   * computes target-country IANA timezone work window + random jitter delay, and persists job.
   */
  async enqueueDraft(params: {
    draft: OutreachDraft;
    senderAccountId?: string;
    manualApproved?: boolean;
    manualApprovedBy?: string;
    skipMxLiveCheck?: boolean;
  }): Promise<{
    ok: boolean;
    job?: OutreachQueueJob;
    preflight: PreflightCheckResult;
    error?: string;
  }> {
    return this.lock.run("global:outreach-queue", async () => {
      const { draft } = params;
      const selectedSet = new Set(draft.selectedAttachmentIds);
      const attachmentPaths = draft.attachments
        .filter((a) => selectedSet.has(a.assetId))
        .map((a) => a.absolutePath);

      const manualApproved = params.manualApproved ?? draft.emailGate.manualApproved;
      const manualApprovedBy = params.manualApprovedBy ?? draft.emailGate.manualApprovedBy;

      const preflight = await this.runPreflightChecks({
        rootDomain: draft.rootDomain,
        contactId: draft.contactId,
        contactEmail: draft.contactEmail,
        attachmentPaths,
        manualApproved,
        manualApprovedBy,
        skipMxLiveCheck: params.skipMxLiveCheck,
      });

      if (!preflight.passed) {
        return {
          ok: false,
          preflight,
          error: `Preflight blocked (${preflight.errorCodes.join(", ")})`,
        };
      }

      const now = this.nowFn();
      const existingJobs = await this.listJobs();
      const reservedCounts = new Map<string, number>();
      const latestScheduledPerSender = new Map<string, number>();

      for (const job of existingJobs) {
        if (job.status === "queued" || job.status === "sending") {
          if (job.senderAccountId) {
            reservedCounts.set(job.senderAccountId, (reservedCounts.get(job.senderAccountId) ?? 0) + 1);
            const t = Date.parse(job.scheduledAt);
            const prev = latestScheduledPerSender.get(job.senderAccountId) ?? 0;
            if (t > prev) latestScheduledPerSender.set(job.senderAccountId, t);
          }
        }
      }

      const selected = await this.selectSenderAccount({
        preferredAccountId: params.senderAccountId,
        reservedCounts,
        now,
      });

      if (!selected) {
        return {
          ok: false,
          preflight,
          error:
            "ERR_NO_SENDER_QUOTA: No enabled SMTP sender account with remaining daily quota (check Page 10 mailAccounts or daily caps).",
        };
      }

      // Compute random jitter within [minIntervalSec, maxIntervalSec] (default 180..480s)
      const jitterDelaySec = computeRandomJitterSeconds(
        selected.account.minIntervalSec,
        selected.account.maxIntervalSec,
        this.randomFn,
      );

      // Respect both lastSentAt/nextAvailableAt AND any already queued job on this sender inbox
      const senderFloorMs = Math.max(
        now.getTime(),
        selected.state.nextAvailableAt ? Date.parse(selected.state.nextAvailableAt) : 0,
        latestScheduledPerSender.has(selected.account.id)
          ? latestScheduledPerSender.get(selected.account.id)! + jitterDelaySec * 1000
          : 0,
      );

      // Align to target country IANA work window (Mon-Fri 08:30-17:30, GCC Sun-Thu)
      const window = computeNextSendWindow({
        timezone: draft.timezone,
        countryCode: draft.countryCode,
        referenceTime: new Date(senderFloorMs),
        randomFn: this.randomFn,
      });

      // If this is the first queued job on a fresh sender inside work window, still apply a small jitter offset if sender recently sent
      let scheduledDate = new Date(window.scheduledAt);
      if (
        selected.state.lastSentAt &&
        scheduledDate.getTime() < Date.parse(selected.state.lastSentAt) + jitterDelaySec * 1000
      ) {
        const shifted = new Date(Date.parse(selected.state.lastSentAt) + jitterDelaySec * 1000);
        const reWindow = computeNextSendWindow({
          timezone: draft.timezone,
          countryCode: draft.countryCode,
          referenceTime: shifted,
          randomFn: this.randomFn,
        });
        scheduledDate = new Date(reWindow.scheduledAt);
      }

      const nowIso = now.toISOString();
      const job = OutreachQueueJobSchema.parse({
        id: `qjob_${crypto.randomBytes(6).toString("hex")}`,
        draftId: draft.id,
        rootDomain: draft.rootDomain,
        companyName: draft.companyName,
        contactId: draft.contactId,
        contactName: draft.contactName,
        contactEmail: draft.contactEmail,
        scenario: draft.scenario,
        language: draft.language,
        stepKey: "D0",
        senderAccountId: selected.account.id,
        senderFromEmail: selected.account.fromEmail,
        subject: draft.emailSubject,
        bodyText: draft.emailBodyText,
        bodyHtml: draft.emailBodyHtml,
        attachmentPaths,
        attachmentAssetIds: draft.selectedAttachmentIds,
        timezone: window.timezone,
        countryCode: draft.countryCode,
        scheduledAt: scheduledDate.toISOString(),
        jitterDelaySec,
        manualApproved,
        manualApprovedBy,
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        preflightChecks: preflight,
        diagnosticLog: [
          `[${nowIso}] Enqueued via sender=${selected.account.fromEmail} (${selected.state.sentToday}/${selected.state.effectiveDailyLimit} sent today), jitter=${jitterDelaySec}s, tz=${window.timezone}, scheduledAt=${scheduledDate.toISOString()}`,
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      existingJobs.push(job);
      await this.saveJobs(existingJobs);

      // Upsert company outreach sequence to queued_throttled
      await this.syncSequenceOnEnqueue(job);

      return { ok: true, job, preflight };
    });
  }

  async cancelJob(jobId: string): Promise<OutreachQueueJob | null> {
    return this.lock.run("global:outreach-queue", async () => {
      const jobs = await this.listJobs();
      const idx = jobs.findIndex((j) => j.id === jobId);
      if (idx === -1) return null;
      const current = jobs[idx]!;
      if (current.status === "sent") return current;
      const nowIso = this.nowFn().toISOString();
      const updated: OutreachQueueJob = {
        ...current,
        status: "cancelled",
        diagnosticLog: [...current.diagnosticLog, `[${nowIso}] Cancelled by operator.`],
        updatedAt: nowIso,
      };
      jobs[idx] = updated;
      await this.saveJobs(jobs);
      return updated;
    });
  }

  /**
   * Cancels ALL queued jobs for a given company rootDomain atomically.
   * Called by the IMAP circuit breaker, unsubscribe handler, and hard-bounce handler.
   */
  async cancelPendingJobsForDomain(rootDomain: string, reason: string): Promise<OutreachQueueJob[]> {
    const normDomain = normalizeRootDomain(rootDomain);
    if (!normDomain) return [];
    return this.lock.run("global:outreach-queue", async () => {
      const jobs = await this.listJobs();
      const nowIso = this.nowFn().toISOString();
      const cancelled: OutreachQueueJob[] = [];

      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]!;
        if (job.rootDomain === normDomain && job.status === "queued") {
          const nextJob: OutreachQueueJob = {
            ...job,
            status: "cancelled",
            lastErrorCode: "CANCELLED_BY_CIRCUIT_BREAKER",
            lastError: reason,
            diagnosticLog: [...job.diagnosticLog, `[${nowIso}] CANCELLED: ${reason}`],
            updatedAt: nowIso,
          };
          jobs[i] = nextJob;
          cancelled.push(nextJob);
        }
      }

      if (cancelled.length > 0) {
        await this.saveJobs(jobs);
      }
      return cancelled;
    });
  }

  /**
   * Reschedules all queued jobs for a given company rootDomain (e.g., on Auto-Submitted / OOO reply).
   */
  async reschedulePendingJobsForDomain(
    rootDomain: string,
    scheduledAtIso: string,
    reason: string,
  ): Promise<OutreachQueueJob[]> {
    const normDomain = normalizeRootDomain(rootDomain);
    if (!normDomain) return [];
    return this.lock.run("global:outreach-queue", async () => {
      const jobs = await this.listJobs();
      const nowIso = this.nowFn().toISOString();
      const updated: OutreachQueueJob[] = [];

      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]!;
        if (job.rootDomain === normDomain && job.status === "queued") {
          const nextJob: OutreachQueueJob = {
            ...job,
            scheduledAt: scheduledAtIso,
            diagnosticLog: [...job.diagnosticLog, `[${nowIso}] RESCHEDULED -> ${scheduledAtIso}: ${reason}`],
            updatedAt: nowIso,
          };
          jobs[i] = nextJob;
          updated.push(nextJob);
        }
      }

      if (updated.length > 0) {
        await this.saveJobs(jobs);
      }
      return updated;
    });
  }

  /**
   * Enqueues a follow-up step (D3/D7/D14) through the exact same 4-gate preflight wall
   * and multi-inbox anti-spam throttle queue, carrying RFC In-Reply-To & References headers.
   */
  async enqueueSequenceStep(params: {
    rootDomain: string;
    companyName: string;
    contactId: string;
    contactName: string;
    contactEmail: string;
    scenario: OutreachQueueJob["scenario"];
    language: OutreachQueueJob["language"];
    stepKey: "D3" | "D7" | "D14";
    subject: string;
    bodyText: string;
    bodyHtml?: string;
    inReplyTo?: string;
    references?: string[];
    timezone: string;
    countryCode: string;
    preferredScheduledAt?: string;
    senderAccountId?: string;
    manualApproved?: boolean;
    manualApprovedBy?: string;
    skipMxLiveCheck?: boolean;
  }): Promise<{
    ok: boolean;
    job?: OutreachQueueJob;
    preflight: PreflightCheckResult;
    error?: string;
  }> {
    return this.lock.run("global:outreach-queue", async () => {
      const preflight = await this.runPreflightChecks({
        rootDomain: params.rootDomain,
        contactId: params.contactId,
        contactEmail: params.contactEmail,
        attachmentPaths: [],
        manualApproved: params.manualApproved,
        manualApprovedBy: params.manualApprovedBy,
        skipMxLiveCheck: params.skipMxLiveCheck,
      });

      if (!preflight.passed) {
        return {
          ok: false,
          preflight,
          error: `Preflight blocked (${preflight.errorCodes.join(", ")})`,
        };
      }

      const now = this.nowFn();
      const existingJobs = await this.listJobs();
      const normDomain = normalizeRootDomain(params.rootDomain);

      // Idempotency guard: avoid duplicating an already queued/sent job for the exact same domain + stepKey
      const dup = existingJobs.find(
        (j) =>
          j.rootDomain === normDomain &&
          j.stepKey === params.stepKey &&
          (j.status === "queued" || j.status === "sending" || j.status === "sent"),
      );
      if (dup) {
        return { ok: true, job: dup, preflight };
      }

      const reservedCounts = new Map<string, number>();
      const latestScheduledPerSender = new Map<string, number>();
      for (const job of existingJobs) {
        if ((job.status === "queued" || job.status === "sending") && job.senderAccountId) {
          reservedCounts.set(job.senderAccountId, (reservedCounts.get(job.senderAccountId) ?? 0) + 1);
          const t = Date.parse(job.scheduledAt);
          const prev = latestScheduledPerSender.get(job.senderAccountId) ?? 0;
          if (t > prev) latestScheduledPerSender.set(job.senderAccountId, t);
        }
      }

      const selected =
        (await this.selectSenderAccount({
          preferredAccountId: params.senderAccountId,
          reservedCounts,
          now,
        })) ??
        (await this.selectSenderAccount({
          reservedCounts,
          now,
        }));

      if (!selected) {
        return {
          ok: false,
          preflight,
          error: "ERR_NO_SENDER_QUOTA: No enabled SMTP sender account with remaining daily quota.",
        };
      }

      const jitterDelaySec = computeRandomJitterSeconds(
        selected.account.minIntervalSec,
        selected.account.maxIntervalSec,
        this.randomFn,
      );

      const preferredMs = params.preferredScheduledAt ? Date.parse(params.preferredScheduledAt) : now.getTime();
      const senderFloorMs = Math.max(
        now.getTime(),
        Number.isFinite(preferredMs) ? preferredMs : now.getTime(),
        selected.state.nextAvailableAt ? Date.parse(selected.state.nextAvailableAt) : 0,
        latestScheduledPerSender.has(selected.account.id)
          ? latestScheduledPerSender.get(selected.account.id)! + jitterDelaySec * 1000
          : 0,
      );

      const window = computeNextSendWindow({
        timezone: params.timezone,
        countryCode: params.countryCode,
        referenceTime: new Date(senderFloorMs),
        randomFn: this.randomFn,
      });

      const nowIso = now.toISOString();
      const job = OutreachQueueJobSchema.parse({
        id: `qjob_${crypto.randomBytes(6).toString("hex")}`,
        draftId: `seqstep_${normDomain}_${params.stepKey.toLowerCase()}`,
        rootDomain: normDomain,
        companyName: params.companyName,
        contactId: params.contactId,
        contactName: params.contactName,
        contactEmail: params.contactEmail,
        scenario: params.scenario,
        language: params.language,
        stepKey: params.stepKey,
        senderAccountId: selected.account.id,
        senderFromEmail: selected.account.fromEmail,
        subject: params.subject,
        bodyText: params.bodyText,
        bodyHtml: params.bodyHtml,
        attachmentPaths: [],
        attachmentAssetIds: [],
        timezone: window.timezone,
        countryCode: params.countryCode,
        scheduledAt: window.scheduledAt,
        jitterDelaySec,
        manualApproved: params.manualApproved ?? false,
        manualApprovedBy: params.manualApprovedBy,
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        inReplyTo: params.inReplyTo,
        references: params.references ?? (params.inReplyTo ? [params.inReplyTo] : []),
        preflightChecks: preflight,
        diagnosticLog: [
          `[${nowIso}] Enqueued sequence step ${params.stepKey} via sender=${selected.account.fromEmail}, inReplyTo=${params.inReplyTo ?? "none"}, scheduledAt=${window.scheduledAt}`,
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      existingJobs.push(job);
      await this.saveJobs(existingJobs);
      await this.syncSequenceOnEnqueue(job);

      return { ok: true, job, preflight };
    });
  }

  // ==================== Dispatch & Queue Processing ====================

  /**
   * Processes due queued jobs (or a single job / forceSendNow for explicit manual dispatch).
   * Re-runs all 4 preflight gates right before SMTP send and enforces daily limits & jitter.
   */
  async processDueJobs(options: {
    now?: Date;
    jobId?: string;
    forceSendNow?: boolean;
    dryRun?: boolean;
    skipMxLiveCheck?: boolean;
    limit?: number;
  } = {}): Promise<{
    processed: number;
    sent: number;
    blocked: number;
    failed: number;
    deferred: number;
    results: OutreachQueueJob[];
  }> {
    return this.lock.run("global:outreach-queue", async () => {
      const now = options.now ?? this.nowFn();
      const nowMs = now.getTime();
      const todayKey = utcDateKey(now);
      const jobs = await this.listJobs();
      const config = await this.runtime.providers.getRawConfig();
      const senderStates = await this.readSenderStates();

      const maxBatch = options.limit ?? 20;
      let processed = 0;
      let sent = 0;
      let blocked = 0;
      let failed = 0;
      let deferred = 0;
      const results: OutreachQueueJob[] = [];

      for (let i = 0; i < jobs.length && processed < maxBatch; i++) {
        const job = jobs[i]!;
        if (job.status !== "queued") continue;
        if (options.jobId && job.id !== options.jobId) continue;

        const due = options.forceSendNow || Date.parse(job.scheduledAt) <= nowMs;
        if (!due) continue;

        processed += 1;

        // 1) Re-run all 4 hard preflight gates immediately before dispatch
        const preflight = await this.runPreflightChecks({
          rootDomain: job.rootDomain,
          contactId: job.contactId,
          contactEmail: job.contactEmail,
          attachmentPaths: job.attachmentPaths,
          manualApproved: job.manualApproved,
          manualApprovedBy: job.manualApprovedBy,
          skipMxLiveCheck: options.skipMxLiveCheck,
        });
        job.preflightChecks = preflight;

        if (!preflight.passed) {
          job.status = "blocked";
          job.lastErrorCode = preflight.errorCodes[0] ?? "ERR_PREFLIGHT_BLOCKED";
          job.lastError = `Dispatch blocked by preflight wall: ${preflight.errorCodes.join(", ")}`;
          job.diagnosticLog.push(`[${now.toISOString()}] BLOCKED: ${job.lastError}`);
          job.updatedAt = now.toISOString();
          blocked += 1;
          results.push(job);
          continue;
        }

        // 2) Verify target work window unless forceSendNow explicitly requested
        if (!options.forceSendNow) {
          const win = computeNextSendWindow({
            timezone: job.timezone,
            countryCode: job.countryCode,
            referenceTime: now,
            randomFn: this.randomFn,
          });
          if (!win.isCurrentlyInWindow) {
            job.scheduledAt = win.scheduledAt;
            job.diagnosticLog.push(
              `[${now.toISOString()}] Deferred outside local work window (${win.localNow.formatted}) -> rescheduled ${win.scheduledAt}`,
            );
            job.updatedAt = now.toISOString();
            deferred += 1;
            results.push(job);
            continue;
          }
        }

        // 3) Resolve sender account & enforce daily limit + inter-send jitter
        let account = config.mailAccounts.find((a) => a.id === job.senderAccountId && a.enabled);
        if (!account) {
          account = config.mailAccounts.find((a) => a.enabled);
        }
        if (!account) {
          job.status = "failed";
          job.lastErrorCode = "ERR_NO_ENABLED_SENDER";
          job.lastError = "No enabled SMTP sender account available.";
          job.diagnosticLog.push(`[${now.toISOString()}] FAILED: ${job.lastError}`);
          job.updatedAt = now.toISOString();
          failed += 1;
          results.push(job);
          continue;
        }

        let state = this.normalizeDailyState(account, senderStates[account.id], todayKey);

        // If preferred inbox hit daily cap or cooldown, try rotating to another enabled inbox
        const accountBlocked =
          state.sentToday >= state.effectiveDailyLimit ||
          Boolean(state.cooldownUntil && Date.parse(state.cooldownUntil) > nowMs);

        if (accountBlocked) {
          const fallback = config.mailAccounts
            .filter((a) => a.enabled && a.id !== account!.id)
            .map((a) => ({ a, s: this.normalizeDailyState(a, senderStates[a.id], todayKey) }))
            .filter(
              ({ s }) =>
                s.sentToday < s.effectiveDailyLimit &&
                !(s.cooldownUntil && Date.parse(s.cooldownUntil) > nowMs),
            )
            .sort((x, y) => (y.s.effectiveDailyLimit - y.s.sentToday) - (x.s.effectiveDailyLimit - x.s.sentToday))[0];

          if (fallback) {
            account = fallback.a;
            state = fallback.s;
            job.senderAccountId = account.id;
            job.senderFromEmail = account.fromEmail;
          } else {
            // Defer to tomorrow's work window
            const tomorrow = new Date(nowMs + 12 * 3600_000);
            const nextWin = computeNextSendWindow({
              timezone: job.timezone,
              countryCode: job.countryCode,
              referenceTime: tomorrow,
              randomFn: this.randomFn,
            });
            job.scheduledAt = nextWin.scheduledAt;
            job.diagnosticLog.push(
              `[${now.toISOString()}] Daily cap reached (${state.sentToday}/${state.effectiveDailyLimit}); deferred to ${nextWin.scheduledAt}`,
            );
            job.updatedAt = now.toISOString();
            deferred += 1;
            results.push(job);
            continue;
          }
        }

        // Enforce sender inter-send random jitter unless forceSendNow
        if (!options.forceSendNow && state.nextAvailableAt && Date.parse(state.nextAvailableAt) > nowMs) {
          job.scheduledAt = state.nextAvailableAt;
          job.diagnosticLog.push(
            `[${now.toISOString()}] Throttled by sender jitter cooldown -> waiting until ${state.nextAvailableAt}`,
          );
          job.updatedAt = now.toISOString();
          deferred += 1;
          results.push(job);
          continue;
        }

        // 4) Retrieve SMTP secret from encrypted vault (NEVER logged!)
        const smtpPass = await this.runtime.vault.getSecret(account.smtpSecretRef);
        if (!smtpPass && !options.dryRun) {
          job.status = "failed";
          job.attempts += 1;
          job.lastErrorCode = "ERR_SMTP_SECRET_MISSING";
          job.lastError = `Missing encrypted SMTP secret for ref "${account.smtpSecretRef}".`;
          job.diagnosticLog.push(`[${now.toISOString()}] FAILED: ${job.lastError}`);
          job.updatedAt = now.toISOString();
          failed += 1;
          results.push(job);
          continue;
        }

        const senderDomain = account.fromEmail.split("@")[1] ?? "localhost";
        const seqId = `seq_${job.rootDomain.replace(/[^a-z0-9]/gi, "")}`;
        const rfcMessageId = `<fta.${seqId}.${job.stepKey.toLowerCase()}.${crypto.randomBytes(4).toString("hex")}@${senderDomain}>`;

        job.attempts += 1;
        job.status = "sending";

        const verifiedAtts = await verifyAttachmentFiles(job.attachmentPaths);
        const nodemailerAttachments = verifiedAtts.files.map((f) => ({
          filename: f.filename.replace(/^pdf_[a-z0-9]+_[a-z0-9]+-/i, ""),
          path: f.absolutePath,
          contentType: "application/pdf",
        }));

        if (options.dryRun) {
          const nextJitter = computeRandomJitterSeconds(
            account.minIntervalSec,
            account.maxIntervalSec,
            this.randomFn,
          );
          job.status = "sent";
          job.rfcMessageId = rfcMessageId;
          job.sentAt = now.toISOString();
          job.updatedAt = now.toISOString();
          job.diagnosticLog.push(
            `[${now.toISOString()}] DRY_RUN sent via ${account.fromEmail} (${account.smtpHost}:${account.smtpPort}), msgId=${rfcMessageId}, attachments=${nodemailerAttachments.length}`,
          );

          state.sentToday += 1;
          state.lastSentAt = now.toISOString();
          state.nextAvailableAt = new Date(nowMs + nextJitter * 1000).toISOString();
          state.consecutiveFailures = 0;
          senderStates[account.id] = state;

          await this.recordSuccessfulDispatch(job, account, verifiedAtts.files, now.toISOString());
          sent += 1;
          results.push(job);
          continue;
        }

        // 5) Real SMTP Dispatch via nodemailer (or injected test transport)
        const transport = this.transportFactory({
          host: account.smtpHost,
          port: account.smtpPort,
          secure: account.smtpSecure,
          user: account.smtpUser,
          pass: smtpPass!,
        });

        try {
          const sendRes = await transport.sendMail({
            from: `"${account.fromName.replace(/"/g, "")}" <${account.fromEmail}>`,
            to: job.contactEmail,
            subject: job.subject,
            text: job.bodyText,
            html: job.bodyHtml,
            messageId: rfcMessageId,
            inReplyTo: job.inReplyTo,
            references: job.references.length > 0 ? job.references : job.inReplyTo ? [job.inReplyTo] : undefined,
            headers: {
              "List-Unsubscribe": `<mailto:${account.fromEmail}?subject=unsubscribe>`,
              "X-FTA-Domain": job.rootDomain,
              "X-FTA-Scenario": job.scenario,
              "X-FTA-Step": job.stepKey,
            },
            attachments: nodemailerAttachments,
          });
          transport.close?.();

          const finalMsgId = sendRes.messageId || rfcMessageId;
          const nextJitter = computeRandomJitterSeconds(
            account.minIntervalSec,
            account.maxIntervalSec,
            this.randomFn,
          );
          const safeResp = redactSensitiveText(sendRes.response ?? "250 OK", [smtpPass]);

          job.status = "sent";
          job.rfcMessageId = finalMsgId;
          job.sentAt = now.toISOString();
          job.updatedAt = now.toISOString();
          job.lastError = undefined;
          job.lastErrorCode = undefined;
          job.diagnosticLog.push(
            `[${now.toISOString()}] SENT via ${account.fromEmail} (${account.smtpHost}:${account.smtpPort}), msgId=${finalMsgId}, attachments=${nodemailerAttachments.length}, resp="${safeResp}"`,
          );

          state.sentToday += 1;
          state.lastSentAt = now.toISOString();
          state.nextAvailableAt = new Date(nowMs + nextJitter * 1000).toISOString();
          state.consecutiveFailures = 0;
          state.cooldownUntil = undefined;
          senderStates[account.id] = state;

          await this.recordSuccessfulDispatch(job, account, verifiedAtts.files, now.toISOString());
          sent += 1;
          results.push(job);
        } catch (err) {
          transport.close?.();
          const diag = formatRedactedSmtpError(err, [smtpPass]);

          job.lastErrorCode = diag.code;
          job.lastError = diag.message;
          job.diagnosticLog.push(
            `[${now.toISOString()}] ERROR (${account.smtpHost}:${account.smtpPort}, attempt ${job.attempts}/${job.maxAttempts}): [${diag.code}] ${diag.message}`,
          );
          job.updatedAt = now.toISOString();

          if (diag.isHardBounce) {
            job.status = "failed";
            state.hardBouncesToday += 1;
            await this.suppression.add({
              email: job.contactEmail,
              rootDomain: job.rootDomain,
              reason: "hard_bounce",
              note: diag.message.slice(0, 180),
            });
          } else if (diag.isAuthError || job.attempts >= job.maxAttempts) {
            job.status = "failed";
            state.consecutiveFailures += 1;
            state.cooldownUntil = new Date(
              nowMs + Math.min(60, 10 * state.consecutiveFailures) * 60_000,
            ).toISOString();
          } else {
            // Transient SMTP error: requeue with exponential backoff
            job.status = "queued";
            state.consecutiveFailures += 1;
            const backoffMs = Math.min(60, 5 * state.consecutiveFailures) * 60_000;
            state.cooldownUntil = new Date(nowMs + backoffMs).toISOString();
            job.scheduledAt = new Date(nowMs + backoffMs).toISOString();
          }

          senderStates[account.id] = state;

          // Record failed outbound attempt in messages.jsonl for full auditability (never contains password)
          await this.runtime.db.appendMessage({
            id: `msg_${crypto.randomBytes(6).toString("hex")}`,
            rootDomain: job.rootDomain,
            contactId: job.contactId,
            direction: "outbound",
            channel: "email",
            from: account.fromEmail,
            to: job.contactEmail,
            subject: job.subject,
            bodyText: job.bodyText,
            rfcMessageId,
            inReplyTo: job.inReplyTo,
            references: job.references,
            attachments: verifiedAtts.files.map((f) => ({
              filename: f.filename,
              path: path.relative(this.runtime.dataDir, f.absolutePath),
              sizeBytes: f.sizeBytes,
            })),
            senderAccountId: account.id,
            deliveryStatus: diag.isHardBounce ? "bounced" : "failed",
            sentOrReceivedAt: now.toISOString(),
          });

          failed += 1;
          results.push(job);
        }
      }

      await Promise.all([this.saveJobs(jobs), this.writeSenderStates(senderStates)]);

      return { processed, sent, blocked, failed, deferred, results };
    });
  }

  private async syncSequenceOnEnqueue(job: OutreachQueueJob): Promise<void> {
    const existing = await this.runtime.db.getSequence(job.rootDomain);
    const nowIso = this.nowFn().toISOString();
    if (
      existing &&
      (existing.status === "replied_circuit_broken" ||
        existing.status === "unsubscribed" ||
        existing.status === "paused")
    ) {
      return;
    }

    const stepAngleMap: Record<OutreachQueueJob["stepKey"], NonNullable<OutreachSequence["steps"][number]["angle"]>> = {
      D0: "initial_hook",
      D3: "compliance_leadtime",
      D7: "sample_case_study",
      D14: "polite_breakup",
    };

    const baseSteps: OutreachSequence["steps"] = existing?.steps?.length
      ? existing.steps.map((s) =>
          s.stepKey === job.stepKey
            ? {
                ...s,
                angle: s.angle ?? stepAngleMap[job.stepKey],
                subject: job.subject,
                bodyText: job.bodyText,
                bodyHtml: job.bodyHtml,
                attachmentAssetIds: job.attachmentAssetIds,
                inReplyTo: job.inReplyTo ?? s.inReplyTo,
                references: job.references.length > 0 ? job.references : s.references,
                queueJobId: job.id,
                status: "scheduled" as const,
                scheduledAt: job.scheduledAt,
              }
            : s,
        )
      : [
          {
            stepKey: "D0",
            dayOffset: 0,
            angle: "initial_hook",
            channel: "email",
            subject: job.subject,
            bodyText: job.bodyText,
            bodyHtml: job.bodyHtml,
            attachmentAssetIds: job.attachmentAssetIds,
            references: [],
            queueJobId: job.id,
            status: "scheduled",
            scheduledAt: job.scheduledAt,
          },
          {
            stepKey: "D3",
            dayOffset: 3,
            angle: "compliance_leadtime",
            channel: "email",
            subject: "",
            bodyText: "",
            attachmentAssetIds: [],
            references: [],
            status: "pending",
          },
          {
            stepKey: "D7",
            dayOffset: 7,
            angle: "sample_case_study",
            channel: "email",
            subject: "",
            bodyText: "",
            attachmentAssetIds: [],
            references: [],
            status: "pending",
          },
          {
            stepKey: "D14",
            dayOffset: 14,
            angle: "polite_breakup",
            channel: "email",
            subject: "",
            bodyText: "",
            attachmentAssetIds: [],
            references: [],
            status: "pending",
          },
        ];

    const nextSeqStatus =
      existing?.status === "in_progress" ? "in_progress" : "queued_throttled";

    await this.runtime.db.saveSequence({
      schemaVersion: 1,
      id: existing?.id ?? `seq_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain: job.rootDomain,
      contactId: job.contactId,
      contactEmail: job.contactEmail,
      senderAccountId: job.senderAccountId,
      scenario: existing?.scenario ?? job.scenario,
      language: existing?.language ?? job.language,
      status: nextSeqStatus,
      currentStepIndex: existing?.currentStepIndex ?? 0,
      timezone: job.timezone,
      sendWindowStart: existing?.sendWindowStart ?? "08:30",
      sendWindowEnd: existing?.sendWindowEnd ?? "17:30",
      steps: baseSteps,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
  }

  private async recordSuccessfulDispatch(
    job: OutreachQueueJob,
    account: MailAccountConfig,
    verifiedFiles: Array<{ filename: string; absolutePath: string; sizeBytes: number }>,
    sentAtIso: string,
  ): Promise<void> {
    const seq = await this.runtime.db.getSequence(job.rootDomain);
    const seqId = seq?.id ?? `seq_${crypto.randomBytes(6).toString("hex")}`;

    await this.runtime.db.appendMessage({
      id: `msg_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain: job.rootDomain,
      sequenceId: seqId,
      contactId: job.contactId,
      direction: "outbound",
      channel: "email",
      from: account.fromEmail,
      to: job.contactEmail,
      subject: job.subject,
      bodyText: job.bodyText,
      bodyHtml: job.bodyHtml,
      rfcMessageId: job.rfcMessageId,
      inReplyTo: job.inReplyTo,
      references: job.references,
      attachments: verifiedFiles.map((f) => ({
        filename: f.filename,
        path: path.relative(this.runtime.dataDir, f.absolutePath),
        sizeBytes: f.sizeBytes,
      })),
      senderAccountId: account.id,
      deliveryStatus: "sent",
      sentOrReceivedAt: sentAtIso,
    });

    const stepOrder: Array<OutreachQueueJob["stepKey"]> = ["D0", "D3", "D7", "D14"];
    const sentStepIdx = Math.max(0, stepOrder.indexOf(job.stepKey));
    const stepAngleMap: Record<OutreachQueueJob["stepKey"], NonNullable<OutreachSequence["steps"][number]["angle"]>> = {
      D0: "initial_hook",
      D3: "compliance_leadtime",
      D7: "sample_case_study",
      D14: "polite_breakup",
    };

    const baseSteps: OutreachSequence["steps"] = seq?.steps?.length
      ? seq.steps
      : [
          { stepKey: "D0", dayOffset: 0, angle: "initial_hook", channel: "email", subject: job.subject, bodyText: job.bodyText, attachmentAssetIds: job.attachmentAssetIds, references: [], status: "scheduled" },
          { stepKey: "D3", dayOffset: 3, angle: "compliance_leadtime", channel: "email", subject: "", bodyText: "", attachmentAssetIds: [], references: [], status: "pending" },
          { stepKey: "D7", dayOffset: 7, angle: "sample_case_study", channel: "email", subject: "", bodyText: "", attachmentAssetIds: [], references: [], status: "pending" },
          { stepKey: "D14", dayOffset: 14, angle: "polite_breakup", channel: "email", subject: "", bodyText: "", attachmentAssetIds: [], references: [], status: "pending" },
        ];

    const d0Step = baseSteps.find((s) => s.stepKey === "D0");
    const d0SentMs =
      job.stepKey === "D0"
        ? Date.parse(sentAtIso)
        : d0Step?.sentAt
          ? Date.parse(d0Step.sentAt)
          : Date.parse(sentAtIso);
    const currentSentMs = Date.parse(sentAtIso);

    const updatedSteps: OutreachSequence["steps"] = baseSteps.map((step) => {
      if (step.stepKey === job.stepKey) {
        return {
          ...step,
          angle: step.angle ?? stepAngleMap[job.stepKey],
          subject: job.subject,
          bodyText: job.bodyText,
          bodyHtml: job.bodyHtml,
          attachmentAssetIds: job.attachmentAssetIds,
          inReplyTo: job.inReplyTo ?? step.inReplyTo,
          references: job.references.length > 0 ? job.references : step.references,
          queueJobId: job.id,
          status: "sent" as const,
          sentAt: sentAtIso,
          messageId: job.rfcMessageId,
        };
      }
      if (step.status === "pending" && !step.scheduledAt && step.dayOffset > 0) {
        const targetMs = Math.max(
          d0SentMs + step.dayOffset * 86_400_000,
          currentSentMs + 2 * 86_400_000,
        );
        const win = computeNextSendWindow({
          timezone: job.timezone,
          countryCode: job.countryCode,
          referenceTime: new Date(targetMs),
          randomFn: this.randomFn,
        });
        return {
          ...step,
          angle: step.angle ?? stepAngleMap[step.stepKey],
          scheduledAt: win.scheduledAt,
        };
      }
      return step;
    });

    const hasRemainingSteps = updatedSteps.some(
      (s) => s.status === "pending" || s.status === "scheduled",
    );

    await this.runtime.db.saveSequence({
      schemaVersion: 1,
      id: seqId,
      rootDomain: job.rootDomain,
      contactId: job.contactId,
      contactEmail: job.contactEmail,
      senderAccountId: account.id,
      scenario: seq?.scenario ?? job.scenario,
      language: seq?.language ?? job.language,
      status: hasRemainingSteps ? "in_progress" : "completed",
      currentStepIndex: Math.min(updatedSteps.length, Math.max(seq?.currentStepIndex ?? 0, sentStepIdx + 1)),
      timezone: job.timezone,
      sendWindowStart: seq?.sendWindowStart ?? "08:30",
      sendWindowEnd: seq?.sendWindowEnd ?? "17:30",
      steps: updatedSteps,
      createdAt: seq?.createdAt ?? sentAtIso,
      updatedAt: sentAtIso,
    });

    await this.runtime.db.upsertAccount({
      rootDomain: job.rootDomain,
      status: "active_outreach",
    });

    this.runtime.eventBus.publish({
      type: "outreach.sent",
      topic: "outreach",
      rootDomain: job.rootDomain,
      agentId: "A6",
      data: {
        jobId: job.id,
        draftId: job.draftId,
        sequenceId: seqId,
        stepKey: job.stepKey,
        to: job.contactEmail,
        from: account.fromEmail,
        rfcMessageId: job.rfcMessageId,
        attachmentCount: verifiedFiles.length,
        scenario: job.scenario,
        language: job.language,
      },
    });
  }

  // ==================== Quota & Health Summary (Page 08 Top Strip) ====================

  async getQuotaSummary(now?: Date): Promise<SenderQuotaSummary> {
    const ref = now ?? this.nowFn();
    const todayKey = utcDateKey(ref);
    const [config, states, jobs] = await Promise.all([
      this.runtime.providers.getRawConfig(),
      this.readSenderStates(),
      this.listJobs(),
    ]);

    let totalSentToday = 0;
    let totalDailyLimit = 0;
    let totalHardBouncesToday = 0;

    const accounts = config.mailAccounts.map((acct) => {
      const state = this.normalizeDailyState(acct, states[acct.id], todayKey);
      if (acct.enabled) {
        totalSentToday += state.sentToday;
        totalDailyLimit += state.effectiveDailyLimit;
        totalHardBouncesToday += state.hardBouncesToday;
      }
      return {
        accountId: acct.id,
        label: acct.label,
        fromEmail: acct.fromEmail,
        enabled: acct.enabled,
        sentToday: state.sentToday,
        effectiveDailyLimit: state.effectiveDailyLimit,
        configuredDailyLimit: state.configuredDailyLimit,
        remainingToday: Math.max(0, state.effectiveDailyLimit - state.sentToday),
        warmupDay: state.warmupDay,
        lastSentAt: state.lastSentAt,
        nextAvailableAt: state.nextAvailableAt,
        cooldownUntil: state.cooldownUntil,
        minIntervalSec: acct.minIntervalSec,
        maxIntervalSec: acct.maxIntervalSec,
      };
    });

    const queueCounts: Record<OutreachQueueJob["status"], number> = {
      queued: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      blocked: 0,
      cancelled: 0,
    };
    for (const j of jobs) {
      queueCounts[j.status] += 1;
    }

    const denominator = totalSentToday + totalHardBouncesToday;
    const hardBounceRatePct =
      denominator > 0 ? Number(((totalHardBouncesToday / denominator) * 100).toFixed(2)) : 0;

    return {
      dateKey: todayKey,
      totalSentToday,
      totalDailyLimit,
      totalHardBouncesToday,
      hardBounceRatePct,
      bounceRedlinePct: 2.5,
      accounts,
      queueCounts,
    };
  }
}
