import type { FtaRuntime } from "@fta/core";
import { S0FileStore } from "@fta/s0-playbook";
import {
  EnqueueDraftsInputSchema,
  GenerateDraftInputSchema,
  UpdateDraftInputSchema,
  type BounceAlertRecord,
  type EnqueueDraftsInput,
  type FollowUpStepKey,
  type GenerateDraftInput,
  type OutreachDraft,
  type OutreachLanguage,
  type OutreachQueueJob,
  type OutreachScenario,
  type PreflightCheckResult,
  type UnifiedReplyInboxItem,
  type UpdateDraftInput,
} from "./schemas.js";
import { OutreachCopyEngine, type OutreachLlmCaller } from "./copy-engine.js";
import {
  OutreachSendQueue,
  type OutreachQueueOptions,
  type SenderQuotaSummary,
} from "./send-queue.js";
import { SequenceScheduler } from "./sequence-scheduler.js";
import {
  ImapCircuitBreakerListener,
  type ImapListenerOptions,
} from "./imap-listener.js";
import {
  buildConversationalWhatsappScript,
  buildWaMeLink,
} from "./whatsapp.js";

export interface OutreachServiceOptions extends OutreachQueueOptions, ImapListenerOptions {
  llmCaller?: OutreachLlmCaller;
}

export interface OutreachBoardSnapshot {
  quota: SenderQuotaSummary;
  suppressionCount: number;
  columns: {
    draft_review: OutreachDraft[];
    queued_throttled: OutreachQueueJob[];
    in_progress: Array<{
      rootDomain: string;
      companyName: string;
      contactEmail: string;
      status: string;
      currentStepIndex: number;
      timezone: string;
      updatedAt: string;
    }>;
    replied_circuit_broken: Array<{
      rootDomain: string;
      companyName: string;
      contactEmail: string;
      replyIntent?: string;
      circuitBrokenAt?: string;
      updatedAt: string;
    }>;
  };
  drafts: OutreachDraft[];
  jobs: OutreachQueueJob[];
  availablePdfAssets: Array<{
    assetId: string;
    filename: string;
    language: string;
    kind: string;
    sizeBytes: number;
    skuTags: string[];
  }>;
  bounceAlerts: BounceAlertRecord[];
  inboxSummary: {
    total: number;
    unread: number;
    byIntent: Record<string, number>;
    recent: UnifiedReplyInboxItem[];
  };
  imapStatus: Awaited<ReturnType<ImapCircuitBreakerListener["getStatus"]>>;
}

/**
 * High-Level S4 + S5 Outreach Orchestration Service
 * Unifies:
 *  - Three-scenario Anti-AI multi-language copy engine (EN/DE/FR/ES/AR/JA)
 *  - Product PDF auto-attachment matching & WhatsApp wa.me generator
 *  - Anti-spam throttled timezone send queue & 4-gate preflight guard
 *  - D0/D3/D7/D14 angle-shifted multi-step sequence scheduler
 *  - IMAP periodic listener + 3-key cascade matcher + atomic circuit breaker + AI intent classifier
 */
export class OutreachService {
  readonly copyEngine: OutreachCopyEngine;
  readonly sendQueue: OutreachSendQueue;
  readonly sequences: SequenceScheduler;
  readonly imap: ImapCircuitBreakerListener;

  constructor(
    private readonly runtime: FtaRuntime,
    options: OutreachServiceOptions = {},
  ) {
    this.copyEngine = new OutreachCopyEngine(runtime, options.llmCaller);
    this.sendQueue = new OutreachSendQueue(runtime, options);
    this.sequences = new SequenceScheduler(runtime, this.sendQueue, {
      llmCaller: options.llmCaller,
      nowFn: options.nowFn,
    });
    this.imap = new ImapCircuitBreakerListener(runtime, this.sendQueue, {
      imapClientFactory: options.imapClientFactory,
      llmCaller: options.llmCaller,
      replyPushOptions: options.replyPushOptions,
      nowFn: options.nowFn,
      defaultPollIntervalMs: options.defaultPollIntervalMs,
    });
  }

  async generateDraft(input: GenerateDraftInput): Promise<OutreachDraft> {
    const parsed = GenerateDraftInputSchema.parse(input);
    return this.copyEngine.generateDraft(parsed);
  }

  async updateDraft(draftId: string, patch: UpdateDraftInput): Promise<OutreachDraft> {
    const parsed = UpdateDraftInputSchema.parse(patch);
    return this.copyEngine.updateDraft(draftId, parsed);
  }

  async listDrafts(filter?: {
    rootDomain?: string;
    scenario?: OutreachScenario;
    status?: OutreachDraft["status"];
  }): Promise<OutreachDraft[]> {
    return this.copyEngine.listAllDrafts(filter);
  }

  async enqueueDrafts(input: EnqueueDraftsInput): Promise<{
    enqueued: Array<{ draftId: string; rootDomain: string; job: OutreachQueueJob; preflight: PreflightCheckResult }>;
    rejected: Array<{ draftId: string; rootDomain: string; error: string; preflight?: PreflightCheckResult }>;
    dispatchReport?: Awaited<ReturnType<OutreachSendQueue["processDueJobs"]>>;
  }> {
    const parsed = EnqueueDraftsInputSchema.parse(input);
    const enqueued: Array<{
      draftId: string;
      rootDomain: string;
      job: OutreachQueueJob;
      preflight: PreflightCheckResult;
    }> = [];
    const rejected: Array<{
      draftId: string;
      rootDomain: string;
      error: string;
      preflight?: PreflightCheckResult;
    }> = [];

    for (const item of parsed.items) {
      const draft = await this.copyEngine.getDraft(item.rootDomain, item.draftId);
      if (!draft) {
        rejected.push({
          draftId: item.draftId,
          rootDomain: item.rootDomain,
          error: `Draft "${item.draftId}" not found for ${item.rootDomain}.`,
        });
        continue;
      }

      const res = await this.sendQueue.enqueueDraft({
        draft,
        senderAccountId: item.senderAccountId,
        manualApproved: item.manualApproved ?? draft.emailGate.manualApproved,
        manualApprovedBy: item.manualApprovedBy ?? draft.emailGate.manualApprovedBy,
        skipMxLiveCheck: parsed.skipMxLiveCheck,
      });

      if (!res.ok || !res.job) {
        rejected.push({
          draftId: item.draftId,
          rootDomain: item.rootDomain,
          error: res.error ?? "Failed to enqueue draft.",
          preflight: res.preflight,
        });
        continue;
      }

      // Mark draft approved_queued
      await this.copyEngine.saveDraft({
        ...draft,
        status: "approved_queued",
        queueJobId: res.job.id,
        emailGate: {
          ...draft.emailGate,
          manualApproved: res.job.manualApproved,
          manualApprovedBy: res.job.manualApprovedBy,
          manualApprovedAt: res.job.manualApproved
            ? draft.emailGate.manualApprovedAt ?? new Date().toISOString()
            : undefined,
        },
      });

      enqueued.push({
        draftId: item.draftId,
        rootDomain: item.rootDomain,
        job: res.job,
        preflight: res.preflight,
      });
    }

    let dispatchReport: Awaited<ReturnType<OutreachSendQueue["processDueJobs"]>> | undefined;
    if (parsed.sendNow && enqueued.length > 0) {
      dispatchReport = await this.sendQueue.processDueJobs({
        forceSendNow: true,
        dryRun: parsed.dryRun,
        skipMxLiveCheck: parsed.skipMxLiveCheck,
      });

      // Sync draft statuses for immediately dispatched jobs
      for (const job of dispatchReport.results) {
        const draft = await this.copyEngine.getDraft(job.rootDomain, job.draftId);
        if (draft) {
          await this.copyEngine.saveDraft({
            ...draft,
            status: job.status === "sent" ? "sent" : job.status === "failed" || job.status === "blocked" ? "failed" : draft.status,
          });
        }
      }
    }

    return { enqueued, rejected, dispatchReport };
  }

  async processQueue(options?: Parameters<OutreachSendQueue["processDueJobs"]>[0]) {
    const report = await this.sendQueue.processDueJobs(options);
    for (const job of report.results) {
      const draft = await this.copyEngine.getDraft(job.rootDomain, job.draftId);
      if (draft) {
        const nextStatus =
          job.status === "sent"
            ? "sent"
            : job.status === "failed" || job.status === "blocked"
              ? "failed"
              : draft.status;
        if (nextStatus !== draft.status) {
          await this.copyEngine.saveDraft({ ...draft, status: nextStatus });
        }
      }
    }
    return report;
  }

  async generateWhatsappQuickLink(params: {
    scenario: OutreachScenario;
    language: OutreachLanguage;
    contactName: string;
    buyerCompany: string;
    supplierName: string;
    senderName: string;
    factSnippet: string;
    valueHook: string;
    expoName?: string;
    rawPhone?: string;
    countryCode?: string;
    customMessage?: string;
  }) {
    const message = params.customMessage?.trim()
      ? params.customMessage.trim().slice(0, 260)
      : buildConversationalWhatsappScript(params);
    const link = buildWaMeLink({
      rawPhone: params.rawPhone,
      countryCode: params.countryCode,
      message,
    });
    return {
      message,
      charCount: message.length,
      e164Digits: link.e164Digits,
      whatsappLink: link.url,
      phoneMissing: link.phoneMissing,
    };
  }

  // ==================== S5 Multi-Step Sequences, IMAP & Unified Inbox ====================

  async listSequences(filter?: Parameters<SequenceScheduler["listSequences"]>[0]) {
    return this.sequences.listSequences(filter);
  }

  async tickDueSequences(options?: Parameters<SequenceScheduler["tickDueSequences"]>[0]) {
    return this.sequences.tickDueSequences(options);
  }

  async previewFollowUpStep(rootDomain: string, stepKey: FollowUpStepKey, useLlm?: boolean) {
    return this.sequences.generateFollowUpStep({ rootDomain, stepKey, useLlm });
  }

  async pollImap(options?: Parameters<ImapCircuitBreakerListener["pollAllAccounts"]>[0]) {
    return this.imap.pollAllAccounts(options);
  }

  async ingestInboundMail(
    rawOrStructured: Parameters<ImapCircuitBreakerListener["processInboundMessage"]>[0],
    options?: Parameters<ImapCircuitBreakerListener["processInboundMessage"]>[1],
  ) {
    return this.imap.processInboundMessage(rawOrStructured, options);
  }

  async listInbox(filter?: Parameters<ImapCircuitBreakerListener["listInboxItems"]>[0]) {
    return this.imap.listInboxItems(filter);
  }

  async getInboxItem(replyId: string) {
    return this.imap.getInboxItem(replyId);
  }

  async updateInboxItem(
    replyId: string,
    patch: Parameters<ImapCircuitBreakerListener["updateInboxItem"]>[1],
  ) {
    return this.imap.updateInboxItem(replyId, patch);
  }

  async listBounceAlerts(filter?: Parameters<ImapCircuitBreakerListener["listBounceAlerts"]>[0]) {
    return this.imap.listBounceAlerts(filter);
  }

  async switchBouncedContact(params: Parameters<ImapCircuitBreakerListener["switchBouncedContact"]>[0]) {
    return this.imap.switchBouncedContact(params);
  }

  async getBoardSnapshot(): Promise<OutreachBoardSnapshot> {
    const [quota, suppressions, drafts, jobs, accounts, bounceAlerts, inboxItems, imapStatus] = await Promise.all([
      this.sendQueue.getQuotaSummary(),
      this.sendQueue.suppression.list(false),
      this.copyEngine.listAllDrafts(),
      this.sendQueue.listJobs(),
      this.runtime.db.listAccounts(),
      this.imap.listBounceAlerts({ status: "pending_switch" }),
      this.imap.listInboxItems(),
      this.imap.getStatus(),
    ]);

    const inProgress: OutreachBoardSnapshot["columns"]["in_progress"] = [];
    const replied: OutreachBoardSnapshot["columns"]["replied_circuit_broken"] = [];

    for (const acct of accounts) {
      const seq = await this.runtime.db.getSequence(acct.rootDomain);
      if (!seq) continue;
      if (seq.status === "replied_circuit_broken") {
        replied.push({
          rootDomain: acct.rootDomain,
          companyName: acct.companyName,
          contactEmail: seq.contactEmail,
          replyIntent: seq.replyIntent,
          circuitBrokenAt: seq.circuitBrokenAt,
          updatedAt: seq.updatedAt,
        });
      } else if (seq.status === "in_progress") {
        inProgress.push({
          rootDomain: acct.rootDomain,
          companyName: acct.companyName,
          contactEmail: seq.contactEmail,
          status: seq.status,
          currentStepIndex: seq.currentStepIndex,
          timezone: seq.timezone,
          updatedAt: seq.updatedAt,
        });
      }
    }

    const s0Store = new S0FileStore(this.runtime.dataDir);
    const [s0Assets, coreAssets] = await Promise.all([
      s0Store.listAssets().catch(() => []),
      this.runtime.db.listCompanyAssets().catch(() => []),
    ]);

    const availablePdfAssets = [
      ...s0Assets.map((a) => ({
        assetId: a.id,
        filename: a.originalFileName,
        language: a.language,
        kind: a.category,
        sizeBytes: a.sizeBytes,
        skuTags: a.skuTags,
      })),
      ...coreAssets.map((a) => ({
        assetId: a.id,
        filename: a.filename,
        language: a.language,
        kind: a.kind,
        sizeBytes: a.sizeBytes,
        skuTags: a.skuTags,
      })),
    ];

    const byIntent: Record<string, number> = {};
    for (const item of inboxItems) {
      byIntent[item.intent] = (byIntent[item.intent] ?? 0) + 1;
    }

    return {
      quota,
      suppressionCount: suppressions.length,
      columns: {
        draft_review: drafts.filter((d) => d.status === "draft_review"),
        queued_throttled: jobs.filter((j) => j.status === "queued" || j.status === "sending"),
        in_progress: inProgress,
        replied_circuit_broken: replied,
      },
      drafts,
      jobs,
      availablePdfAssets,
      bounceAlerts,
      inboxSummary: {
        total: inboxItems.length,
        unread: inboxItems.filter((i) => i.status === "unread").length,
        byIntent,
        recent: inboxItems.slice(0, 12),
      },
      imapStatus,
    };
  }
}
