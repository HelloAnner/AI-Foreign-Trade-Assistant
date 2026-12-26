"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Building2,
  Compass,
  Crosshair,
  Database,
  PlugZap,
  QrCode,
  Radar,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import {
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
  ScoreRing,
} from "@/components/ui/primitives";
import { AgentTopologyCanvas } from "@/components/agent-canvas/AgentTopologyCanvas";
import { AgentInspectorModal } from "@/components/agent-canvas/AgentInspectorModal";
import { createInitialAgentStatuses } from "@/lib/hunter/demo-scenarios";
import { loadPersistedHunterSession } from "@/lib/hunter/hunter-client";
import type { AgentId, AgentPacketEvent, AgentRuntimeStatus, AgentStepRecord } from "@/lib/hunter/types";

const FUNNEL_STAGES = [
  { label: "原始候选域名", count: 100, pct: 100, note: "多语种母语搜索", tone: "bg-[var(--surface-mat)]" },
  { label: "缓存命中省钱跳过", count: 28, pct: 28, note: "data/cache/ 零 Token", tone: "bg-[var(--sage-tint)]" },
  { label: "快筛淘汰同行/死站", count: 57, pct: 57, note: "TinyFetch 3 页直取", tone: "bg-[var(--surface-stone)]" },
  { label: "A/B 级真买家入库", count: 15, pct: 15, note: "附原文 URL 证据", tone: "bg-[var(--cobalt-tint)]" },
  { label: "DMU 85+ 验活直发", count: 12, pct: 12, note: "硬退信 < 2.5%", tone: "bg-[var(--clay-tint)]" },
  { label: "高意向回信硬熔断", count: 3, pct: 3, note: "自动取消 D3/D7", tone: "bg-[var(--cobalt-500)] text-white" },
];

const FEATURED_DMU_LEADS = [
  {
    company: "VortexValves GmbH",
    domain: "vortex-valves.de",
    country: "DE · DACH",
    role: "Brand Owner 品牌商",
    dmuName: "Klaus Weber",
    dmuTitle: "Head of Procurement (Einkaufsleiter)",
    email: "k.weber@vortex-valves.de",
    confidence: 94,
    status: "已回信熔断 · 要 316L 样品",
    statusTone: "cobalt" as const,
  },
  {
    company: "NordicFlow Systems AB",
    domain: "nordic-flow.se",
    country: "SE · EU-27",
    role: "Regional Distributor 区域总代",
    dmuName: "Erik Lindqvist",
    dmuTitle: "Category Manager (Valves)",
    email: "e.lindqvist@nordic-flow.se",
    confidence: 92,
    status: "D0 已发 · D3 倒计时 42h",
    statusTone: "clay" as const,
  },
  {
    company: "AlpenFlow Armaturen GmbH",
    domain: "alpenflow-armaturen.at",
    country: "AT · DACH",
    role: "OEM/ODM 贴牌商",
    dmuName: "Markus Gruber",
    dmuTitle: "Global Sourcing Lead",
    email: "m.gruber@alpenflow-armaturen.at",
    confidence: 74,
    status: "Catch-All 标黄待人工核验",
    statusTone: "amber" as const,
  },
];

export default function CommandConsolePage() {
  const {
    supplier,
    icp,
    supplierDiagnostics,
    connectedChannelCount,
    totalEnabledChannels,
  } = useWorkspace();

  const dmuCount = icp.dmuRoles.filter(
    (r) => r.enabled && r.priority !== "AVOID_GATEKEEPER"
  ).length;

  const [heroAgents, setHeroAgents] = useState<Record<AgentId, AgentRuntimeStatus>>(() => {
    const base = createInitialAgentStatuses(null);
    base.A1.state = "completed";
    base.A1.stepIndex = 4;
    base.A1.actionSummary = "已扩词去重 · 交付 50 德企域至 A2";
    base.A2.state = "calling_tool";
    base.A2.activeDomain = "vortex-valves.de";
    base.A2.stepIndex = 3;
    base.A2.currentTool = "http_fetch_md";
    base.A2.actionSummary = "tool: /impressum · 3/8 (零费直取)";
    base.A3.state = "thinking";
    base.A3.activeDomain = "vortex-valves.de";
    base.A3.stepIndex = 2;
    base.A3.actionSummary = "Reacher G3 验活 · k.weber 96分绿标";
    base.A6.state = "streaming_output";
    base.A6.activeDomain = "nordic-flow.se";
    base.A6.stepIndex = 2;
    base.A6.actionSummary = "D0 去 AI 腔草稿就绪 · 85+ 闸门放行";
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

  useEffect(() => {
    const saved = loadPersistedHunterSession();
    if (saved && saved.lastSeq > 0) {
      setHeroAgents(saved.agents);
      setHeroSteps(saved.agentSteps);
      setHeroPackets(saved.packets);
    }
  }, []);

  return (
    <div className="space-y-5 animate-reveal">
      {/* Full-Width Hero: Multi-Agent Live Packet Collaboration Canvas (WDWNFAXK Section 5.3) */}
      <AgentTopologyCanvas
        variant="hero"
        agents={heroAgents}
        packets={heroPackets}
        onSelectAgent={(aid) => setInspectedAgent(aid)}
      />

      {/* Top Executive KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <EditorialCard className="p-4 flex items-center justify-between">
          <div>
            <div className="text-[11.5px] font-medium text-[var(--ink-muted)]">我方企业武器库（S0-A）</div>
            <div className="mt-1 font-mono-code text-[24px] font-bold text-[var(--ink-primary)]">
              {supplierDiagnostics.score}
              <span className="text-[13px] font-normal text-[var(--ink-muted)]"> / 100</span>
            </div>
            <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
              {supplier.assets.length} 份 PDF 书架 ·{" "}
              {supplier.certifications.filter((c) => c.verified).length} 项认证点亮
            </div>
          </div>
          <ScoreRing score={supplierDiagnostics.score} size={64} strokeWidth={6} label="S0-A" />
        </EditorialCard>

        <EditorialCard className="p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">目标客群与 DMU（S0-B）</span>
            <PillBadge tone="cobalt">8 维就绪</PillBadge>
          </div>
          <div className="mt-1 font-mono-code text-[24px] font-bold text-[var(--ink-primary)]">
            {dmuCount} <span className="text-[13px] font-normal text-[var(--ink-muted)]">类 DMU 决策人</span>
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
            覆盖 {icp.targetBlocs.slice(0, 3).join(" / ")} · {icp.blacklistChannelTiers.length} 项硬黑名单
          </div>
        </EditorialCard>

        <EditorialCard className="p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">三级缓存省钱与百站成本</span>
            <PillBadge tone="sage">降本 88%</PillBadge>
          </div>
          <div className="mt-1 font-mono-code text-[24px] font-bold text-[var(--ink-primary)]">
            $0.14 <span className="text-[13px] font-normal text-[var(--ink-muted)]">/ 100 站</span>
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
            本地 data/cache/ 命中跳过率 28% · 硬退信 1.4%
          </div>
        </EditorialCard>

        <EditorialCard className="p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">多 Provider 通道健康</span>
            <PillBadge tone="sage" className="font-mono-code">
              {connectedChannelCount}/{totalEnabledChannels} 绿灯
            </PillBadge>
          </div>
          <div className="mt-1 font-mono-code text-[24px] font-bold text-[var(--ink-primary)]">
            100% <span className="text-[13px] font-normal text-[var(--ink-muted)]">无 Playwright</span>
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
            pi-ai 双模型 · TinyFish 三池 · IMAP 90s 熔断
          </div>
        </EditorialCard>
      </div>

      {/* Main 12-Col Split: Workflow Setup Cards + Full Funnel + DMU Highlights */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-8 space-y-4">
          {/* S0 Quick Launch Strip (D1 Core Deliverables) */}
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--clay-600)]" />
                <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
                  阶段一 · 配齐标尺、弹药与接口通道（D1 作战就绪检查）
                </h2>
              </div>
              <PillBadge tone="clay">点击直达配置</PillBadge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Link
                href="/company"
                className="group rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/35 p-3.5 hover:border-[var(--clay-500)] transition-all"
              >
                <div className="flex items-center justify-between">
                  <Building2 className="h-4 w-4 text-[var(--clay-600)]" />
                  <PillBadge tone="clay" className="font-mono-code">
                    02 · S0-A
                  </PillBadge>
                </div>
                <div className="mt-2.5 text-[13.5px] font-bold text-[var(--ink-primary)]">
                  我方企业画像中心
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                  拖画册 PDF 30s 流式回填产能、认证徽章墙与 PDF 武器书架。
                </p>
                <div className="mt-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--clay-600)] group-hover:translate-x-0.5 transition-transform">
                  进入配置 <ArrowRight className="h-3 w-3" />
                </div>
              </Link>

              <Link
                href="/icp"
                className="group rounded-[9px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/35 p-3.5 hover:border-[var(--cobalt-500)] transition-all"
              >
                <div className="flex items-center justify-between">
                  <Crosshair className="h-4 w-4 text-[var(--cobalt-600)]" />
                  <PillBadge tone="cobalt" className="font-mono-code">
                    03 · S0-B
                  </PillBadge>
                </div>
                <div className="mt-2.5 text-[13.5px] font-bold text-[var(--ink-primary)]">
                  目标客群与 DMU 画像
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                  贴 2–3 家老客网址反推 8 大外贸维度、采购决策人梯队与权重试算。
                </p>
                <div className="mt-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--cobalt-600)] group-hover:translate-x-0.5 transition-transform">
                  进入策略台 <ArrowRight className="h-3 w-3" />
                </div>
              </Link>

              <Link
                href="/providers"
                className="group rounded-[9px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/35 p-3.5 hover:border-[var(--sage-500)] transition-all"
              >
                <div className="flex items-center justify-between">
                  <PlugZap className="h-4 w-4 text-[var(--sage-600)]" />
                  <PillBadge tone="sage" className="font-mono-code">
                    10 · API
                  </PillBadge>
                </div>
                <div className="mt-2.5 text-[13.5px] font-bold text-[var(--ink-primary)]">
                  模型与搜索接口配置
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                  一键测活 pi-ai 多模型、TinyFish 搜索池、SMTP/IMAP 与飞书卡片。
                </p>
                <div className="mt-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--sage-600)] group-hover:translate-x-0.5 transition-transform">
                  全通道体检 <ArrowRight className="h-3 w-3" />
                </div>
              </Link>
            </div>
          </EditorialCard>

          {/* Featured DMU-Verified Buyers Table (Demonstrates Demo Mask live!) */}
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-[var(--cobalt-600)]" />
                <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
                  高价值采购决策人（DMU）与验活放行实况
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
              {FEATURED_DMU_LEADS.map((lead) => (
                <div
                  key={lead.domain}
                  className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 bg-white px-3.5 py-3 hover:bg-[var(--surface-stage)] transition-colors"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-bold text-[var(--ink-primary)]">
                        {lead.company}
                      </span>
                      <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                        {lead.domain}
                      </span>
                      <PillBadge tone="neutral">{lead.country}</PillBadge>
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
                    <PillBadge tone={lead.statusTone}>{lead.status}</PillBadge>
                  </div>
                </div>
              ))}
            </div>
          </EditorialCard>
        </div>

        {/* Right 4 Cols: End-to-End Conversion Funnel & Quick Module Shortcuts */}
        <div className="xl:col-span-4 space-y-4">
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                百站寻源 → DMU 验活 → 回信熔断漏斗
              </h3>
              <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">样本 100 站</span>
            </div>
            <div className="space-y-2">
              {FUNNEL_STAGES.map((st) => (
                <div key={st.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-medium text-[var(--ink-primary)]">{st.label}</span>
                    <span className="font-mono-code text-[var(--ink-secondary)]">
                      <strong>{st.count}</strong> · {st.note}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--surface-stone)] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${st.tone}`}
                      style={{ width: `${Math.max(8, st.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </EditorialCard>

          <EditorialCard className="p-4 space-y-2.5 bg-[var(--surface-stone)]/55">
            <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--ink-primary)]">
              <Database className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
              全作业流模块直达
            </div>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              {[
                { href: "/hunter", label: "04 · 关键词拓客", icon: Compass },
                { href: "/expo", label: "05 · 展会扫码 55s", icon: QrCode },
                { href: "/outreach", label: "08 · 发信状态看板", icon: Send },
                { href: "/radar", label: "09 · 大客户雷达", icon: Radar },
              ].map((m) => {
                const Icon = m.icon;
                return (
                  <Link
                    key={m.href}
                    href={m.href}
                    className="flex items-center gap-1.5 rounded-[7px] border border-[var(--border-hairline)] bg-white px-2.5 py-2 font-medium text-[var(--ink-secondary)] hover:border-[var(--border-focus)] hover:text-[var(--ink-primary)]"
                  >
                    <Icon className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    <span className="truncate">{m.label}</span>
                  </Link>
                );
              })}
            </div>
            <div className="pt-1 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
              <span>支持顶栏一键切换「录屏脱敏模式 (⌘⇧M)」安全实录</span>
            </div>
          </EditorialCard>
        </div>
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
