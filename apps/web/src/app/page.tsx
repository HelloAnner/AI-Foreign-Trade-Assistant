"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Building2,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  Database,
  Flame,
  Inbox,
  PlugZap,
  QrCode,
  Radar,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import {
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
  ScoreRing,
} from "@/components/ui/primitives";
import { DashboardSkeleton } from "@/components/ui/skeletons";
import {
  AGENT_STATE_VISUALS,
  AgentTopologyCanvas,
} from "@/components/agent-canvas/AgentTopologyCanvas";
import { AgentInspectorModal } from "@/components/agent-canvas/AgentInspectorModal";
import { ConversionFunnelPanel } from "@/components/dashboard/ConversionFunnelPanel";
import { ExpoChannelRoiPanel } from "@/components/dashboard/ExpoChannelRoiPanel";
import { CommandActionAndFeedPanel } from "@/components/dashboard/CommandActionAndFeedPanel";
import { fetchDashboardOverview } from "@/lib/dashboard/client";
import type { DashboardOverviewData } from "@/lib/dashboard/types";
import { AGENT_INSPECTOR_SPECS, createInitialAgentStatuses } from "@/lib/hunter/demo-scenarios";
import { loadPersistedHunterSession } from "@/lib/hunter/hunter-client";
import type {
  AgentId,
  AgentPacketEvent,
  AgentRuntimeStatus,
  AgentStepRecord,
} from "@/lib/hunter/types";

const AGENT_IDS: AgentId[] = ["A1", "A2", "A3", "A4", "A5", "A6"];

export default function CommandConsolePage() {
  const {
    supplier,
    icp,
    supplierDiagnostics,
    connectedChannelCount,
    totalEnabledChannels,
  } = useWorkspace();

  const [overview, setOverview] = useState<DashboardOverviewData | null>(null);
  const [backendLive, setBackendLive] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [expandTopology, setExpandTopology] = useState(false);

  const [heroAgents, setHeroAgents] = useState<Record<AgentId, AgentRuntimeStatus>>(() => {
    const base = createInitialAgentStatuses(null);
    base.A1.state = "completed";
    base.A1.stepIndex = 4;
    base.A1.actionSummary = "母语扩词去重 · 交付 168 候选域";
    base.A2.state = "calling_tool";
    base.A2.activeDomain = "vortex-valves.de";
    base.A2.stepIndex = 3;
    base.A2.currentTool = "http_fetch_md";
    base.A2.actionSummary = "TinyFetch 3页快筛 · 过滤 62.5% 噪音";
    base.A3.state = "completed";
    base.A3.activeDomain = "vortex-valves.de";
    base.A3.stepIndex = 3;
    base.A3.actionSummary = "Reacher G3 验活 · 86% 绿标放行";
    base.A4.state = "completed";
    base.A4.stepIndex = 2;
    base.A4.actionSummary = "30张名片 3min 入库 · 6份 55s PDF";
    base.A5.state = "thinking";
    base.A5.activeDomain = "bernd-armaturenbau.de";
    base.A5.stepIndex = 2;
    base.A5.actionSummary = "20站 100% L1 零误报 · 2 红标飞书卡";
    base.A6.state = "streaming_output";
    base.A6.activeDomain = "vortex-valves.de";
    base.A6.stepIndex = 2;
    base.A6.actionSummary = "IMAP 38s 熔断 · 高意向回复草稿就绪";
    return base;
  });
  const [heroSteps, setHeroSteps] = useState<Record<AgentId, AgentStepRecord[]>>({
    A1: [],
    A2: [],
    A3: [],
    A4: [],
    A5: [],
    A6: [],
  });
  const [heroPackets, setHeroPackets] = useState<AgentPacketEvent[]>([]);
  const [inspectedAgent, setInspectedAgent] = useState<AgentId | null>(null);

  const loadOverview = async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const res = await fetchDashboardOverview();
      setOverview(res.overview);
      setBackendLive(res.backendLive);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadOverview(false);
    const saved = loadPersistedHunterSession();
    if (saved && saved.lastSeq > 0) {
      setHeroAgents(saved.agents);
      setHeroSteps(saved.agentSteps);
      setHeroPackets(saved.packets);
    }
  }, []);

  if (!overview) {
    return <DashboardSkeleton />;
  }

  const dmuCount = icp.dmuRoles.filter(
    (r) => r.enabled && r.priority !== "AVOID_GATEKEEPER"
  ).length;

  return (
    <div className="space-y-4 animate-reveal">
      {/* Compact Live Multi-Agent Ribbon (Expandable to Full A1-A6 Hero Canvas) */}
      <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/75 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink-primary)] shrink-0">
            <span className="h-2 w-2 rounded-full bg-[var(--sage-500)] animate-live-dot" />
            Pi Agent 六协同引擎在线
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {AGENT_IDS.map((aid) => {
              const st = heroAgents[aid];
              const vis = AGENT_STATE_VISUALS[st.state];
              const spec = AGENT_INSPECTOR_SPECS[aid];
              return (
                <button
                  key={aid}
                  type="button"
                  onClick={() => setInspectedAgent(aid)}
                  title={`${aid} ${spec.nameZh}：${st.actionSummary}（点击透视运行轨迹）`}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-white px-2 py-0.5 text-[11px] hover:border-[var(--clay-500)] transition-colors cursor-pointer"
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: vis.ringStroke }}
                  />
                  <span className="font-mono-code font-bold text-[var(--ink-primary)]">{aid}</span>
                  <span className="hidden 2xl:inline text-[var(--ink-muted)] max-w-[92px] truncate">
                    {spec.nameZh.replace(" Agent", "")}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PillBadge tone={backendLive ? "sage" : "cobalt"} className="font-mono-code text-[10.5px]">
            <Activity className="h-3 w-3" />
            {overview.dataMode === "live"
              ? "全链路实时直连"
              : overview.dataMode === "hybrid"
              ? "实盘 + 演示融合"
              : "录屏演练模式"}
          </PillBadge>
          <button
            type="button"
            onClick={() => void loadOverview(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-white px-2 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            title="立即刷新大屏聚合指标"
          >
            <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => setExpandTopology((v) => !v)}
            className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-stage)] cursor-pointer"
          >
            {expandTopology ? "收起拓扑画布" : "展开六节点拓扑"}
            {expandTopology ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Expandable Full-Width Multi-Agent Live Packet Canvas */}
      {expandTopology && (
        <div className="animate-reveal">
          <AgentTopologyCanvas
            variant="hero"
            agents={heroAgents}
            packets={heroPackets}
            onSelectAgent={(aid) => setInspectedAgent(aid)}
          />
        </div>
      )}

      {/* Executive 4-Tile KPI Strip (Visible immediately above the fold on 1440×900) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <Link href="/hunter" className="group block">
          <EditorialCard className="p-3.5 h-full flex flex-col justify-between group-hover:border-[var(--sage-500)] transition-colors">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">
                全入口扫描 &amp; 三级缓存降本
              </span>
              <PillBadge tone="sage" className="font-mono-code text-[10px]">
                降本 88%
              </PillBadge>
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono-code text-[24px] font-bold text-[var(--ink-primary)] leading-none">
                {overview.kpis.totalScanned}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                候选站 · ${overview.kpis.costPer100SitesUsd.toFixed(2)}/100站
              </span>
            </div>
            <div className="mt-1.5 text-[11px] text-[var(--ink-secondary)]">
              本地缓存跳过 <strong>{overview.kpis.cacheHitSavedCount}</strong> 站 · 实省{" "}
              <span className="font-mono-code font-semibold text-[var(--sage-600)]">
                ${overview.kpis.cacheSavedUsd.toFixed(1)}
              </span>
            </div>
          </EditorialCard>
        </Link>

        <Link href="/customers" className="group block">
          <EditorialCard className="p-3.5 h-full flex flex-col justify-between group-hover:border-[var(--cobalt-500)] transition-colors">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">
                A/B 级真买家 &amp; DMU 绿标
              </span>
              <PillBadge tone="cobalt" className="font-mono-code text-[10px]">
                {overview.kpis.dmuGreenRatePct}% 验活
              </PillBadge>
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono-code text-[24px] font-bold text-[var(--ink-primary)] leading-none">
                {overview.kpis.trueBuyersAB}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                家 A/B 真买家 / 总库 {overview.kpis.totalAccounts}
              </span>
            </div>
            <div className="mt-1.5 text-[11px] text-[var(--ink-secondary)]">
              已锁定 {dmuCount} 类核心采购决策人 · 附官网 URL 原文证据
            </div>
          </EditorialCard>
        </Link>

        <Link href="/outreach" className="group block">
          <EditorialCard className="p-3.5 h-full flex flex-col justify-between group-hover:border-[var(--clay-500)] transition-colors">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">
                去 AI 腔触达 &amp; 防垃圾箱护栏
              </span>
              <PillBadge
                tone={overview.kpis.hardBounceRatePct < 2.5 ? "sage" : "crimson"}
                className="font-mono-code text-[10px]"
              >
                退信 {overview.kpis.hardBounceRatePct}%
              </PillBadge>
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono-code text-[24px] font-bold text-[var(--ink-primary)] leading-none">
                {overview.kpis.outreachSentCount}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                封已发 · {overview.kpis.pendingDraftCount} 封待审
              </span>
            </div>
            <div className="mt-1.5 text-[11px] text-[var(--ink-secondary)]">
              6 语种 PDF 自动挂件 · 180–480s 时区节流发信
            </div>
          </EditorialCard>
        </Link>

        <Link href="/outreach?view=inbox" className="group block">
          <EditorialCard className="p-3.5 h-full flex flex-col justify-between border-[var(--clay-border)] bg-[var(--clay-tint)]/22 group-hover:border-[var(--clay-500)] transition-colors">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[var(--clay-700)]">
                IMAP 有效回复 &amp; 高意向询盘
              </span>
              <PillBadge tone="clay" className="font-mono-code text-[10px]">
                <Flame className="h-2.5 w-2.5" />
                {overview.kpis.unreadInboxCount} 未读
              </PillBadge>
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono-code text-[24px] font-bold text-[var(--clay-700)] leading-none">
                {overview.kpis.highIntentCount}
              </span>
              <span className="text-[12px] text-[var(--ink-secondary)]">
                高意向 RFQ / {overview.kpis.validRepliesCount} 有效回复
              </span>
            </div>
            <div className="mt-1.5 text-[11px] font-medium text-[var(--clay-700)] inline-flex items-center gap-1">
              <span>90s 硬熔断 D3/D7 · 进入收件箱一键采纳草稿</span>
              <ArrowRight className="h-3 w-3 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </EditorialCard>
        </Link>
      </div>

      {/* Main 12-Col Above-the-Fold Split: Funnel + Expo ROI (Left 7) | Todos + Live Feed (Right 5) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-7 space-y-4">
          <ConversionFunnelPanel
            stages={overview.funnel}
            cacheSavedUsd={overview.kpis.cacheSavedUsd}
            hardBounceRatePct={overview.kpis.hardBounceRatePct}
          />
          <ExpoChannelRoiPanel
            channels={overview.channelRoi}
            expoMetrics={overview.expoMetrics}
          />
        </div>

        <div className="xl:col-span-5">
          <CommandActionAndFeedPanel
            todos={overview.todos}
            activities={overview.activities}
            unreadInboxCount={overview.kpis.unreadInboxCount}
            activeRadarAlerts={overview.kpis.activeRadarAlerts}
          />
        </div>
      </div>

      {/* Bottom Executive Strip: High-Value DMU Verification + S0 Weaponry Readiness */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Featured DMU Buyers (All emails protected by MaskedText) */}
        <EditorialCard className="xl:col-span-8 p-4 space-y-3 bg-white">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-[var(--cobalt-600)]" />
              <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
                高价值采购决策人（DMU）验活与回信实况
              </h2>
            </div>
            <Link
              href="/customers"
              className="text-[12px] font-semibold text-[var(--cobalt-600)] hover:underline inline-flex items-center gap-1"
            >
              查看 07 · 客户库与分布 <ArrowRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="divide-y divide-[var(--border-hairline)] rounded-[8px] border border-[var(--border-hairline)] overflow-hidden">
            {overview.featuredBuyers.map((lead) => (
              <Link
                key={lead.rootDomain}
                href={lead.href}
                className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 bg-white px-3.5 py-2.5 hover:bg-[var(--surface-stage)] transition-colors"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-bold text-[var(--ink-primary)]">
                      {lead.companyName}
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                      {lead.rootDomain}
                    </span>
                    <PillBadge tone="neutral">{lead.countryLabel}</PillBadge>
                    <PillBadge tone="cobalt" className="text-[10px]">
                      {lead.roleLabel}
                    </PillBadge>
                  </div>
                  <div className="text-[12px] text-[var(--ink-secondary)] flex flex-wrap items-center gap-2">
                    <span>
                      DMU：<strong>{lead.dmuName}</strong> · {lead.dmuTitle}
                    </span>
                    <span className="text-[var(--border-strong)]">|</span>
                    <MaskedText value={lead.email} kind="email" mono className="text-[11.5px]" />
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <ConfidenceGateBadge score={lead.confidence} />
                  <PillBadge tone={lead.statusTone}>{lead.statusLabel}</PillBadge>
                </div>
              </Link>
            ))}
          </div>
        </EditorialCard>

        {/* S0 Readiness & Quick Workbench Shortcuts */}
        <EditorialCard className="xl:col-span-4 p-4 space-y-3 bg-[var(--surface-stone)]/55">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--ink-primary)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                S0 武器库与通道就绪度
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
                {supplier.assets.length} 份 PDF 书架 ·{" "}
                {supplier.certifications.filter((c) => c.verified).length} 项出口认证 ·{" "}
                <span className="font-mono-code text-[var(--sage-600)] font-semibold">
                  {connectedChannelCount}/{totalEnabledChannels} 绿灯
                </span>
              </div>
            </div>
            <ScoreRing score={supplierDiagnostics.score} size={56} strokeWidth={5.5} label="S0-A" />
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11.5px]">
            {[
              { href: "/company", label: "02 · 我方画像", icon: Building2 },
              { href: "/icp", label: "03 · DMU 策略", icon: Crosshair },
              { href: "/hunter", label: "04 · 母语拓客", icon: Compass },
              { href: "/expo", label: "05 · 展会 55s", icon: QrCode },
              { href: "/outreach?view=inbox", label: "收件箱 · RFQ", icon: Inbox },
              { href: "/radar", label: "09 · 大客雷达", icon: Radar },
              { href: "/outreach", label: "08 · 发信看板", icon: Send },
              { href: "/providers", label: "10 · 接口测活", icon: PlugZap },
            ].map((m) => {
              const Icon = m.icon;
              return (
                <Link
                  key={m.href}
                  href={m.href}
                  className="flex items-center gap-1.5 rounded-[7px] border border-[var(--border-hairline)] bg-white px-2.5 py-1.5 font-medium text-[var(--ink-secondary)] hover:border-[var(--clay-500)] hover:text-[var(--ink-primary)] transition-colors"
                >
                  <Icon className="h-3.5 w-3.5 text-[var(--ink-muted)] shrink-0" />
                  <span className="truncate">{m.label}</span>
                </Link>
              );
            })}
          </div>

          <div className="pt-1 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
              录屏隐私脱敏 (⌘⇧M) 全站护航
            </span>
            <span className="inline-flex items-center gap-1 font-mono-code">
              <Database className="h-3 w-3" />
              data/
            </span>
          </div>
        </EditorialCard>
      </div>

      {/* Agent Runtime Inspector Modal */}
      <AgentInspectorModal
        agentId={inspectedAgent}
        status={inspectedAgent ? heroAgents[inspectedAgent] : null}
        steps={inspectedAgent ? heroSteps[inspectedAgent] : []}
        onClose={() => setInspectedAgent(null)}
      />
    </div>
  );
}
