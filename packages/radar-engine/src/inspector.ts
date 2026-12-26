import fs from "node:fs/promises";
import path from "node:path";
import {
  RadarAlertRecordSchema,
  RadarAlertSignalItemSchema,
  RadarRunSummarySchema,
  RadarSchedulerStatusSchema,
  RadarSeveritySchema,
  RadarSnapshotSchema,
  RadarWatchlistItemSchema,
  normalizeRootDomain,
  type RadarAlertRecord,
  type RadarAlertSignalItem,
  type RadarDraftRecord,
  type RadarRunSummary,
  type RadarSchedulerStatus,
  type RadarSeverity,
  type RadarSnapshot,
  type RadarSourceKind,
  type RadarWatchlistItem,
} from "@fta/shared";
import {
  AsyncKeyLock,
  appendJsonl,
  ensureDir,
  pathExists,
  type FtaRuntime,
} from "@fta/core";
import { AgentLifecycleEventBus } from "@fta/hunter-engine";
import { CooldownLedger } from "./cooldown-ledger.js";
import {
  buildDefaultSearchSpecs,
  executePublicSignalSearch,
  formatExternalHitsAsMarkdown,
  type ExternalSignalSearchExecutor,
} from "./external-signals.js";
import { computeChunkDiff, normalizeForRadarDiff } from "./normalizer.js";
import {
  adjudicateSemanticDiff,
  draftRadarOutreachEmail,
  type HistoricalCompanyContext,
} from "./signal-detector.js";
import {
  getSignalLabelZh,
  pushRadarAlertCards,
  type ResolvedWebhookTarget,
} from "./webhook-pusher.js";
import {
  RadarWatchlistService,
  isWatchlistItemDue,
  newRadarId,
} from "./watchlist-service.js";

const SEVERITY_RANK: Record<RadarSeverity, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export interface RadarInspectionOptions {
  trigger?: "manual" | "scheduled" | "api";
  /** Inspect only specific root domains; omit to inspect all active targets */
  domains?: string[];
  /** Only inspect items whose cadence window is due (used by scheduler) */
  dueOnly?: boolean;
  /** Whether to also run external news/hiring/executive public search signals */
  includeSearchSignals?: boolean;
  /** Whether to invoke configured fast LLM (false forces deterministic offline adjudicator) */
  useLlm?: boolean;
  /** Dry-run webhook push (renders card & verifies routing without sending external HTTP) */
  dryRunWebhook?: boolean;
  /** Skip webhook pushing completely */
  skipWebhookPush?: boolean;
  /** Bypass 14-day cooldown (for demos / forced re-alert) */
  bypassCooldown?: boolean;
  /** Base URL for Deep-Link buttons in Feishu/WeCom cards */
  appBaseUrl?: string;
  /** Optional explicit webhook targets (useful for testing or ad-hoc delivery) */
  explicitWebhooks?: ResolvedWebhookTarget[];
  /** Optional custom retry delays for webhook delivery */
  webhookRetryDelaysMs?: number[];
  /** Optional custom HTTP fetcher for deterministic tests */
  fetchFn?: typeof fetch;
  /** Optional custom external search executor for deterministic tests */
  searchExecutor?: ExternalSignalSearchExecutor;
  /** Optional simulated page HTML/Markdown overrides keyed by watchUrl (for live demos/tests) */
  simulatedContentByUrl?: Record<string, string>;
  /** Concurrency limit across watchlist targets */
  concurrency?: number;
  signal?: AbortSignal;
}

export interface RadarInspectionResult {
  run: RadarRunSummary;
  alerts: RadarAlertRecord[];
  drafts: RadarDraftRecord[];
  snapshots: RadarSnapshot[];
}

export interface RadarOrchestratorOptions {
  cooldownDays?: number;
  fetchFn?: typeof fetch;
  searchExecutor?: ExternalSignalSearchExecutor;
  appBaseUrl?: string;
}

/**
 * Scenario 3 Core Orchestrator — A5 Pi Radar Agent (VDGS9D6Q §3)
 * - Manages Watchlist of A/B buyers + key competitors
 * - Executes dual-layer denoising: L1 deterministic normalizer + SHA-256 short-circuit ($0, 0% FP)
 *   and L2 block-diff semantic adjudicator
 * - Detects 7+ signal types across watched URLs AND external news/hiring/executive search
 * - Enforces 14-day cooldown dedup ledger + max 1 aggregated card per company per run
 * - Auto-drafts grounded "今日切入开发信" combining historical expo notes + S0 company profile
 * - Pushes Feishu Interactive Card 2.0 (HMAC-SHA256) & WeCom Markdown cards with retry backoff
 * - Emits A5 7-state lifecycle updates + global SSE `radar.alert` events
 */
export class RadarOrchestrator {
  readonly watchlist: RadarWatchlistService;
  readonly cooldown: CooldownLedger;
  readonly lifecycle: AgentLifecycleEventBus;
  readonly scheduler: RadarScheduler;
  private readonly inspectLock = new AsyncKeyLock();

  constructor(
    readonly runtime: FtaRuntime,
    private readonly options: RadarOrchestratorOptions = {},
  ) {
    this.watchlist = new RadarWatchlistService(runtime);
    this.cooldown = new CooldownLedger(runtime.dataDir, options.cooldownDays ?? 14);
    this.lifecycle = new AgentLifecycleEventBus(runtime.dataDir, runtime.eventBus);
    this.scheduler = new RadarScheduler(this);
  }

  /**
   * One-click immediate or scheduled Watchlist inspection.
   */
  async runInspection(opts: RadarInspectionOptions = {}): Promise<RadarInspectionResult> {
    await this.runtime.ensureInitialized();
    const startedAtMs = Date.now();
    const runId = newRadarId("rad");
    const trigger = opts.trigger ?? "manual";

    await this.lifecycle.ensureRunDirs(runId);

    const allWatchlist = await this.runtime.db.listWatchlist();
    let targets = allWatchlist.filter((item) => item.active);

    if (opts.domains && opts.domains.length > 0) {
      const domainSet = new Set(
        opts.domains.map((d) => normalizeRootDomain(d) ?? d.trim().toLowerCase()),
      );
      targets = allWatchlist.filter((item) => domainSet.has(item.rootDomain));
    } else if (opts.dueOnly) {
      targets = targets.filter((item) => isWatchlistItemDue(item, startedAtMs));
    }

    const summary: RadarRunSummary = RadarRunSummarySchema.parse({
      runId,
      trigger,
      status: "running",
      totalTargets: targets.length,
      startedAt: new Date(startedAtMs).toISOString(),
    });
    await this.watchlist.saveRun(summary);

    await this.lifecycle.updateAgentState(runId, "A5", {
      state: "thinking",
      stepIndex: 1,
      maxSteps: 6,
      actionSummary: `启动 A5 大客户与同行监控雷达巡检 (${targets.length} 家目标)`,
    });
    await this.lifecycle.recordAgentStep(runId, {
      agentId: "A5",
      state: "thinking",
      thoughtSummary: `开始 ${trigger} 巡检，共 ${targets.length} 个监控目标（买家 + 重点同行）`,
    });

    const alerts: RadarAlertRecord[] = [];
    const drafts: RadarDraftRecord[] = [];
    const snapshots: RadarSnapshot[] = [];

    const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 8));

    try {
      await runWithConcurrency(targets, concurrency, async (target) => {
        if (opts.signal?.aborted) return;
        const targetOutcome = await this.inspectSingleTarget(runId, target, opts);
        snapshots.push(...targetOutcome.snapshots);
        summary.totalSourcesChecked += targetOutcome.sourcesChecked;
        summary.baselineCapturedCount += targetOutcome.baselineCaptured;
        summary.l1HashShortCircuitedCount += targetOutcome.l1ShortCircuited;
        summary.l2NoiseFilteredCount += targetOutcome.l2NoiseFiltered;
        summary.cooldownSuppressedCount += targetOutcome.cooldownSuppressed;
        summary.signalsDetectedCount += targetOutcome.signalsDetected;
        summary.failedSourcesCount += targetOutcome.failedSources;
        summary.llmCallsCount += targetOutcome.llmCalls;
        summary.totalCostUsd = Number((summary.totalCostUsd + targetOutcome.costUsd).toFixed(5));
        summary.errors.push(...targetOutcome.errors);

        if (targetOutcome.alert) {
          alerts.push(targetOutcome.alert);
          summary.alertsGeneratedCount += 1;
          summary.alertIds.push(targetOutcome.alert.id);
          summary.cardsDeliveredCount += targetOutcome.alert.deliveries.filter((d) => d.ok).length;
        }
        if (targetOutcome.draft) {
          drafts.push(targetOutcome.draft);
        }
      });

      summary.status = "completed";
      summary.completedAt = new Date().toISOString();
      summary.durationMs = Date.now() - startedAtMs;
      await this.watchlist.saveRun(summary);

      await this.lifecycle.updateAgentState(runId, "A5", {
        state: "completed",
        activeDomain: null,
        stepIndex: 6,
        currentTool: null,
        actionSummary: `巡检完成：${summary.totalSourcesChecked} 源 · L1短路 ${summary.l1HashShortCircuitedCount} · 去噪 ${summary.l2NoiseFilteredCount} · 告警 ${summary.alertsGeneratedCount}`,
        elapsedMs: summary.durationMs,
        costUsdDelta: summary.totalCostUsd,
      });

      return { run: summary, alerts, drafts, snapshots };
    } catch (err) {
      summary.status = "failed";
      summary.completedAt = new Date().toISOString();
      summary.durationMs = Date.now() - startedAtMs;
      summary.errors.push({ rootDomain: "_run", error: (err as Error).message });
      await this.watchlist.saveRun(summary);

      await this.lifecycle.updateAgentState(runId, "A5", {
        state: "error",
        actionSummary: `巡检异常: ${(err as Error).message.slice(0, 120)}`,
        elapsedMs: summary.durationMs,
      });
      throw err;
    }
  }

  /**
   * Manually push or retry Feishu/WeCom webhook cards for an existing alert.
   */
  async pushAlertById(
    alertId: string,
    opts?: {
      channels?: Array<"feishu" | "wecom">;
      dryRun?: boolean;
      appBaseUrl?: string;
      explicitWebhooks?: ResolvedWebhookTarget[];
      retryDelaysMs?: number[];
      fetchFn?: typeof fetch;
    },
  ): Promise<{ alert: RadarAlertRecord; deliveries: RadarAlertRecord["deliveries"] } | null> {
    await this.runtime.ensureInitialized();
    const alert = await this.watchlist.getAlert(alertId);
    if (!alert) return null;

    const deliveries = await pushRadarAlertCards(alert, this.runtime.providers, {
      appBaseUrl: opts?.appBaseUrl ?? this.options.appBaseUrl,
      channels: opts?.channels,
      dryRun: opts?.dryRun,
      explicitTargets: opts?.explicitWebhooks,
      retryDelaysMs: opts?.retryDelaysMs,
      fetchFn: opts?.fetchFn ?? this.options.fetchFn,
    });

    const updated =
      (await this.watchlist.updateAlert(alertId, { appendDeliveries: deliveries })) ?? alert;

    return { alert: updated, deliveries };
  }

  // ==================== Per-Target Inspection Pipeline ====================

  private async inspectSingleTarget(
    runId: string,
    target: RadarWatchlistItem,
    opts: RadarInspectionOptions,
  ): Promise<{
    snapshots: RadarSnapshot[];
    alert: RadarAlertRecord | null;
    draft: RadarDraftRecord | null;
    sourcesChecked: number;
    baselineCaptured: number;
    l1ShortCircuited: number;
    l2NoiseFiltered: number;
    cooldownSuppressed: number;
    signalsDetected: number;
    failedSources: number;
    llmCalls: number;
    costUsd: number;
    errors: Array<{ rootDomain: string; url?: string; error: string }>;
  }> {
    return this.inspectLock.run(`radar-target:${target.rootDomain}`, async () => {
      const result = {
        snapshots: [] as RadarSnapshot[],
        alert: null as RadarAlertRecord | null,
        draft: null as RadarDraftRecord | null,
        sourcesChecked: 0,
        baselineCaptured: 0,
        l1ShortCircuited: 0,
        l2NoiseFiltered: 0,
        cooldownSuppressed: 0,
        signalsDetected: 0,
        failedSources: 0,
        llmCalls: 0,
        costUsd: 0,
        errors: [] as Array<{ rootDomain: string; url?: string; error: string }>,
      };

      const history = await this.loadHistoricalContext(target.rootDomain);
      const prevSnapshots = await this.runtime.db.listRadarSnapshots(target.rootDomain);
      const latestByUrl = new Map<string, RadarSnapshot>();
      for (const snap of prevSnapshots) {
        if (!latestByUrl.has(snap.watchUrl)) {
          latestByUrl.set(snap.watchUrl, snap);
        }
      }

      const detectedSignals: Array<{
        snapshot: RadarSnapshot;
        item: RadarAlertSignalItem;
        suggestedOutreachAngle?: string;
        sourceArticleUrl: string;
      }> = [];

      await this.lifecycle.updateAgentState(runId, "A5", {
        state: "calling_tool",
        activeDomain: target.rootDomain,
        stepIndex: 2,
        currentTool: "tiny_fetch",
        actionSummary: `巡检 ${target.companyName} (${target.watchUrls.length} 个网页源)`,
      });

      // 1. Inspect watched website URLs
      for (const watchUrl of target.watchUrls) {
        if (opts.signal?.aborted) break;
        result.sourcesChecked += 1;

        const fetched = await this.fetchWatchUrlContent(watchUrl, opts);
        if (!fetched.ok) {
          result.failedSources += 1;
          result.errors.push({
            rootDomain: target.rootDomain,
            url: watchUrl,
            error: fetched.error ?? "Fetch failed",
          });
          continue;
        }

        const evalOutcome = await this.evaluateContentSource({
          runId,
          target,
          watchUrl,
          sourceArticleUrl: watchUrl,
          sourceKind: "website",
          rawContent: fetched.content,
          prevSnapshot: latestByUrl.get(watchUrl) ?? null,
          history,
          opts,
        });

        result.snapshots.push(evalOutcome.snapshot);
        if (evalOutcome.isBaseline) result.baselineCaptured += 1;
        if (evalOutcome.l1ShortCircuited) result.l1ShortCircuited += 1;
        if (evalOutcome.l2NoiseFiltered) result.l2NoiseFiltered += 1;
        if (evalOutcome.cooldownSuppressed) result.cooldownSuppressed += 1;
        if (evalOutcome.usedLlm) result.llmCalls += 1;
        result.costUsd += evalOutcome.costUsd;

        if (evalOutcome.signalItem) {
          result.signalsDetected += 1;
          detectedSignals.push({
            snapshot: evalOutcome.snapshot,
            item: evalOutcome.signalItem,
            suggestedOutreachAngle: evalOutcome.suggestedOutreachAngle,
            sourceArticleUrl: watchUrl,
          });
        }
      }

      // 2. Inspect external news / hiring / executive / competitor search signals
      const shouldSearch =
        opts.includeSearchSignals !== undefined
          ? opts.includeSearchSignals
          : target.enableSearchSignals && Boolean(opts.searchExecutor || this.options.searchExecutor);

      if (shouldSearch && !opts.signal?.aborted) {
        const searchSpecs = buildDefaultSearchSpecs(target);
        const executor = opts.searchExecutor ?? this.options.searchExecutor;

        for (const spec of searchSpecs) {
          if (opts.signal?.aborted) break;
          result.sourcesChecked += 1;

          try {
            const hits = executor
              ? await executor({
                  query: spec.query,
                  sourceKind: spec.sourceKind,
                  rootDomain: target.rootDomain,
                  companyName: target.companyName,
                  signal: opts.signal,
                })
              : await executePublicSignalSearch({
                  providers: this.runtime.providers,
                  query: spec.query,
                  fetchFn: opts.fetchFn ?? this.options.fetchFn,
                  signal: opts.signal,
                });

            if (hits.length === 0) {
              // Treat empty search hit as unchanged (0% FP)
              result.l1ShortCircuited += 1;
              continue;
            }

            const formatted = formatExternalHitsAsMarkdown(spec, hits);
            const evalOutcome = await this.evaluateContentSource({
              runId,
              target,
              watchUrl: spec.syntheticUrl,
              sourceArticleUrl: formatted.primaryArticleUrl,
              sourceKind: spec.sourceKind,
              rawContent: formatted.markdown,
              prevSnapshot: latestByUrl.get(spec.syntheticUrl) ?? null,
              history,
              opts,
              // External news/hiring/executive search hits on first sighting can trigger directly if a high-signal match is present
              allowBaselineSignal: true,
            });

            result.snapshots.push(evalOutcome.snapshot);
            if (evalOutcome.isBaseline) result.baselineCaptured += 1;
            if (evalOutcome.l1ShortCircuited) result.l1ShortCircuited += 1;
            if (evalOutcome.l2NoiseFiltered) result.l2NoiseFiltered += 1;
            if (evalOutcome.cooldownSuppressed) result.cooldownSuppressed += 1;
            if (evalOutcome.usedLlm) result.llmCalls += 1;
            result.costUsd += evalOutcome.costUsd;

            if (evalOutcome.signalItem) {
              result.signalsDetected += 1;
              detectedSignals.push({
                snapshot: evalOutcome.snapshot,
                item: evalOutcome.signalItem,
                suggestedOutreachAngle: evalOutcome.suggestedOutreachAngle,
                sourceArticleUrl: formatted.primaryArticleUrl,
              });
            }
          } catch (err) {
            result.failedSources += 1;
            result.errors.push({
              rootDomain: target.rootDomain,
              url: spec.syntheticUrl,
              error: (err as Error).message,
            });
          }
        }
      }

      // 3. Company-level aggregation: max 1 alert card per company per inspection run (VDGS9D6Q §3.1)
      const nowIso = new Date().toISOString();
      if (detectedSignals.length > 0) {
        detectedSignals.sort(
          (a, b) => SEVERITY_RANK[b.item.severity] - SEVERITY_RANK[a.item.severity],
        );
        const primary = detectedSignals[0]!;
        const alertId = newRadarId("ral");
        const countryCode = target.countryCode ?? history.account?.countryCode ?? "UNKNOWN";
        const accountGrade = target.accountGrade ?? history.account?.grade;

        await this.lifecycle.updateAgentState(runId, "A5", {
          state: "streaming_output",
          activeDomain: target.rootDomain,
          stepIndex: 4,
          currentTool: "draft_outreach",
          actionSummary: `命中 ${getSignalLabelZh(primary.item.signalType)}，正在结合历史备注草拟今日切入信`,
        });

        const draftOut = await draftRadarOutreachEmail({
          providers: this.runtime.providers,
          alertId,
          rootDomain: target.rootDomain,
          companyName: target.companyName,
          targetType: target.targetType,
          countryCode,
          signalType: primary.item.signalType,
          severity: primary.item.severity,
          sourceUrl: primary.sourceArticleUrl,
          diffSummary: primary.item.diffSummary,
          afterExcerpt: primary.item.afterExcerpt,
          suggestedOutreachAngle: primary.suggestedOutreachAngle,
          history,
          useLlm: opts.useLlm,
          signal: opts.signal,
        });
        if (draftOut.costUsd > 0) {
          result.llmCalls += 1;
          result.costUsd += draftOut.costUsd;
        }
        const savedDraft = await this.watchlist.saveDraft(draftOut.draft);
        result.draft = savedDraft;

        const historicalContext = history.expoNotes.slice(0, 2).join("；");
        const headline = `[${primary.item.severity === "high" ? "红标商机" : "橙标动态"} · ${getSignalLabelZh(primary.item.signalType)}] ${target.companyName}`;

        let alert = RadarAlertRecordSchema.parse({
          id: alertId,
          runId,
          rootDomain: target.rootDomain,
          companyName: target.companyName,
          targetType: target.targetType,
          accountGrade,
          countryCode,
          primarySignalType: primary.item.signalType,
          severity: primary.item.severity,
          headline,
          diffSummary: primary.item.diffSummary,
          beforeExcerpt: primary.item.beforeExcerpt,
          afterExcerpt: primary.item.afterExcerpt,
          historicalContext,
          sourceUrl: primary.sourceArticleUrl,
          signals: detectedSignals.map((d) => d.item),
          suggestedOutreachAngle: primary.suggestedOutreachAngle ?? "",
          draftId: savedDraft.id,
          draftSubject: savedDraft.subject,
          draftPreview: savedDraft.hookPreview,
          reviewDeepLink: savedDraft.deepLinkPath,
          status: "unread",
          deliveries: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        // Push Feishu / WeCom alert cards
        let deliveries: RadarAlertRecord["deliveries"] = [];
        if (!opts.skipWebhookPush) {
          await this.lifecycle.updateAgentState(runId, "A5", {
            state: "calling_tool",
            activeDomain: target.rootDomain,
            stepIndex: 5,
            currentTool: "push_card",
            actionSummary: `推送飞书/企微告警卡片 (${target.companyName})`,
          });
          deliveries = await pushRadarAlertCards(alert, this.runtime.providers, {
            appBaseUrl: opts.appBaseUrl ?? this.options.appBaseUrl,
            dryRun: opts.dryRunWebhook,
            explicitTargets: opts.explicitWebhooks,
            retryDelaysMs: opts.webhookRetryDelaysMs,
            fetchFn: opts.fetchFn ?? this.options.fetchFn,
          });
          alert = RadarAlertRecordSchema.parse({ ...alert, deliveries, updatedAt: new Date().toISOString() });
        }

        await this.watchlist.saveAlert(alert);
        result.alert = alert;

        // Record 14-day cooldown entries for every signal included in the alert
        const feishuOkAt = deliveries.find((d) => d.channel === "feishu" && d.ok)?.deliveredAt;
        const wecomOkAt = deliveries.find((d) => d.channel === "wecom" && d.ok)?.deliveredAt;

        for (const sig of detectedSignals) {
          if (sig.item.dedupKey) {
            await this.cooldown.record({
              dedupKey: sig.item.dedupKey,
              rootDomain: target.rootDomain,
              signalType: sig.item.signalType,
              normalizedEntity: sig.item.normalizedEntity || "signal",
              alertId: alert.id,
            });
          }
          // Backfill alertId, draftId & notification timestamps onto persisted snapshot
          const updatedSnap = RadarSnapshotSchema.parse({
            ...sig.snapshot,
            alertId: alert.id,
            draftId: savedDraft.id,
            feishuNotifiedAt: feishuOkAt ?? sig.snapshot.feishuNotifiedAt,
            wecomNotifiedAt: wecomOkAt ?? sig.snapshot.wecomNotifiedAt,
          });
          await this.runtime.db.saveRadarSnapshot(updatedSnap);
        }

        // Append unified timeline event to data/companies/<domain>/timeline.jsonl
        await this.appendCompanyRadarTimeline(target.rootDomain, alert);

        // Broadcast global SSE radar.alert event for real-time UI updates
        this.runtime.eventBus.publish({
          type: "radar.alert",
          topic: "radar",
          taskId: runId,
          rootDomain: target.rootDomain,
          agentId: "A5",
          data: {
            alertId: alert.id,
            companyName: alert.companyName,
            signalType: alert.primarySignalType,
            severity: alert.severity,
            diffSummary: alert.diffSummary,
            draftId: alert.draftId,
            reviewDeepLink: alert.reviewDeepLink,
            deliveriesCount: deliveries.filter((d) => d.ok).length,
          },
        });

        await this.lifecycle.recordAgentStep(runId, {
          agentId: "A5",
          state: "streaming_output",
          domain: target.rootDomain,
          thoughtSummary: `触发 ${getSignalLabelZh(alert.primarySignalType)}，生成草稿 ${savedDraft.id} 并推送 ${deliveries.filter((d) => d.ok).length} 个群卡片`,
          toolName: "push_card",
          toolResultBrief: alert.diffSummary.slice(0, 200),
          writtenFiles: [
            `radar/drafts/${savedDraft.id}.json`,
            `radar/alerts.jsonl`,
          ],
        });
      }

      // 4. Update watchlist item's lastCheckedAt / nextCheckAt / lastSignalAt
      const nextCheckAt = new Date(Date.now() + target.cadenceHours * 60 * 60 * 1000).toISOString();
      await this.runtime.db.upsertWatchlistItem(
        RadarWatchlistItemSchema.parse({
          ...target,
          lastCheckedAt: nowIso,
          nextCheckAt,
          lastSignalAt: result.alert ? nowIso : target.lastSignalAt,
          lastSignalType: result.alert ? result.alert.primarySignalType : target.lastSignalType,
          updatedAt: nowIso,
        }),
      );

      return result;
    });
  }

  private async evaluateContentSource(params: {
    runId: string;
    target: RadarWatchlistItem;
    watchUrl: string;
    sourceArticleUrl: string;
    sourceKind: RadarSourceKind;
    rawContent: string;
    prevSnapshot: RadarSnapshot | null;
    history: HistoricalCompanyContext;
    opts: RadarInspectionOptions;
    allowBaselineSignal?: boolean;
  }): Promise<{
    snapshot: RadarSnapshot;
    isBaseline: boolean;
    l1ShortCircuited: boolean;
    l2NoiseFiltered: boolean;
    cooldownSuppressed: boolean;
    usedLlm: boolean;
    costUsd: number;
    signalItem: RadarAlertSignalItem | null;
    suggestedOutreachAngle?: string;
  }> {
    const capturedAt = new Date().toISOString();
    const snapId = newRadarId("snap");

    // Step L1: Deterministic content normalization & SHA-256 hash
    const normalized = normalizeForRadarDiff(params.rawContent, params.watchUrl);

    // Case A: L1 Hash Short-Circuit — identical normalized SHA-256 => $0 LLM cost, 0% FP!
    if (params.prevSnapshot && params.prevSnapshot.contentSha256 === normalized.normalizedSha256) {
      const updatedPrev = RadarSnapshotSchema.parse({
        ...params.prevSnapshot,
        l1HashShortCircuited: true,
        changed: false,
        capturedAt,
      });
      await this.runtime.db.saveRadarSnapshot(updatedPrev);
      return {
        snapshot: updatedPrev,
        isBaseline: false,
        l1ShortCircuited: true,
        l2NoiseFiltered: false,
        cooldownSuppressed: false,
        usedLlm: false,
        costUsd: 0,
        signalItem: null,
      };
    }

    const markdownPath = await this.watchlist.saveNormalizedSnapshotMarkdown(
      params.target.rootDomain,
      snapId,
      normalized.normalizedText,
    );

    // Case B: First-time website baseline capture — store quietly without false alerting
    if (!params.prevSnapshot && !params.allowBaselineSignal) {
      const baselineSnap = RadarSnapshotSchema.parse({
        id: snapId,
        rootDomain: params.target.rootDomain,
        watchUrl: params.watchUrl,
        sourceKind: params.sourceKind,
        contentSha256: normalized.normalizedSha256,
        rawSha256: normalized.rawSha256,
        normalizedChars: normalized.normalizedChars,
        isBaseline: true,
        l1HashShortCircuited: false,
        changed: false,
        severity: "low",
        diffSummary: "首次建立官网正文基线快照",
        markdownPath,
        capturedAt,
      });
      await this.runtime.db.saveRadarSnapshot(baselineSnap);
      return {
        snapshot: baselineSnap,
        isBaseline: true,
        l1ShortCircuited: false,
        l2NoiseFiltered: false,
        cooldownSuppressed: false,
        usedLlm: false,
        costUsd: 0,
        signalItem: null,
      };
    }

    // Step L2: Block-Level Diff & Semantic Adjudication
    const prevNormalizedText = params.prevSnapshot
      ? await this.watchlist.readNormalizedSnapshotMarkdown(params.prevSnapshot.markdownPath)
      : "";
    const diff = computeChunkDiff(prevNormalizedText, normalized.normalizedText);

    const verdict = await adjudicateSemanticDiff({
      providers: this.runtime.providers,
      diff,
      rootDomain: params.target.rootDomain,
      companyName: params.target.companyName,
      targetType: params.target.targetType,
      sourceKind: params.sourceKind,
      watchUrl: params.sourceArticleUrl,
      history: params.history,
      useLlm: params.opts.useLlm,
      signal: params.opts.signal,
    });

    // Case C: L2 filtered as non-opportunity noise (wording polish, holiday notice, privacy policy)
    if (!verdict.changed || !verdict.signalType) {
      const quietSnap = RadarSnapshotSchema.parse({
        id: snapId,
        rootDomain: params.target.rootDomain,
        watchUrl: params.watchUrl,
        sourceKind: params.sourceKind,
        contentSha256: normalized.normalizedSha256,
        rawSha256: normalized.rawSha256,
        normalizedChars: normalized.normalizedChars,
        isBaseline: !params.prevSnapshot,
        l1HashShortCircuited: false,
        changed: false,
        noiseFilteredReason: verdict.noiseFilteredReason ?? "L2 语义去噪静音",
        severity: "low",
        diffSummary: verdict.diffSummary,
        beforeExcerpt: diff.beforeExcerpt || undefined,
        afterExcerpt: diff.afterExcerpt || undefined,
        addedChunks: diff.addedChunks.slice(0, 12),
        removedChunks: diff.removedChunks.slice(0, 12),
        markdownPath,
        capturedAt,
      });
      await this.runtime.db.saveRadarSnapshot(quietSnap);
      return {
        snapshot: quietSnap,
        isBaseline: !params.prevSnapshot,
        l1ShortCircuited: false,
        l2NoiseFiltered: true,
        cooldownSuppressed: false,
        usedLlm: verdict.usedLlm,
        costUsd: verdict.costUsd,
        signalItem: null,
      };
    }

    // Step 3: 14-Day Cooldown Deduplication Ledger
    const cooldownCheck = await this.cooldown.checkSignalCooldown(
      params.target.rootDomain,
      verdict.signalType,
      verdict.normalizedEntity ?? verdict.diffSummary,
    );
    const suppressed = !params.opts.bypassCooldown && cooldownCheck.suppressed;

    const signalSnap = RadarSnapshotSchema.parse({
      id: snapId,
      rootDomain: params.target.rootDomain,
      watchUrl: params.watchUrl,
      sourceKind: params.sourceKind,
      contentSha256: normalized.normalizedSha256,
      rawSha256: normalized.rawSha256,
      normalizedChars: normalized.normalizedChars,
      isBaseline: false,
      l1HashShortCircuited: false,
      changed: true,
      signalType: verdict.signalType,
      severity: RadarSeveritySchema.parse(verdict.severity),
      diffSummary: verdict.diffSummary,
      diffSummaryEn: verdict.diffSummaryEn,
      beforeExcerpt: diff.beforeExcerpt || undefined,
      afterExcerpt: diff.afterExcerpt || undefined,
      addedChunks: diff.addedChunks.slice(0, 15),
      removedChunks: diff.removedChunks.slice(0, 15),
      normalizedEntity: cooldownCheck.normalizedEntity,
      dedupKey: cooldownCheck.dedupKey,
      cooldownSuppressed: suppressed,
      suggestedOutreachAngle: verdict.suggestedOutreachAngle,
      markdownPath,
      capturedAt,
    });
    await this.runtime.db.saveRadarSnapshot(signalSnap);

    if (suppressed) {
      return {
        snapshot: signalSnap,
        isBaseline: false,
        l1ShortCircuited: false,
        l2NoiseFiltered: false,
        cooldownSuppressed: true,
        usedLlm: verdict.usedLlm,
        costUsd: verdict.costUsd,
        signalItem: null,
      };
    }

    const signalItem = RadarAlertSignalItemSchema.parse({
      snapshotId: signalSnap.id,
      watchUrl: params.sourceArticleUrl,
      sourceKind: params.sourceKind,
      signalType: verdict.signalType,
      severity: verdict.severity,
      diffSummary: verdict.diffSummary,
      diffSummaryEn: verdict.diffSummaryEn,
      beforeExcerpt: diff.beforeExcerpt || undefined,
      afterExcerpt: diff.afterExcerpt || undefined,
      normalizedEntity: cooldownCheck.normalizedEntity,
      dedupKey: cooldownCheck.dedupKey,
    });

    return {
      snapshot: signalSnap,
      isBaseline: false,
      l1ShortCircuited: false,
      l2NoiseFiltered: false,
      cooldownSuppressed: false,
      usedLlm: verdict.usedLlm,
      costUsd: verdict.costUsd,
      signalItem,
      suggestedOutreachAngle: verdict.suggestedOutreachAngle,
    };
  }

  private async fetchWatchUrlContent(
    watchUrl: string,
    opts: RadarInspectionOptions,
  ): Promise<{ ok: boolean; content: string; error?: string }> {
    if (opts.simulatedContentByUrl && watchUrl in opts.simulatedContentByUrl) {
      return { ok: true, content: opts.simulatedContentByUrl[watchUrl] ?? "" };
    }

    const fetchImpl = opts.fetchFn ?? this.options.fetchFn ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const onParent = () => controller.abort();
    opts.signal?.addEventListener("abort", onParent, { once: true });

    try {
      const res = await fetchImpl(watchUrl, {
        headers: {
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          accept: "text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,*/*;q=0.8",
        },
        redirect: "follow",
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, content: "", error: `HTTP ${res.status} on ${watchUrl}` };
      }
      const text = await res.text();
      return { ok: true, content: text };
    } catch (err) {
      return { ok: false, content: "", error: (err as Error).message || String(err) };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onParent);
    }
  }

  private async loadHistoricalContext(rootDomain: string): Promise<HistoricalCompanyContext> {
    const [account, evidenceFile, ourCompany, ourAssets] = await Promise.all([
      this.runtime.db.getAccount(rootDomain),
      this.runtime.db.getEvidence(rootDomain),
      this.runtime.db.getCompanyProfile(),
      this.runtime.db.listCompanyAssets(),
    ]);

    const expoNotes: string[] = [];
    const expoDir = path.join(this.runtime.dataDir, "companies", rootDomain, "expo");
    if (await pathExists(expoDir)) {
      const files = (await fs.readdir(expoDir)).filter((f) => f.endsWith(".json"));
      for (const f of files.slice(0, 8)) {
        try {
          const raw = JSON.parse(await fs.readFile(path.join(expoDir, f), "utf8")) as Record<
            string,
            unknown
          >;
          const note =
            (typeof raw.note === "string" && raw.note.trim()) ||
            (typeof raw.boothNotes === "string" && raw.boothNotes.trim()) ||
            (typeof raw.voiceNoteTranscript === "string" && raw.voiceNoteTranscript.trim()) ||
            "";
          if (note) {
            const prefix =
              typeof raw.expoName === "string" && raw.expoName.trim() ? `${raw.expoName}：` : "";
            expoNotes.push(`${prefix}${note}`);
          }
        } catch {
          // ignore malformed expo file
        }
      }
    }

    // Include Watchlist item's own notes if present
    const wlItem = await this.runtime.db.getWatchlistItem(rootDomain);
    if (wlItem?.notes?.trim()) {
      expoNotes.push(wlItem.notes.trim());
    }

    const evidenceSnippets = evidenceFile.items.slice(0, 5).map((e) => e.excerpt);

    return {
      account,
      expoNotes: Array.from(new Set(expoNotes)),
      evidenceSnippets,
      ourCompany,
      ourAssets,
    };
  }

  private async appendCompanyRadarTimeline(
    rootDomain: string,
    alert: RadarAlertRecord,
  ): Promise<void> {
    const companyDir = path.join(this.runtime.dataDir, "companies", rootDomain);
    if (!(await pathExists(companyDir))) return;
    await ensureDir(companyDir);
    await appendJsonl(path.join(companyDir, "timeline.jsonl"), {
      id: `tl_${alert.id}`,
      rootDomain,
      kind: "radar_signal",
      title: `雷达告警：${getSignalLabelZh(alert.primarySignalType)}`,
      detail: alert.diffSummary,
      actor: "A5_radar",
      metadata: {
        alertId: alert.id,
        draftId: alert.draftId,
        signalType: alert.primarySignalType,
        severity: alert.severity,
        sourceUrl: alert.sourceUrl,
      },
      timestamp: alert.createdAt,
    });
  }
}

/**
 * Periodic Background Watchlist Scheduler (default 24h cadence per item, 60s poll tick).
 * Protected against overlapping ticks and uses unref() so it never blocks Node exit.
 */
export class RadarScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private pollIntervalMs = 60_000;
  private inFlight = false;
  private lastTickAt: string | null = null;
  private lastRunId: string | null = null;

  constructor(private readonly orchestrator: RadarOrchestrator) {}

  start(pollIntervalMs = 60_000): void {
    this.stop();
    this.pollIntervalMs = Math.max(5_000, pollIntervalMs);
    this.timer = setInterval(() => {
      void this.tickDue();
    }, this.pollIntervalMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tickDue(opts?: Partial<RadarInspectionOptions>): Promise<RadarInspectionResult | null> {
    if (this.inFlight) return null;
    this.inFlight = true;
    this.lastTickAt = new Date().toISOString();
    try {
      const items = await this.orchestrator.runtime.db.listWatchlist();
      const due = items.filter((i) => isWatchlistItemDue(i));
      if (due.length === 0) return null;
      const res = await this.orchestrator.runInspection({
        ...opts,
        trigger: "scheduled",
        dueOnly: true,
      });
      this.lastRunId = res.run.runId;
      return res;
    } finally {
      this.inFlight = false;
    }
  }

  async getStatus(): Promise<RadarSchedulerStatus> {
    await this.orchestrator.runtime.ensureInitialized();
    const items = await this.orchestrator.runtime.db.listWatchlist();
    const active = items.filter((i) => i.active);
    const nowMs = Date.now();
    const dueCount = active.filter((i) => isWatchlistItemDue(i, nowMs)).length;

    let nextDueMs = Number.POSITIVE_INFINITY;
    for (const item of active) {
      if (!item.lastCheckedAt) {
        nextDueMs = nowMs;
        break;
      }
      const candidate = item.nextCheckAt
        ? Date.parse(item.nextCheckAt)
        : Date.parse(item.lastCheckedAt) + item.cadenceHours * 60 * 60 * 1000;
      if (Number.isFinite(candidate) && candidate < nextDueMs) {
        nextDueMs = candidate;
      }
    }

    return RadarSchedulerStatusSchema.parse({
      running: this.timer !== null,
      pollIntervalMs: this.pollIntervalMs,
      inFlight: this.inFlight,
      lastTickAt: this.lastTickAt,
      lastRunId: this.lastRunId,
      nextDueAt: Number.isFinite(nextDueMs) ? new Date(nextDueMs).toISOString() : null,
      dueCount,
      activeWatchlistCount: active.length,
    });
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      if (current !== undefined) {
        await worker(current);
      }
    }
  });
  await Promise.all(runners);
}
