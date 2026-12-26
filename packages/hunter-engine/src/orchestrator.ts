import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  HunterCheckpointSchema,
  HunterRunConfigSchema,
  HunterRunStateSchema,
  type AccountProfile,
  type AgentRuntimeStatus,
  type AgentStepRecord,
  type CoreAgentId,
  type HunterCheckpoint,
  type HunterEliminatedDomain,
  type HunterRunConfig,
  type HunterRunState,
  type ScannedDomainVerdict,
  type Stage1ReasonCode,
} from "@fta/shared";
import {
  AsyncKeyLock,
  atomicWriteJson,
  ensureDir,
  pathExists,
  readJsonFile,
  type FtaRuntime,
} from "@fta/core";
import { AgentLifecycleEventBus } from "./agent-lifecycle.js";
import { resolveHunterLlmEndpoint } from "./llm-resolver.js";
import { buildAgentBlueprintSummary, type AgentPromptBlueprint } from "./prompts.js";
import { expandMultilingualQueryPack, resolveCountryProfile } from "./query-expander.js";
import { runStage1FastFilter, runStage2DeepJudge } from "./qualifier.js";
import { MultiSourceSearchRouter } from "./search-router.js";
import { AsyncSemaphore, createScopedAbort } from "./semaphore.js";
import { LayeredSiteFetcher } from "./site-fetcher.js";
import type {
  A3DmuEnricherHook,
  DomainPipelineOutcome,
  HunterEngineAdapters,
  QualificationContext,
} from "./types.js";

const PER_DOMAIN_WALL_CLOCK_MS = 25_000; // PDF #2 WDWNFAXK §3.2 hard per-domain wall clock

interface ActiveRunHandle {
  runId: string;
  controller: AbortController;
  pauseRequested: boolean;
  pauseReason?: string;
  promise: Promise<HunterRunState>;
}

export interface RunSnapshotView {
  state: HunterRunState;
  checkpoint: HunterCheckpoint | null;
  qualifiedAccounts: AccountProfile[];
  agentStatuses: AgentRuntimeStatus[];
}

export interface AgentInspectorView {
  status: AgentRuntimeStatus;
  blueprint: AgentPromptBlueprint;
}

/**
 * Scenario 1 & S2 Deterministic Outer Orchestrator (PDF #2 WDWNFAXK §1.2, §3, §5)
 * Coordinates A1 (Multi-Language Discovery) -> A2 (Layered Fetch + Two-Stage Qualification) -> optional A3 Hook
 * with bounded concurrency, 5s dead-site guard, 15% JS escalation cap, pause/resume checkpoints,
 * dual-layer file persistence, and 12-event SSE streaming.
 */
export class HunterOrchestrator {
  readonly lifecycle: AgentLifecycleEventBus;
  private readonly lock = new AsyncKeyLock();
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private a3Hook?: A3DmuEnricherHook;

  constructor(
    readonly runtime: FtaRuntime,
    private readonly adapters: HunterEngineAdapters = {},
  ) {
    this.lifecycle = new AgentLifecycleEventBus(runtime.dataDir, runtime.eventBus);
    this.a3Hook = adapters.a3DmuEnricher;
  }

  /**
   * Allows D2.2 (wt-contact-score) to register its A3 DMU & email verification engine cleanly on merge.
   */
  setA3DmuEnricher(hook: A3DmuEnricherHook): void {
    this.a3Hook = hook;
  }

  private runDir(runId: string): string {
    return path.join(this.runtime.dataDir, "runs", runId);
  }

  private statePath(runId: string): string {
    return path.join(this.runDir(runId), "state.json");
  }

  private checkpointPath(runId: string): string {
    return path.join(this.runDir(runId), "checkpoint.json");
  }

  /**
   * Starts a new Hunter run asynchronously and returns immediately with initial state.
   */
  async startRun(rawConfig: Partial<HunterRunConfig> & { category: string }): Promise<HunterRunState> {
    await this.runtime.ensureInitialized();
    const config = HunterRunConfigSchema.parse(rawConfig);
    const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    await this.lifecycle.ensureRunDirs(runId);

    const now = new Date().toISOString();
    const initialState = HunterRunStateSchema.parse({
      runId,
      status: "queued",
      config,
      queryPack: null,
      funnel: {},
      createdAt: now,
      updatedAt: now,
    });
    await this.saveRunState(initialState);

    const initialCheckpoint = HunterCheckpointSchema.parse({
      runId,
      updatedAt: now,
    });
    await this.saveCheckpoint(initialCheckpoint);

    const controller = new AbortController();
    const handle: ActiveRunHandle = {
      runId,
      controller,
      pauseRequested: false,
      promise: Promise.resolve(initialState),
    };
    handle.promise = this.executeRunInternal(runId, handle, false).finally(() => {
      this.activeRuns.delete(runId);
    });
    this.activeRuns.set(runId, handle);

    return initialState;
  }

  /**
   * Runs synchronously to completion (handy for tests and CLI verification scripts).
   */
  async runToCompletion(
    rawConfig: Partial<HunterRunConfig> & { category: string },
  ): Promise<RunSnapshotView> {
    const started = await this.startRun(rawConfig);
    await this.waitForRun(started.runId);
    const snapshot = await this.getRunSnapshot(started.runId);
    if (!snapshot) throw new Error(`Run snapshot missing after completion: ${started.runId}`);
    return snapshot;
  }

  async waitForRun(runId: string): Promise<HunterRunState | null> {
    const active = this.activeRuns.get(runId);
    if (active) {
      return active.promise;
    }
    return this.getRunState(runId);
  }

  /**
   * Gracefully pauses an active run: stops scheduling new domains, waits for in-flight domains
   * to flush their checkpoint, and atomically marks state & agents as `paused`.
   */
  async pauseRun(runId: string, reason = "用户主动暂停任务"): Promise<HunterRunState | null> {
    const active = this.activeRuns.get(runId);
    if (active) {
      active.pauseRequested = true;
      active.pauseReason = reason;
      return active.promise;
    }

    const existing = await this.getRunState(runId);
    if (!existing) return null;
    if (existing.status === "running" || existing.status === "queued") {
      const updated = HunterRunStateSchema.parse({
        ...existing,
        status: "paused",
        pauseReason: reason,
        updatedAt: new Date().toISOString(),
      });
      await this.saveRunState(updated);
      return updated;
    }
    return existing;
  }

  /**
   * Resumes a paused run strictly from `checkpoint.json` without re-scanning completed domains.
   */
  async resumeRun(runId: string): Promise<HunterRunState | null> {
    await this.runtime.ensureInitialized();
    if (this.activeRuns.has(runId)) {
      return this.getRunState(runId);
    }

    const existing = await this.getRunState(runId);
    if (!existing) return null;
    if (existing.status !== "paused") {
      return existing;
    }

    const resumed = HunterRunStateSchema.parse({
      ...existing,
      status: "running",
      pauseReason: undefined,
      updatedAt: new Date().toISOString(),
    });
    await this.saveRunState(resumed);

    const controller = new AbortController();
    const handle: ActiveRunHandle = {
      runId,
      controller,
      pauseRequested: false,
      promise: Promise.resolve(resumed),
    };
    handle.promise = this.executeRunInternal(runId, handle, true).finally(() => {
      this.activeRuns.delete(runId);
    });
    this.activeRuns.set(runId, handle);
    return resumed;
  }

  /**
   * Cancels an active or paused run immediately via AbortController.
   */
  async cancelRun(runId: string): Promise<HunterRunState | null> {
    const active = this.activeRuns.get(runId);
    if (active) {
      active.controller.abort(new Error("Run cancelled by user"));
      return active.promise;
    }

    const existing = await this.getRunState(runId);
    if (!existing) return null;
    if (existing.status !== "completed" && existing.status !== "cancelled") {
      const cancelled = HunterRunStateSchema.parse({
        ...existing,
        status: "cancelled",
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await this.saveRunState(cancelled);
      await this.lifecycle.emit(runId, "run.completed", {
        status: "cancelled",
        durationSec: 0,
        summaryMetrics: cancelled.funnel,
      });
      return cancelled;
    }
    return existing;
  }

  private async executeRunInternal(
    runId: string,
    handle: ActiveRunHandle,
    isResume: boolean,
  ): Promise<HunterRunState> {
    const runStartMs = Date.now();
    let state = (await this.getRunState(runId))!;
    let checkpoint =
      (await this.getCheckpoint(runId)) ??
      HunterCheckpointSchema.parse({ runId, updatedAt: new Date().toISOString() });

    const skipEnvLlm = Boolean(this.adapters.llmCompleter || this.adapters.disableEnvLlm);
    const [icp, company, feedbackRules, fastLlmEndpoint, deepLlmEndpoint] = await Promise.all([
      this.runtime.db.getIcpProfile(),
      this.runtime.db.getCompanyProfile(),
      this.runtime.db.listFeedbackRules(),
      skipEnvLlm ? Promise.resolve(null) : resolveHunterLlmEndpoint(this.runtime.providers, "fast"),
      skipEnvLlm ? Promise.resolve(null) : resolveHunterLlmEndpoint(this.runtime.providers, "deep"),
    ]);

    const countryProfile = resolveCountryProfile(state.config.countryCode);

    try {
      state = HunterRunStateSchema.parse({
        ...state,
        status: "running",
        startedAt: state.startedAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await this.saveRunState(state);

      // =========================================================================
      // PHASE 1: A1 Multi-Language Query Expansion & Candidate Discovery
      // (Skipped on resume if checkpoint already has candidateDomains!)
      // =========================================================================
      let queryPack = state.queryPack;
      if (!isResume || !queryPack || checkpoint.candidateDomains.length === 0) {
        const a1Started = Date.now();
        await this.lifecycle.updateAgentState(runId, "A1", {
          state: "thinking",
          activeDomain: null,
          stepIndex: 1,
          maxSteps: 6,
          currentTool: "fs_read",
          actionSummary: `读取 ICP 规则，按 ${countryProfile.countryNameLocal}(${countryProfile.primaryLanguage}) 展开母语多槽位搜索词`,
          elapsedMs: 0,
        });

        await this.lifecycle.emit(runId, "agent.thought", {
          agentId: "A1",
          domain: null,
          step: 1,
          summary: `目标国 ${countryProfile.countryNameLocal} (${countryProfile.primaryLanguage})：避免单一英文泛词，正在生成本土工业同义词 + 买方渠道锚定词 + 负向排除算子`,
        });

        queryPack = await expandMultilingualQueryPack({
          category: state.config.category,
          countryCode: state.config.countryCode,
          icp,
          llmCompleter: this.adapters.llmCompleter,
          llmEndpoint: fastLlmEndpoint,
          signal: handle.controller.signal,
        });

        await this.lifecycle.recordAgentStep(runId, {
          agentId: "A1",
          state: "thinking",
          thoughtSummary: `生成 ${queryPack.slots.length} 条多语种检索串（主语种 ${queryPack.primaryLanguage}）`,
          toolName: "expand_multilingual_queries",
          toolResultBrief: queryPack.slots.map((s) => `${s.slotId}[${s.language}]`).join(", "),
          durationMs: Date.now() - a1Started,
        });

        state = HunterRunStateSchema.parse({
          ...state,
          queryPack,
          updatedAt: new Date().toISOString(),
        });
        await this.saveRunState(state);

        await this.lifecycle.emit(runId, "run.started", {
          runId,
          category: state.config.category,
          countryCode: countryProfile.countryCode,
          primaryLanguage: queryPack.primaryLanguage,
          routingMode: state.config.routingMode,
          queryPack: queryPack.slots,
          targetCount: state.config.targetCount,
          budgetUsd: state.config.budgetUsd,
        });

        if (handle.controller.signal.aborted) {
          return this.finalizeCancelled(runId, state, checkpoint, runStartMs);
        }

        // Execute multi-source search router
        await this.lifecycle.updateAgentState(runId, "A1", {
          state: "calling_tool",
          stepIndex: 2,
          currentTool: "web_search",
          actionSummary: `正在通过 ${state.config.routingMode === "free_oss_first" ? "免费开源优先源" : "商业极速源"} 拉取候选主域`,
          elapsedMs: Date.now() - a1Started,
        });

        const searchRouter = new MultiSourceSearchRouter({
          cache: this.runtime.cache,
          providers: this.runtime.providers,
          routingMode: state.config.routingMode,
          bypassCache: state.config.bypassCache,
          customExecutor: this.adapters.searchExecutor,
          fetchFn: this.adapters.fetchFn,
          onToolEvent: (ev) => {
            if (ev.phase === "call") {
              void this.lifecycle.emit(runId, "tool.call", {
                agentId: "A1",
                domain: null,
                tool: ev.tool,
                argsBrief: ev.argsBrief ?? "",
              });
            } else {
              void this.lifecycle.emit(runId, "tool.result", {
                agentId: "A1",
                tool: ev.tool,
                domain: null,
                status: ev.status ?? "ok",
                latencyMs: ev.latencyMs ?? 0,
                cacheHit: ev.cacheHit ?? false,
                resultBrief: ev.resultBrief ?? "",
              });
              void this.lifecycle.recordAgentStep(runId, {
                agentId: "A1",
                state: "calling_tool",
                thoughtSummary: ev.resultBrief ?? `${ev.tool} 执行完成`,
                toolName: ev.tool,
                toolResultBrief: ev.resultBrief ?? null,
                cacheHit: ev.cacheHit ?? false,
                durationMs: ev.latencyMs ?? 0,
                costUsd: ev.costUsd ?? 0,
              });
            }
          },
        });

        const discovery = await searchRouter.discoverCandidates({
          queryPack,
          targetCount: state.config.targetCount,
          icp,
          seedDomains: state.config.seedDomains,
          signal: handle.controller.signal,
        });

        // Update funnel & checkpoint with discovered domains and Step 0 cache hits
        state.funnel.discoveredRaw = discovery.rawHitCount;
        state.funnel.candidatesTotal = discovery.candidates.length + discovery.cachedEliminated.length;
        state.funnel.cacheHits += discovery.searchCacheHits + discovery.scannedCacheHits;
        state.funnel.spentUsd = Number((state.funnel.spentUsd + discovery.totalCostUsd).toFixed(5));

        const nowIso = new Date().toISOString();
        for (const elim of discovery.cachedEliminated) {
          state.funnel.scanned += 1;
          if (elim.verdict === "dead_site") state.funnel.deadKilled += 1;
          else state.funnel.peersCut += 1;

          const elimRec: HunterEliminatedDomain = {
            rootDomain: elim.rootDomain,
            stage: "step0_cache",
            reasonCode: "cached_eliminated",
            reasonText: elim.reason,
            latencyMs: 0,
            at: nowIso,
          };
          checkpoint.eliminated.push(elimRec);
          checkpoint.completedDomains.push(elim.rootDomain);

          await this.lifecycle.emit(runId, "domain.eliminated", {
            domain: elim.rootDomain,
            stage: "step0_cache",
            reasonCode: "cached_eliminated",
            reasonText: elim.reason,
            cacheHit: true,
          });
        }

        const pendingDomains = discovery.candidates.map((c) => c.rootDomain);
        checkpoint = HunterCheckpointSchema.parse({
          ...checkpoint,
          candidateDomains: Array.from(
            new Set([...checkpoint.completedDomains, ...pendingDomains]),
          ),
          pendingDomains,
          spentUsd: state.funnel.spentUsd,
          updatedAt: nowIso,
        });
        await Promise.all([this.saveCheckpoint(checkpoint), this.saveRunState(state)]);

        await this.lifecycle.updateAgentState(runId, "A1", {
          state: "completed",
          stepIndex: discovery.round2Triggered ? 4 : 3,
          currentTool: "normalize_and_rrf",
          actionSummary: `发现 ${pendingDomains.length} 个去重候选主域（缓存跳过 ${discovery.cachedEliminated.length} 噪音域）`,
          elapsedMs: Date.now() - a1Started,
          costUsdDelta: discovery.totalCostUsd,
        });

        await this.lifecycle.emitPacketSent(runId, {
          fromAgent: "A1",
          toAgent: "A2",
          packetType: "candidate_domains",
          label: `${pendingDomains.length} 候选主域 → A2 深潜甄别`,
          count: pendingDomains.length,
          artifactPath: `runs/${runId}/checkpoint.json`,
        });

        await this.emitFunnelStats(runId, state);

        if (handle.pauseRequested) {
          return this.finalizePaused(runId, state, checkpoint, handle.pauseReason);
        }
      } else {
        await this.lifecycle.emit(runId, "agent.thought", {
          agentId: "A2",
          domain: null,
          step: 0,
          summary: `从检查点恢复任务：已完成 ${checkpoint.completedDomains.length} 站，继续处理剩余 ${checkpoint.pendingDomains.length} 个候选域`,
        });
      }

      if (!queryPack) {
        throw new Error("Missing queryPack during Phase 2 execution");
      }

      // =========================================================================
      // PHASE 2: A2 Bounded Concurrent Multi-Page Deep Dive & Two-Stage Qualification
      // =========================================================================
      const qualContext: QualificationContext = {
        config: state.config,
        icp,
        company,
        feedbackRules,
        queryPack,
      };

      const siteFetcher = new LayeredSiteFetcher({
        db: this.runtime.db,
        cache: this.runtime.cache,
        providers: this.runtime.providers,
        routingMode: state.config.routingMode,
        bypassCache: state.config.bypassCache,
        fetchFn: this.adapters.fetchFn,
        dnsLookup: this.adapters.dnsLookup,
        cloudAgentExecutor: this.adapters.cloudAgentExecutor,
        resolveOriginForDomain: this.adapters.resolveOriginForDomain,
        onToolEvent: (ev) => {
          if (ev.phase === "call") {
            void this.lifecycle.emit(runId, "tool.call", {
              agentId: "A2",
              domain: ev.domain,
              tool: ev.tool,
              argsBrief: ev.argsBrief ?? "",
            });
          } else {
            void this.lifecycle.emit(runId, "tool.result", {
              agentId: "A2",
              tool: ev.tool,
              domain: ev.domain,
              status: ev.status ?? "ok",
              latencyMs: ev.latencyMs ?? 0,
              cacheHit: ev.cacheHit ?? false,
              resultBrief: ev.resultBrief ?? "",
            });
          }
        },
      });

      const semaphore = new AsyncSemaphore(state.config.maxConcurrency);
      const maxEscalations = Math.max(
        1,
        Math.ceil(Math.max(1, checkpoint.candidateDomains.length) * state.config.maxEscalationRatio),
      );
      const domainsToProcess = [...checkpoint.pendingDomains];
      const completedSet = new Set(checkpoint.completedDomains);

      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "queued",
        activeDomain: domainsToProcess[0] ?? null,
        stepIndex: 0,
        maxSteps: 8,
        currentTool: null,
        actionSummary: `准备并发深潜 ${domainsToProcess.length} 个候选主域（最大并发 ${state.config.maxConcurrency}）`,
      });

      const workerPromises: Array<Promise<void>> = [];

      for (const rootDomain of domainsToProcess) {
        if (completedSet.has(rootDomain)) continue;
        if (handle.controller.signal.aborted || handle.pauseRequested) break;

        // Wait for semaphore slot BEFORE spawning next domain so pause takes effect cleanly
        try {
          await semaphore.acquire(handle.controller.signal);
        } catch {
          break;
        }

        if (handle.controller.signal.aborted || handle.pauseRequested) {
          semaphore.release();
          break;
        }

        const worker = (async () => {
          try {
            const outcome = await this.processSingleDomain({
              runId,
              rootDomain,
              siteFetcher,
              context: qualContext,
              fastLlmEndpoint,
              deepLlmEndpoint,
              runSignal: handle.controller.signal,
              canEscalate: () =>
                state.config.enableEscalation && checkpoint.escalationCount < maxEscalations,
              reserveEscalation: () => {
                checkpoint.escalationCount += 1;
              },
            });

            // Atomically update funnel + checkpoint under run lock
            await this.lock.run(`run-state:${runId}`, async () => {
              state.funnel.scanned += 1;
              state.funnel.cacheHits += outcome.cacheHits;
              state.funnel.spentUsd = Number((state.funnel.spentUsd + outcome.costUsd).toFixed(5));
              state.funnel.tokensUsed += outcome.tokensUsed ?? 0;
              if (outcome.dmuVerified) state.funnel.dmuVerified += 1;
              if (outcome.dmuGreenCount) state.funnel.dmuGreenCount += outcome.dmuGreenCount;
              if (outcome.dmuYellowCount) state.funnel.dmuYellowCount += outcome.dmuYellowCount;

              if (outcome.stage2?.fetchMode === "escalated_tiny_agent") {
                state.funnel.escalatedJs += 1;
              }

              if (outcome.eliminated) {
                if (
                  outcome.eliminated.reasonCode === "dead_or_blocked" ||
                  outcome.eliminated.reasonCode === "dns_failed" ||
                  outcome.eliminated.reasonCode === "parked_domain"
                ) {
                  state.funnel.deadKilled += 1;
                } else {
                  state.funnel.peersCut += 1;
                  if (
                    outcome.eliminated.reasonCode === "b2c_retail" ||
                    outcome.eliminated.reasonCode === "directory_noise" ||
                    outcome.eliminated.reasonCode === "irrelevant_category"
                  ) {
                    state.funnel.retailOrDirectoryCut += 1;
                  }
                }
                checkpoint.eliminated.push({
                  rootDomain,
                  stage: outcome.stage === "qualified" ? "s2_judge" : outcome.stage,
                  reasonCode: outcome.eliminated.reasonCode,
                  reasonText: outcome.eliminated.reasonText,
                  latencyMs: outcome.latencyMs,
                  at: new Date().toISOString(),
                });
              } else if (outcome.stage2) {
                const finalTier = outcome.account?.grade ?? outcome.stage2.tier;
                if (finalTier === "A") state.funnel.qualifiedA += 1;
                else if (finalTier === "B") state.funnel.qualifiedB += 1;
                else if (finalTier === "C") state.funnel.qualifiedC += 1;
                else state.funnel.disqualifiedD += 1;

                if (finalTier === "A" || finalTier === "B" || finalTier === "C") {
                  if (!checkpoint.qualifiedDomains.includes(rootDomain)) {
                    checkpoint.qualifiedDomains.push(rootDomain);
                  }
                }
              }

              completedSet.add(rootDomain);
              checkpoint.completedDomains = Array.from(completedSet);
              checkpoint.pendingDomains = checkpoint.pendingDomains.filter((d) => d !== rootDomain);
              checkpoint.spentUsd = state.funnel.spentUsd;
              checkpoint.updatedAt = new Date().toISOString();
              state.updatedAt = checkpoint.updatedAt;

              // Budget warning (80%) & hard auto-pause (100%)
              const budgetRatio = state.funnel.spentUsd / Math.max(0.001, state.config.budgetUsd);
              if (budgetRatio >= 0.8 && !checkpoint.budgetWarned80) {
                checkpoint.budgetWarned80 = true;
                await this.lifecycle.emit(runId, "budget.warning", {
                  spentUsd: state.funnel.spentUsd,
                  limitUsd: state.config.budgetUsd,
                  action: "warn_80pct",
                });
              }
              if (budgetRatio >= 1.0 && !handle.pauseRequested) {
                handle.pauseRequested = true;
                handle.pauseReason = `触发预算熔断 ($${state.funnel.spentUsd.toFixed(4)} / $${state.config.budgetUsd.toFixed(2)})`;
                await this.lifecycle.emit(runId, "budget.warning", {
                  spentUsd: state.funnel.spentUsd,
                  limitUsd: state.config.budgetUsd,
                  action: "hard_stop",
                });
              }

              await Promise.all([this.saveCheckpoint(checkpoint), this.saveRunState(state)]);
            });

            await this.emitFunnelStats(runId, state);
          } finally {
            semaphore.release();
          }
        })();

        workerPromises.push(worker);
      }

      // Wait for all in-flight workers to settle cleanly
      await Promise.allSettled(workerPromises);

      if (handle.controller.signal.aborted) {
        return this.finalizeCancelled(runId, state, checkpoint, runStartMs);
      }
      if (handle.pauseRequested && checkpoint.pendingDomains.length > 0) {
        return this.finalizePaused(runId, state, checkpoint, handle.pauseReason);
      }

      // Mark run completed!
      const now = new Date().toISOString();
      state = HunterRunStateSchema.parse({
        ...state,
        status: "completed",
        completedAt: now,
        updatedAt: now,
      });
      await this.saveRunState(state);

      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "completed",
        activeDomain: null,
        stepIndex: 8,
        currentTool: null,
        actionSummary: `完成 ${state.funnel.scanned} 站甄别：A 级 ${state.funnel.qualifiedA} / B 级 ${state.funnel.qualifiedB}，淘汰 ${state.funnel.deadKilled + state.funnel.peersCut} 噪音站`,
        elapsedMs: Date.now() - runStartMs,
      });

      this.lifecycle.flushCoalesced(runId);
      await this.lifecycle.emit(runId, "run.completed", {
        status: "completed",
        durationSec: Number(((Date.now() - runStartMs) / 1000).toFixed(2)),
        summaryMetrics: state.funnel,
      });

      return state;
    } catch (err) {
      const errMsg = (err as Error).message || "Hunter run failed";
      const now = new Date().toISOString();
      state = HunterRunStateSchema.parse({
        ...state,
        status: "failed",
        error: errMsg,
        completedAt: now,
        updatedAt: now,
      });
      await this.saveRunState(state);
      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "error",
        actionSummary: `执行异常: ${errMsg.slice(0, 120)}`,
        elapsedMs: Date.now() - runStartMs,
      });
      await this.lifecycle.emit(runId, "run.completed", {
        status: "failed",
        error: errMsg,
        durationSec: Number(((Date.now() - runStartMs) / 1000).toFixed(2)),
        summaryMetrics: state.funnel,
      });
      return state;
    }
  }

  private async processSingleDomain(params: {
    runId: string;
    rootDomain: string;
    siteFetcher: LayeredSiteFetcher;
    context: QualificationContext;
    fastLlmEndpoint: Awaited<ReturnType<typeof resolveHunterLlmEndpoint>>;
    deepLlmEndpoint: Awaited<ReturnType<typeof resolveHunterLlmEndpoint>>;
    runSignal: AbortSignal;
    canEscalate: () => boolean;
    reserveEscalation: () => void;
  }): Promise<DomainPipelineOutcome> {
    const started = Date.now();
    const { runId, rootDomain, context } = params;
    const domainScope = createScopedAbort(PER_DOMAIN_WALL_CLOCK_MS, params.runSignal);

    try {
      // Step 0: Reuse fresh qualified company profile from 14d cache if not bypassing cache
      if (!context.config.bypassCache) {
        const scanned = await this.runtime.cache.checkScannedDomain(rootDomain);
        if (scanned?.verdict === "qualified_buyer") {
          const existingProfile = await this.runtime.db.getAccount(rootDomain);
          const existingEvidence = await this.runtime.db.getEvidence(rootDomain);
          if (existingProfile && existingEvidence.items.length > 0) {
            await this.lifecycle.emit(runId, "buyer.qualified", {
              domain: rootDomain,
              companyName: existingProfile.companyName,
              tier: existingProfile.grade,
              totalScore: existingProfile.score.total,
              channelTier: existingProfile.channelTier,
              icebreakerLine: existingProfile.icebreakerReason,
              evidenceCount: existingEvidence.items.length,
              cacheHit: true,
            });
            return {
              rootDomain,
              stage: "qualified",
              account: existingProfile,
              stage2: {
                rootDomain,
                companyName: existingProfile.companyName,
                countryCode: existingProfile.countryCode,
                vatNumber: existingProfile.registryVerification.vatNumber ?? null,
                channelTier: existingProfile.channelTier,
                scores: {
                  categoryFit: existingProfile.score.categoryFit,
                  oemPotential: existingProfile.score.oemPotential,
                  volumeSignal: existingProfile.score.volumeFit,
                  dmuReachability: existingProfile.score.dmuReachability,
                  total: existingProfile.score.total,
                },
                tier: existingProfile.grade,
                summary: existingProfile.summary,
                icebreakerLine: existingProfile.icebreakerReason || "已有高匹配档案（缓存复用）",
                productCategories: existingProfile.productCategories,
                certifications: existingProfile.certifications,
                evidenceClaims: existingEvidence.items.map((ev) => ({
                  field: "product_fit" as const,
                  claim: ev.title || "缓存原文证据",
                  sourceUrl: ev.sourceUrl || existingProfile.websiteUrl,
                  rawExcerpt: ev.excerpt.slice(0, 320),
                  verifiedInCache: true,
                  cachedPagePath: ev.cachedPagePath,
                })),
                fetchMode: "local_http_only",
                judgeMode: "heuristic",
                costUsd: 0,
                tokensUsed: 0,
                updatedAt: existingProfile.updatedAt,
              },
              costUsd: 0,
              cacheHits: 1,
              latencyMs: Date.now() - started,
            };
          }
        }
      }

      // Step 2: Layered Multi-Page Fetch + 5s Dead-Site Fast-Kill
      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "calling_tool",
        activeDomain: rootDomain,
        stepIndex: 1,
        currentTool: "http_fetch_md",
        actionSummary: `深潜 ${rootDomain}（首页 + 产品/关于 + 国别法定页）`,
        elapsedMs: Date.now() - started,
      });

      const crawl = await params.siteFetcher.crawlSite({
        rootDomain,
        countryCode: context.config.countryCode,
        signal: domainScope.signal,
        includeNewsAndCareers: true,
      });

      let totalCost = crawl.costUsd;
      let totalTokens = 0;

      if (!crawl.alive) {
        const reasonCode = crawl.deadReasonCode ?? "dead_or_blocked";
        const reasonText = crawl.deadReasonText ?? "死站快速熔断 (<=5s)";
        await this.runtime.cache.recordScannedDomain(rootDomain, "dead_site", reasonText, "A2");
        await this.lifecycle.recordAgentStep(runId, {
          agentId: "A2",
          state: "completed",
          domain: rootDomain,
          thoughtSummary: `入口 5s 熔断快杀 ${rootDomain}: ${reasonText}`,
          toolName: "site_fetch_guard",
          toolResultBrief: reasonCode,
          durationMs: Date.now() - started,
        });
        await this.lifecycle.emit(runId, "domain.eliminated", {
          domain: rootDomain,
          stage: "guard",
          reasonCode,
          reasonText,
          latencyMs: crawl.totalLatencyMs,
        });
        return {
          rootDomain,
          stage: "guard",
          eliminated: { reasonCode, reasonText },
          costUsd: totalCost,
          cacheHits: crawl.cacheHits,
          latencyMs: Date.now() - started,
        };
      }

      // Stage 1: Fast Coarse Filter (kicks >=70% obvious noise)
      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "thinking",
        activeDomain: rootDomain,
        stepIndex: 2,
        currentTool: "s1_fast_filter",
        actionSummary: `S1 快筛 ${rootDomain}（已抓 ${crawl.pages.length} 页）`,
        elapsedMs: Date.now() - started,
      });

      const s1 = await runStage1FastFilter({
        crawl,
        context,
        llmCompleter: this.adapters.llmCompleter,
        fastLlmEndpoint: params.fastLlmEndpoint,
        signal: domainScope.signal,
      });
      totalCost += s1.costUsd;
      totalTokens += s1.tokensUsed ?? 0;

      await this.lifecycle.emit(runId, "agent.thought", {
        agentId: "A2",
        domain: rootDomain,
        step: 2,
        summary: `S1 粗筛 [${s1.decision}] (${s1.reasonCode}): ${s1.reasonText}`,
      });

      if (s1.decision === "reject") {
        const verdict = mapReasonToScannedVerdict(s1.reasonCode);
        await this.runtime.cache.recordScannedDomain(rootDomain, verdict, s1.reasonText, "A2");
        await this.lifecycle.recordAgentStep(runId, {
          agentId: "A2",
          state: "completed",
          domain: rootDomain,
          thoughtSummary: `S1 粗筛淘汰 ${rootDomain}: ${s1.reasonText}`,
          toolName: "s1_fast_filter",
          toolResultBrief: `${s1.reasonCode} (${s1.judgeMode})`,
          durationMs: Date.now() - started,
          costUsd: totalCost,
        });
        await this.lifecycle.emit(runId, "domain.eliminated", {
          domain: rootDomain,
          stage: "s1_filter",
          reasonCode: s1.reasonCode,
          reasonText: s1.reasonText,
          latencyMs: Date.now() - started,
        });
        return {
          rootDomain,
          stage: "s1_filter",
          stage1: s1,
          eliminated: { reasonCode: s1.reasonCode, reasonText: s1.reasonText },
          costUsd: totalCost,
          tokensUsed: totalTokens,
          cacheHits: crawl.cacheHits,
          latencyMs: Date.now() - started,
        };
      }

      // Step 3: On-Demand JS / Dynamic Catalog Escalation (capped at <=15% traffic)
      if (s1.decision === "escalate_js" && params.canEscalate()) {
        params.reserveEscalation();
        await this.lifecycle.updateAgentState(runId, "A2", {
          state: "calling_tool",
          activeDomain: rootDomain,
          stepIndex: 3,
          currentTool: "tiny_agent",
          actionSummary: `按需升阶云端 JS 渲染深潜 ${rootDomain}`,
          elapsedMs: Date.now() - started,
        });

        const escalatedPage = await params.siteFetcher.escalateWithCloudAgent({
          rootDomain,
          websiteUrl: crawl.websiteUrl,
          category: context.config.category,
          signal: domainScope.signal,
        });
        if (escalatedPage) {
          crawl.pages.push(escalatedPage);
          crawl.fetchMode = "escalated_tiny_agent";
          totalCost += escalatedPage.costUsd;
        }
      }

      // Optional: Extract first discovered product catalog PDF if present & time permits
      if (crawl.pdfLinks[0] && Date.now() - started < 14_000) {
        const pdfSnap = await params.siteFetcher.extractCatalogPdf({
          rootDomain,
          pdfUrl: crawl.pdfLinks[0],
          signal: domainScope.signal,
        });
        if (pdfSnap) {
          crawl.pages.push(pdfSnap);
        }
      }

      // Stage 2: Deep Judge, Deterministic 4-Dim Scoring & Cache-Verified Evidence
      await this.lifecycle.updateAgentState(runId, "A2", {
        state: "streaming_output",
        activeDomain: rootDomain,
        stepIndex: 4,
        currentTool: "s2_deep_judge",
        actionSummary: `S2 精判与原文实证校验 ${rootDomain}`,
        elapsedMs: Date.now() - started,
      });

      const s2 = await runStage2DeepJudge({
        crawl,
        context,
        llmCompleter: this.adapters.llmCompleter,
        deepLlmEndpoint: params.deepLlmEndpoint,
        signal: domainScope.signal,
      });
      totalCost += s2.costUsd;
      totalTokens += s2.tokensUsed ?? 0;

      // Persist AccountProfile + verified EvidenceItems atomically into FileWorkspaceDb
      // Enforce deterministic grade-score alignment (A>=80, B>=65, C>=50, D<50).
      // When A3 DMU verification is active, cap A2's provisional pre-A3 grade at "B"
      // so an unverified LLM dmuReachability estimate never locks a <80 company at Grade A
      // via monotonic grade merging before A3 computes the true final score.
      const alignedS2Grade =
        s2.tier === "D"
          ? "D"
          : s2.scores.total >= 80
            ? this.a3Hook
              ? "B"
              : "A"
            : s2.scores.total >= 65
              ? "B"
              : s2.scores.total >= 50
                ? "C"
                : "D";
      const countryProf = resolveCountryProfile(s2.countryCode);
      const account = await this.runtime.db.upsertAccount({
        rootDomain,
        companyName: s2.companyName,
        legalName: s2.legalName,
        websiteUrl: crawl.websiteUrl,
        countryCode: s2.countryCode,
        tradeBloc: countryProf.tradeBloc,
        preferredLanguage: countryProf.primaryLanguage,
        channelTier: s2.channelTier,
        grade: alignedS2Grade,
        score: {
          total: s2.scores.total,
          categoryFit: s2.scores.categoryFit,
          oemPotential: s2.scores.oemPotential,
          volumeFit: s2.scores.volumeSignal,
          dmuReachability: s2.scores.dmuReachability,
        },
        sources: ["keyword_search"],
        status: s2.tier === "D" ? "disqualified" : "qualified",
        summary: s2.summary,
        icebreakerReason: s2.icebreakerLine,
        productCategories: s2.productCategories,
        certifications: s2.certifications,
        disqualifyReason: s2.disqualifyReason,
        registryVerification: s2.vatNumber
          ? {
              verified: false,
              source: "impressum",
              vatNumber: s2.vatNumber,
              entityStatus: "unknown",
              legalOfficers: [],
            }
          : undefined,
      });

      const writtenFiles = [`companies/${rootDomain}/profile.json`];
      for (const claim of s2.evidenceClaims) {
        await this.runtime.db.addEvidence(rootDomain, {
          kind: claim.field === "compliance" ? "impressum_legal" : "official_page",
          sourceUrl: claim.sourceUrl,
          cachedPagePath: claim.cachedPagePath,
          title: claim.claim,
          excerpt: claim.rawExcerpt,
          matchedDimensions: [claim.field],
          capturedByAgent: "A2",
        });
      }
      writtenFiles.push(`companies/${rootDomain}/evidence.json`);

      await this.runtime.db.appendAgentTrace({
        id: `tr_${crypto.randomBytes(5).toString("hex")}`,
        taskId: runId,
        agentId: "A2",
        rootDomain,
        step: 4,
        kind: "final_output",
        toolName: "s2_deep_judge",
        summary: `S2 精判完成: ${s2.tier} 级 (${s2.scores.total}分, ${s2.channelTier}), 原文证据 ${s2.evidenceClaims.length} 条`,
        payload: {
          scores: s2.scores,
          tier: s2.tier,
          fetchMode: s2.fetchMode,
          evidenceCount: s2.evidenceClaims.length,
        },
        tokensDelta: 0,
        elapsedMs: Date.now() - started,
        timestamp: new Date().toISOString(),
      });

      if (s2.tier === "D") {
        const dqReason = s2.disqualifyReason || `S2 综合得分 ${s2.scores.total} 分低于观察阈值`;
        await this.runtime.cache.recordScannedDomain(
          rootDomain,
          s2.channelTier === "peer_factory" ? "peer_factory" : "out_of_scope",
          dqReason,
          "A2",
        );
        await this.lifecycle.emit(runId, "domain.eliminated", {
          domain: rootDomain,
          stage: "s2_judge",
          reasonCode: s2.channelTier === "peer_factory" ? "peer_factory" : "irrelevant_category",
          reasonText: dqReason,
          latencyMs: Date.now() - started,
        });
        return {
          rootDomain,
          stage: "s2_judge",
          stage1: s1,
          stage2: s2,
          account,
          eliminated: {
            reasonCode: s2.channelTier === "peer_factory" ? "peer_factory" : "irrelevant_category",
            reasonText: dqReason,
          },
          costUsd: totalCost,
          tokensUsed: totalTokens,
          cacheHits: crawl.cacheHits,
          latencyMs: Date.now() - started,
        };
      }

      // Qualified buyer (A/B/C) -> record in 30d ledger & emit buyer.qualified!
      await this.runtime.cache.recordScannedDomain(
        rootDomain,
        "qualified_buyer",
        `${s2.tier} 级真买家 (${s2.scores.total}分, ${s2.channelTier})`,
        "A2",
      );

      await this.lifecycle.recordAgentStep(runId, {
        agentId: "A2",
        state: "completed",
        domain: rootDomain,
        thoughtSummary: `确认 ${s2.tier} 级真买家 ${s2.companyName} (${s2.scores.total}分)，实证 ${s2.evidenceClaims.length} 条`,
        toolName: "s2_deep_judge",
        toolResultBrief: `${s2.tier}级 / ${s2.scores.total}分 / ${s2.fetchMode}`,
        writtenFiles,
        durationMs: Date.now() - started,
        costUsd: totalCost,
      });

      await this.lifecycle.emit(runId, "buyer.qualified", {
        domain: rootDomain,
        companyName: s2.companyName,
        countryCode: s2.countryCode,
        vatNumber: s2.vatNumber,
        tier: s2.tier,
        totalScore: s2.scores.total,
        scores: s2.scores,
        channelTier: s2.channelTier,
        icebreakerLine: s2.icebreakerLine,
        fetchMode: s2.fetchMode,
        evidenceCount: s2.evidenceClaims.length,
        evidenceClaims: s2.evidenceClaims,
      });

      // A3 DMU & Email Verification Hook (D2.2 @fta/contact-score) with independent 15s budget
      let dmuVerified = false;
      let dmuGreenCount = 0;
      let dmuYellowCount = 0;
      let finalAccount = account;

      if (this.a3Hook && (s2.tier === "A" || s2.tier === "B" || s2.tier === "C")) {
        await this.lifecycle.emitPacketSent(runId, {
          fromAgent: "A2",
          toAgent: "A3",
          packetType: "qualified_buyer",
          label: `${s2.companyName} (${s2.tier}级) → A3 DMU 挖掘`,
          count: 1,
          artifactPath: `companies/${rootDomain}/profile.json`,
        });

        await this.lifecycle.updateAgentState(runId, "A3", {
          state: "calling_tool",
          activeDomain: rootDomain,
          stepIndex: 1,
          currentTool: "verify_email_g1_g3",
          actionSummary: `L1-L4 挖掘 ${rootDomain} 决策人与 G1-G4 邮箱验活`,
          elapsedMs: Date.now() - started,
        });

        const a3Scope = createScopedAbort(15_000, params.runSignal);
        try {
          const dmuRes = await this.a3Hook({
            runId,
            rootDomain,
            profile: account,
            qualification: s2,
            crawl,
            icp: context.icp,
            company: context.company,
            signal: a3Scope.signal,
          });
          if (dmuRes) {
            dmuVerified = true;
            totalCost += dmuRes.costUsd ?? 0;
            totalTokens += dmuRes.tokensUsed ?? 0;
            dmuGreenCount = dmuRes.gateSummary?.greenAuto ?? (dmuRes.topDmu?.releaseGate === "green_auto" ? 1 : 0);
            dmuYellowCount = dmuRes.gateSummary?.yellowReview ?? (dmuRes.topDmu?.releaseGate === "yellow_review" ? 1 : 0);

            if (typeof dmuRes.dmuReachability === "number" || dmuRes.updatedIcebreaker) {
              const updatedDmuReach =
                typeof dmuRes.dmuReachability === "number"
                  ? dmuRes.dmuReachability
                  : s2.scores.dmuReachability;
              const recomputed = Math.round(
                (context.icp.scoringAndRules.weights.categoryFit * s2.scores.categoryFit +
                  context.icp.scoringAndRules.weights.oemPotential * s2.scores.oemPotential +
                  context.icp.scoringAndRules.weights.volumeFit * s2.scores.volumeSignal +
                  context.icp.scoringAndRules.weights.dmuReachability * updatedDmuReach) /
                  Math.max(
                    1,
                    context.icp.scoringAndRules.weights.categoryFit +
                      context.icp.scoringAndRules.weights.oemPotential +
                      context.icp.scoringAndRules.weights.volumeFit +
                      context.icp.scoringAndRules.weights.dmuReachability,
                  ),
              );
              const nextGrade =
                recomputed >= 80 ? "A" : recomputed >= 65 ? "B" : recomputed >= 50 ? "C" : "D";
              finalAccount = await this.runtime.db.upsertAccount({
                rootDomain,
                companyName: account.companyName,
                websiteUrl: account.websiteUrl,
                grade: nextGrade,
                score: {
                  ...account.score,
                  dmuReachability: updatedDmuReach,
                  total: recomputed,
                },
                icebreakerReason: dmuRes.updatedIcebreaker || account.icebreakerReason,
              });
            }

            await this.lifecycle.updateAgentState(runId, "A3", {
              state: "completed",
              activeDomain: rootDomain,
              stepIndex: 4,
              currentTool: null,
              actionSummary: dmuRes.topDmu
                ? `锁定 ${dmuRes.topDmu.fullName} (${dmuRes.topDmu.confidence}分 / ${dmuRes.topDmu.releaseGate})`
                : `完成 ${rootDomain} 验活 (${dmuRes.totalContacts} 联系人)`,
              elapsedMs: Date.now() - started,
            });

            await this.lifecycle.emit(runId, "dmu.verified", {
              domain: rootDomain,
              topDmu: dmuRes.topDmu ?? null,
              contacts: dmuRes.contacts ?? (dmuRes.topDmu ? [dmuRes.topDmu] : []),
              totalContacts: dmuRes.totalContacts,
              gateSummary: dmuRes.gateSummary ?? null,
              dmuReachability: dmuRes.dmuReachability,
            });
          }
        } catch {
          // A3 enrichment failure must not fail A2 qualification
        } finally {
          a3Scope.cleanup();
        }
      }

      return {
        rootDomain,
        stage: "qualified",
        stage1: s1,
        stage2: s2,
        account: finalAccount,
        dmuVerified,
        dmuGreenCount,
        dmuYellowCount,
        costUsd: Number(totalCost.toFixed(5)),
        tokensUsed: totalTokens,
        cacheHits: crawl.cacheHits,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const reasonText = domainScope.isTimedOut()
        ? `单站总时长超 25s 熔断 (${rootDomain})`
        : `抓取或甄别异常: ${(err as Error).message}`;
      await this.lifecycle.emit(runId, "domain.eliminated", {
        domain: rootDomain,
        stage: "guard",
        reasonCode: "dead_or_blocked",
        reasonText,
        latencyMs: Date.now() - started,
      });
      return {
        rootDomain,
        stage: "guard",
        eliminated: { reasonCode: "dead_or_blocked", reasonText },
        costUsd: 0,
        cacheHits: 0,
        latencyMs: Date.now() - started,
      };
    } finally {
      domainScope.cleanup();
    }
  }

  private async finalizePaused(
    runId: string,
    state: HunterRunState,
    checkpoint: HunterCheckpoint,
    reason?: string,
  ): Promise<HunterRunState> {
    const now = new Date().toISOString();
    const paused = HunterRunStateSchema.parse({
      ...state,
      status: "paused",
      pauseReason: reason ?? "已暂停并落盘检查点",
      updatedAt: now,
    });
    await Promise.all([
      this.saveRunState(paused),
      this.saveCheckpoint({ ...checkpoint, updatedAt: now }),
    ]);
    await this.lifecycle.updateAgentState(runId, "A2", {
      state: "paused",
      actionSummary: `已暂停（剩余 ${checkpoint.pendingDomains.length} 站待续跑）`,
    });
    this.lifecycle.flushCoalesced(runId);
    await this.lifecycle.emit(runId, "run.completed", {
      status: "paused",
      pauseReason: paused.pauseReason,
      pendingCount: checkpoint.pendingDomains.length,
      summaryMetrics: paused.funnel,
    });
    return paused;
  }

  private async finalizeCancelled(
    runId: string,
    state: HunterRunState,
    checkpoint: HunterCheckpoint,
    runStartMs: number,
  ): Promise<HunterRunState> {
    const now = new Date().toISOString();
    const cancelled = HunterRunStateSchema.parse({
      ...state,
      status: "cancelled",
      completedAt: now,
      updatedAt: now,
    });
    await Promise.all([
      this.saveRunState(cancelled),
      this.saveCheckpoint({ ...checkpoint, updatedAt: now }),
    ]);
    await this.lifecycle.updateAgentState(runId, "A2", {
      state: "idle",
      activeDomain: null,
      actionSummary: "任务已取消",
      elapsedMs: Date.now() - runStartMs,
    });
    this.lifecycle.flushCoalesced(runId);
    await this.lifecycle.emit(runId, "run.completed", {
      status: "cancelled",
      durationSec: Number(((Date.now() - runStartMs) / 1000).toFixed(2)),
      summaryMetrics: cancelled.funnel,
    });
    return cancelled;
  }

  private async emitFunnelStats(runId: string, state: HunterRunState): Promise<void> {
    const startedMs = state.startedAt ? Date.parse(state.startedAt) : Date.parse(state.createdAt);
    const elapsedSec = Number.isFinite(startedMs)
      ? Math.max(0, Math.round((Date.now() - startedMs) / 1000))
      : 0;
    const cacheSavedPct =
      state.funnel.scanned > 0
        ? Math.min(85, Math.round((state.funnel.cacheHits / Math.max(1, state.funnel.scanned)) * 100))
        : 0;
    await this.lifecycle.emit(
      runId,
      "funnel.stats",
      {
        ...state.funnel,
        peersCut: Math.max(0, state.funnel.peersCut - state.funnel.retailOrDirectoryCut),
        retailOrDirectoryCut: state.funnel.retailOrDirectoryCut,
        escalatedTinyAgent: state.funnel.escalatedJs,
        cacheSavedPct,
        elapsedSec,
      },
      { coalesceKey: "funnel.stats" },
    );
  }

  private async saveRunState(state: HunterRunState): Promise<void> {
    await ensureDir(this.runDir(state.runId));
    await atomicWriteJson(this.statePath(state.runId), state);
  }

  private async saveCheckpoint(checkpoint: HunterCheckpoint): Promise<void> {
    await ensureDir(this.runDir(checkpoint.runId));
    await atomicWriteJson(this.checkpointPath(checkpoint.runId), checkpoint);
  }

  // ==================== Read / Inspection APIs ====================

  async getRunState(runId: string): Promise<HunterRunState | null> {
    return readJsonFile(this.statePath(runId), HunterRunStateSchema);
  }

  async getCheckpoint(runId: string): Promise<HunterCheckpoint | null> {
    return readJsonFile(this.checkpointPath(runId), HunterCheckpointSchema);
  }

  async listRuns(limit = 30): Promise<HunterRunState[]> {
    const runsRoot = path.join(this.runtime.dataDir, "runs");
    if (!(await pathExists(runsRoot))) return [];
    const entries = await fs.readdir(runsRoot, { withFileTypes: true });
    const states = await Promise.all(
      entries
        .filter((e) => e.isDirectory())
        .map((e) => this.getRunState(e.name)),
    );
    return states
      .filter((s): s is HunterRunState => s !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async getRunSnapshot(runId: string): Promise<RunSnapshotView | null> {
    const state = await this.getRunState(runId);
    if (!state) return null;
    const checkpoint = await this.getCheckpoint(runId);
    const qualifiedDomains = checkpoint?.qualifiedDomains ?? [];
    const accounts = (
      await Promise.all(qualifiedDomains.map((d) => this.runtime.db.getAccount(d)))
    ).filter((a): a is AccountProfile => a !== null);
    const agentStatuses = await this.lifecycle.listAllAgentRuntimeStatuses();
    return {
      state,
      checkpoint,
      qualifiedAccounts: accounts.sort((a, b) => b.score.total - a.score.total),
      agentStatuses,
    };
  }

  async getAllAgentStatuses(): Promise<AgentRuntimeStatus[]> {
    return this.lifecycle.listAllAgentRuntimeStatuses();
  }

  async getAgentInspectorData(agentId: CoreAgentId): Promise<AgentInspectorView> {
    const [status, company, icp, feedbackRules] = await Promise.all([
      this.lifecycle.getAgentRuntimeStatus(agentId),
      this.runtime.db.getCompanyProfile(),
      this.runtime.db.getIcpProfile(),
      this.runtime.db.listFeedbackRules(),
    ]);
    const blueprint = buildAgentBlueprintSummary(agentId, {
      rootDomain: status.activeDomain ?? undefined,
      company,
      icp,
      feedbackRules,
    });
    return { status, blueprint };
  }

  async getAgentSteps(runId: string, agentId: CoreAgentId): Promise<AgentStepRecord[]> {
    return this.lifecycle.getAgentSteps(runId, agentId);
  }

  createRunSseStream(
    runId: string,
    options?: { afterSeq?: number; signal?: AbortSignal; heartbeatIntervalMs?: number },
  ): ReadableStream<Uint8Array> {
    return this.lifecycle.createRunSseStream({
      runId,
      afterSeq: options?.afterSeq,
      signal: options?.signal,
      heartbeatIntervalMs: options?.heartbeatIntervalMs,
    });
  }
}

function mapReasonToScannedVerdict(reasonCode: Stage1ReasonCode): ScannedDomainVerdict {
  switch (reasonCode) {
    case "dead_or_blocked":
    case "dns_failed":
    case "parked_domain":
      return "dead_site";
    case "peer_factory":
      return "peer_factory";
    case "b2c_retail":
      return "b2c_shop";
    case "directory_noise":
      return "directory_noise";
    default:
      return "out_of_scope";
  }
}
