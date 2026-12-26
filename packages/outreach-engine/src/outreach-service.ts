import type { FtaRuntime } from "@fta/core";
import { S0FileStore } from "@fta/s0-playbook";
import {
  EnqueueDraftsInputSchema,
  GenerateDraftInputSchema,
  UpdateDraftInputSchema,
  type EnqueueDraftsInput,
  type GenerateDraftInput,
  type OutreachDraft,
  type OutreachLanguage,
  type OutreachQueueJob,
  type OutreachScenario,
  type PreflightCheckResult,
  type UpdateDraftInput,
} from "./schemas.js";
import { OutreachCopyEngine, type OutreachLlmCaller } from "./copy-engine.js";
import {
  OutreachSendQueue,
  type OutreachQueueOptions,
  type SenderQuotaSummary,
} from "./send-queue.js";
import {
  buildConversationalWhatsappScript,
  buildWaMeLink,
} from "./whatsapp.js";

export interface OutreachServiceOptions extends OutreachQueueOptions {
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
}

/**
 * High-Level S4 Outreach Orchestration Service
 * Unifies:
 *  - Three-scenario Anti-AI multi-language copy engine (EN/DE/FR/ES/AR/JA)
 *  - Product PDF auto-attachment matching
 *  - WhatsApp conversational script + wa.me link generation
 *  - Anti-spam throttled timezone send queue & 4-gate preflight guard
 */
export class OutreachService {
  readonly copyEngine: OutreachCopyEngine;
  readonly sendQueue: OutreachSendQueue;

  constructor(
    private readonly runtime: FtaRuntime,
    options: OutreachServiceOptions = {},
  ) {
    this.copyEngine = new OutreachCopyEngine(runtime, options.llmCaller);
    this.sendQueue = new OutreachSendQueue(runtime, options);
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

  async getBoardSnapshot(): Promise<OutreachBoardSnapshot> {
    const [quota, suppressions, drafts, jobs, accounts] = await Promise.all([
      this.sendQueue.getQuotaSummary(),
      this.sendQueue.suppression.list(false),
      this.copyEngine.listAllDrafts(),
      this.sendQueue.listJobs(),
      this.runtime.db.listAccounts(),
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
    };
  }
}
