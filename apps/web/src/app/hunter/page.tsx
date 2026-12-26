"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Sparkles } from "lucide-react";
import type {
  AgentId,
  EliminatedDomainItem,
  HunterRunConfig,
  QualifiedBuyerCard,
  RunSessionSnapshot,
} from "@/lib/hunter/types";
import { createDefaultHunterConfig } from "@/lib/hunter/query-pack";
import {
  applyHunterSseEvent,
  createInitialSnapshot,
  downloadBuyersExport,
  HunterRunController,
  loadPersistedHunterSession,
  pushBuyerToDestination,
  savePersistedHunterSession,
  submitHunterFeedbackPatch,
} from "@/lib/hunter/hunter-client";
import { TaskLauncherPanel } from "@/components/hunter/TaskLauncherPanel";
import { FunnelTelemetryBar } from "@/components/hunter/FunnelTelemetryBar";
import { ReActStreamPane } from "@/components/hunter/ReActStreamPane";
import { BuyerCardPool } from "@/components/hunter/BuyerCardPool";
import { EvidenceDrawer } from "@/components/hunter/EvidenceDrawer";
import { AgentTopologyCanvas } from "@/components/agent-canvas/AgentTopologyCanvas";
import { AgentInspectorModal } from "@/components/agent-canvas/AgentInspectorModal";
import { PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Page 04 · Scene 1 Flagship Workbench:「关键词拓客实时滚屏工作台」
   - Task Launcher + Native-Language Query Pack Builder (p.5 highlight)
   - Collapsible Compact Multi-Agent Packet Topology Bar + Agent Inspector Modal
   - Animated 5-Tile Live Funnel Telemetry + Proportional Allocation Ribbon
   - Left Column (5/12): Live ReAct Stream + Collapsible Eliminated Noise Drawer
   - Right Column (7/12): A/B Qualified Buyer Card Pool + Verbatim Evidence Drawer
   - Lossless Refresh Replay via sessionStorage + Last-Event-ID SSE Support
   ========================================================================== */

export default function HunterWorkbenchPage() {
  const controllerRef = useRef<HunterRunController | null>(null);
  const [snapshot, setSnapshot] = useState<RunSessionSnapshot>(() =>
    createInitialSnapshot(createDefaultHunterConfig())
  );
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [showTopology, setShowTopology] = useState(true);
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [evidenceBuyerDomain, setEvidenceBuyerDomain] = useState<string | null>(null);
  const [inspectedAgent, setInspectedAgent] = useState<AgentId | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  // Hydrate persisted session on mount (zero-loss on page reload)
  useEffect(() => {
    controllerRef.current = new HunterRunController();
    const restored = loadPersistedHunterSession();
    if (restored) {
      setSnapshot(restored.status === "running" ? { ...restored, status: "paused" } : restored);
    }
    return () => {
      controllerRef.current?.stop();
    };
  }, []);

  // Persist snapshot on state transitions
  useEffect(() => {
    if (snapshot.lastSeq > 0 || snapshot.buyers.length > 0) {
      savePersistedHunterSession(snapshot);
    }
  }, [snapshot]);

  const handleConfigChange = useCallback((nextConfig: HunterRunConfig) => {
    setSnapshot((prev) => ({
      ...prev,
      config: nextConfig,
      funnel: {
        ...prev.funnel,
        targetCount: nextConfig.targetCount,
        budgetUsd: nextConfig.budgetUsd,
      },
    }));
  }, []);

  const handleStartRun = useCallback(async () => {
    const controller = controllerRef.current ?? new HunterRunController();
    controllerRef.current = controller;
    controller.setSpeed(speed);

    const cfg = snapshot.config;
    const fresh = createInitialSnapshot(cfg);
    setSelectedDomains([]);
    setEvidenceBuyerDomain(null);
    setSnapshot({ ...fresh, status: "running" });

    const { runId, mode } = await controller.start(cfg, (env) => {
      setSnapshot((prev) => applyHunterSseEvent(prev, env));
    });

    setSnapshot((prev) => ({
      ...prev,
      runId,
      modeUsed: mode,
    }));
  }, [snapshot.config, speed]);

  const handlePause = useCallback(async () => {
    await controllerRef.current?.pause();
    setSnapshot((prev) => ({
      ...prev,
      status: "paused",
      agents: {
        ...prev.agents,
        A2: {
          ...prev.agents.A2,
          state: "paused",
          actionSummary: "已落盘 checkpoint.json · 等待恢复",
        },
        A3: {
          ...prev.agents.A3,
          state: "paused",
          actionSummary: "检查点已保存 · 随时无缝续跑",
        },
      },
    }));
    showToast("已安全落盘 checkpoint.json 并暂停扫描，点击继续可无缝断点续跑");
  }, [showToast]);

  const handleResume = useCallback(async () => {
    await controllerRef.current?.resume();
    setSnapshot((prev) => ({ ...prev, status: "running" }));
    showToast("已从 checkpoint.json 恢复并发扫描");
  }, [showToast]);

  const handleCancel = useCallback(async () => {
    await controllerRef.current?.cancel();
    showToast("任务已安全终止，已产出真买家与缓存台账均已留存");
  }, [showToast]);

  const handleToggleSpeed = useCallback(() => {
    const next: 1 | 2 = speed === 1 ? 2 : 1;
    setSpeed(next);
    controllerRef.current?.setSpeed(next);
    showToast(next === 2 ? "已切换至 2x 录屏演示加速节奏" : "已恢复 1x 实时节奏");
  }, [speed, showToast]);

  const handlePushDestination = useCallback(
    async (buyer: QualifiedBuyerCard, destination: "outreach" | "radar") => {
      const res = await pushBuyerToDestination(buyer, destination);
      setSnapshot((prev) => ({
        ...prev,
        buyers: prev.buyers.map((b) =>
          b.domain === buyer.domain
            ? {
                ...b,
                sentToOutreach: destination === "outreach" ? true : b.sentToOutreach,
                addedToRadar: destination === "radar" ? true : b.addedToRadar,
              }
            : b
        ),
        agents: {
          ...prev.agents,
          ...(destination === "outreach"
            ? {
                A6: {
                  ...prev.agents.A6,
                  state: "queued",
                  activeDomain: buyer.domain,
                  actionSummary: `已入队 D0 开发信 · ${buyer.companyName}`,
                  updatedAt: new Date().toISOString(),
                },
              }
            : {
                A5: {
                  ...prev.agents.A5,
                  state: "queued",
                  activeDomain: buyer.domain,
                  actionSummary: `已加入 Watchlist 监控 · ${buyer.domain}`,
                  updatedAt: new Date().toISOString(),
                },
              }),
        },
      }));
      showToast(
        destination === "outreach"
          ? `已将 ${buyer.companyName} 送入 08 触达发信看板${res.syncedBackend ? "（已落盘 data/companies/）" : ""}`
          : `已将 ${buyer.companyName} 加入 09 大客户监控雷达${res.syncedBackend ? "（已同步 Watchlist）" : ""}`
      );
    },
    [showToast]
  );

  const handleBatchPush = useCallback(
    async (destination: "outreach" | "radar", onlySelected = false) => {
      const targetList = onlySelected
        ? snapshot.buyers.filter((b) => selectedDomains.includes(b.domain))
        : snapshot.buyers;
      if (targetList.length === 0) return;
      await Promise.all(targetList.map((b) => pushBuyerToDestination(b, destination)));
      const domainSet = new Set(targetList.map((b) => b.domain));
      setSnapshot((prev) => ({
        ...prev,
        buyers: prev.buyers.map((b) =>
          domainSet.has(b.domain)
            ? {
                ...b,
                sentToOutreach: destination === "outreach" ? true : b.sentToOutreach,
                addedToRadar: destination === "radar" ? true : b.addedToRadar,
              }
            : b
        ),
      }));
      showToast(
        destination === "outreach"
          ? `已批量将 ${targetList.length} 家真买家送入 08 触达队列`
          : `已批量将 ${targetList.length} 家真买家加入 09 大客户监控雷达`
      );
    },
    [snapshot.buyers, selectedDomains, showToast]
  );

  const handleReportFalseNegative = useCallback(
    async (item: EliminatedDomainItem) => {
      await submitHunterFeedbackPatch({
        domain: item.domain,
        companyName: item.companyHint,
        kind: "false_negative",
        note: `误杀纠偏：原淘汰理由「${item.reasonText}」，人工复核应保留`,
      });
      setSnapshot((prev) => ({
        ...prev,
        eliminated: prev.eliminated.map((e) =>
          e.id === item.id ? { ...e, feedbackSubmitted: true } : e
        ),
      }));
      showToast(`已将 ${item.domain} 误杀纠偏补丁写入 data/icp/feedback-rules.json`);
    },
    [showToast]
  );

  const handleFlagFalsePositive = useCallback(
    async (buyer: QualifiedBuyerCard) => {
      await submitHunterFeedbackPatch({
        domain: buyer.domain,
        companyName: buyer.companyName,
        kind: "false_positive",
        note: `误放纠偏：人工标记 ${buyer.domain} (${buyer.channelTierLabel}) 非目标买家`,
      });
      setSnapshot((prev) => ({
        ...prev,
        buyers: prev.buyers.map((b) =>
          b.domain === buyer.domain ? { ...b, flaggedFalsePositive: true } : b
        ),
      }));
      showToast(`已标记 ${buyer.companyName} 为误放并沉淀至 feedback-rules.json`);
    },
    [showToast]
  );

  const activeEvidenceBuyer = evidenceBuyerDomain
    ? snapshot.buyers.find((b) => b.domain === evidenceBuyerDomain) ?? null
    : null;

  return (
    <div className="space-y-4 animate-reveal">
      {/* Floating Action Toast */}
      {toast && (
        <div className="fixed bottom-5 right-6 z-40 flex items-center gap-2 rounded-[9px] border border-[var(--sage-border)] bg-[var(--ink-primary)] px-4 py-2.5 text-[12.5px] font-medium text-[#faf9f5] shadow-lg animate-reveal">
          <CheckCircle2 className="h-4 w-4 text-[#86c697] shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* 1. Task Launch & Native-Language Query Pack Bar */}
      <TaskLauncherPanel
        config={snapshot.config}
        status={snapshot.status}
        modeUsed={snapshot.modeUsed}
        speed={speed}
        buyerCount={snapshot.buyers.length}
        onChangeConfig={handleConfigChange}
        onStart={handleStartRun}
        onPause={handlePause}
        onResume={handleResume}
        onCancel={handleCancel}
        onToggleSpeed={handleToggleSpeed}
        onExport={(fmt) => {
          downloadBuyersExport(snapshot.buyers, fmt);
          showToast(`已导出 ${snapshot.buyers.length} 家真买家为 ${fmt.toUpperCase()} 文件`);
        }}
        onBatchPush={(dest) => handleBatchPush(dest, false)}
        showTopology={showTopology}
        onToggleTopology={() => setShowTopology((v) => !v)}
      />

      {/* 2. Collapsible Compact Multi-Agent Packet Topology Bar (A1 -> A2 -> A3) */}
      {showTopology && (
        <AgentTopologyCanvas
          variant="compact"
          agents={snapshot.agents}
          packets={snapshot.packets}
          activeRunLabel={snapshot.runId ? `run: ${snapshot.runId}` : "A1–A3 就绪"}
          onSelectAgent={(aid) => setInspectedAgent(aid)}
        />
      )}

      {/* 3. Live Animated Funnel Telemetry Strip */}
      <FunnelTelemetryBar
        funnel={snapshot.funnel}
        status={snapshot.status}
        budgetAlert={snapshot.budgetAlert}
      />

      {/* Completion Victory Banner */}
      {snapshot.status === "completed" && snapshot.buyers.length > 0 && (
        <div className="rounded-[10px] border border-[var(--sage-border)] bg-gradient-to-r from-[var(--sage-tint)] via-white to-[var(--clay-tint)]/55 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 animate-reveal">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Sparkles className="h-4 w-4 text-[var(--clay-600)]" />
            <span className="font-bold text-[var(--ink-primary)]">
              本轮深潜战报：{snapshot.funnel.scanned} 站 → 留存 {snapshot.buyers.length} 家 A/B 级真买家
            </span>
            <PillBadge tone="sage" className="font-mono-code text-[11px]">
              DMU 绿标直发 {snapshot.funnel.dmuGreenCount} 家
            </PillBadge>
            <PillBadge tone="clay" className="font-mono-code text-[11px]">
              实耗 ${snapshot.funnel.spentUsd.toFixed(4)} · 缓存省钱 {snapshot.funnel.cacheSavedPct}%
            </PillBadge>
          </div>
          <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
            events.jsonl seq #{snapshot.lastSeq} · 刷新页面零丢失
          </span>
        </div>
      )}

      {/* 4. Signature Dual-Pane Arena (Left 5/12 ReAct Stream | Right 7/12 Qualified Buyer Cards) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-5">
          <ReActStreamPane
            logs={snapshot.streamLogs}
            eliminated={snapshot.eliminated}
            status={snapshot.status}
            onReportFalseNegative={handleReportFalseNegative}
          />
        </div>

        <div className="xl:col-span-7">
          <BuyerCardPool
            buyers={snapshot.buyers}
            status={snapshot.status}
            selectedDomains={selectedDomains}
            onToggleSelect={(domain) =>
              setSelectedDomains((prev) =>
                prev.includes(domain) ? prev.filter((d) => d !== domain) : [...prev, domain]
              )
            }
            onSelectAll={setSelectedDomains}
            onOpenEvidence={(buyer) => setEvidenceBuyerDomain(buyer.domain)}
            onPushOutreach={(buyer) => handlePushDestination(buyer, "outreach")}
            onAddRadar={(buyer) => handlePushDestination(buyer, "radar")}
            onFlagFalsePositive={handleFlagFalsePositive}
            onExportSelected={(fmt) => {
              const subset = snapshot.buyers.filter((b) => selectedDomains.includes(b.domain));
              downloadBuyersExport(subset.length > 0 ? subset : snapshot.buyers, fmt);
              showToast(`已导出 ${subset.length || snapshot.buyers.length} 家真买家为 ${fmt.toUpperCase()}`);
            }}
            onBatchPushSelected={(dest) => handleBatchPush(dest, true)}
          />
        </div>
      </div>

      {/* 5. Slide-Over Verbatim Original Evidence & DMU 360° Drawer */}
      <EvidenceDrawer
        buyer={activeEvidenceBuyer}
        onClose={() => setEvidenceBuyerDomain(null)}
        onPushOutreach={(buyer) => handlePushDestination(buyer, "outreach")}
        onAddRadar={(buyer) => handlePushDestination(buyer, "radar")}
      />

      {/* 6. Agent Runtime Inspector Modal (Triggered by clicking A1–A6 nodes) */}
      <AgentInspectorModal
        agentId={inspectedAgent}
        status={inspectedAgent ? snapshot.agents[inspectedAgent] : null}
        steps={inspectedAgent ? snapshot.agentSteps[inspectedAgent] : []}
        onClose={() => setInspectedAgent(null)}
      />
    </div>
  );
}
