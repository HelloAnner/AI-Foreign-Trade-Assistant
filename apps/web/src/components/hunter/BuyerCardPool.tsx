"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Award,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileSearch,
  Flag,
  Loader2,
  Quote,
  Radar,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Zap,
} from "lucide-react";
import type { DmuDiscoveryLayer, QualifiedBuyerCard, RunStatus } from "@/lib/hunter/types";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Right Column (7/12): Live A/B Qualified Buyer Card Pool
   Implements Plan DoD #3 & #4 + User DMU Highlight:
   - Staggered card pop-in on `buyer.qualified` + in-place DMU light-up on `dmu.verified`
   - Scale, OEM signals, DMU decision maker (role weight + L1–L4 layer + 85/55 badge),
     1-sentence pain-point icebreaker, and click-to-open Verbatim Evidence Drawer
   - Single-card & bulk actions: Export CSV/JSON, Push to Outreach (08), Add to Radar (09)
   ========================================================================== */

const DISCOVERY_LAYER_LABELS: Record<DmuDiscoveryLayer, string> = {
  L1_website_statutory: "L1 法定页实证",
  L2_open_registry: "L2 工商库核验",
  L3_public_dmu_search: "L3 公开采购检索",
  L4_pattern_inferred: "L4 同域推断",
};

interface Props {
  buyers: QualifiedBuyerCard[];
  status: RunStatus;
  selectedDomains: string[];
  onToggleSelect: (domain: string) => void;
  onSelectAll: (domains: string[]) => void;
  onOpenEvidence: (buyer: QualifiedBuyerCard) => void;
  onPushOutreach: (buyer: QualifiedBuyerCard) => void;
  onAddRadar: (buyer: QualifiedBuyerCard) => void;
  onFlagFalsePositive: (buyer: QualifiedBuyerCard) => void;
  onExportSelected: (format: "csv" | "json") => void;
  onBatchPushSelected: (destination: "outreach" | "radar") => void;
}

export function BuyerCardPool({
  buyers,
  status,
  selectedDomains,
  onToggleSelect,
  onSelectAll,
  onOpenEvidence,
  onPushOutreach,
  onAddRadar,
  onFlagFalsePositive,
  onExportSelected,
  onBatchPushSelected,
}: Props) {
  const [tierFilter, setTierFilter] = useState<"all" | "A" | "B" | "green_dmu">("all");
  const [sortBy, setSortBy] = useState<"score" | "latest">("score");
  const [copiedDomain, setCopiedDomain] = useState<string | null>(null);

  const visibleBuyers = useMemo(() => {
    let list: QualifiedBuyerCard[];
    switch (tierFilter) {
      case "A":
        list = buyers.filter((b) => b.tier === "A");
        break;
      case "B":
        list = buyers.filter((b) => b.tier === "B");
        break;
      case "green_dmu":
        list = buyers.filter((b) => b.topDmu?.releaseGate === "green_auto");
        break;
      default:
        list = [...buyers];
    }
    if (sortBy === "score") {
      list.sort((a, b) => b.scores.total - a.scores.total);
    }
    return list;
  }, [buyers, tierFilter, sortBy]);

  const countA = buyers.filter((b) => b.tier === "A").length;
  const countB = buyers.filter((b) => b.tier === "B").length;
  const countGreen = buyers.filter((b) => b.topDmu?.releaseGate === "green_auto").length;
  const allVisibleSelected =
    visibleBuyers.length > 0 && visibleBuyers.every((b) => selectedDomains.includes(b.domain));

  const copyIcebreaker = (domain: string, text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => undefined);
    }
    setCopiedDomain(domain);
    setTimeout(() => setCopiedDomain((cur) => (cur === domain ? null : cur)), 1800);
  };

  return (
    <EditorialCard className="flex flex-col h-[680px] overflow-hidden">
      {/* Pool Header & Filter Toolbar */}
      <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-stage)] px-4 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-[var(--clay-600)]" />
            <h2 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
              A/B 级真买家实时卡片池
            </h2>
            <PillBadge tone="clay" className="font-mono-code text-[10.5px]">
              已留存 {buyers.length} 家
            </PillBadge>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {selectedDomains.length > 0 && (
              <>
                <span className="font-mono-code text-[11px] font-semibold text-[var(--cobalt-700)] mr-0.5">
                  已选 {selectedDomains.length} 家
                </span>
                <ActionButton
                  variant="cobalt"
                  size="sm"
                  onClick={() => onBatchPushSelected("outreach")}
                >
                  <Send className="h-3 w-3" />
                  送入触达
                </ActionButton>
                <ActionButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onBatchPushSelected("radar")}
                >
                  <Radar className="h-3 w-3 text-[var(--fig-500)]" />
                  加雷达
                </ActionButton>
                <ActionButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onExportSelected("json")}
                >
                  <Download className="h-3 w-3" />
                  JSON
                </ActionButton>
              </>
            )}
          </div>
        </div>

        {/* Tier Filters & Select All */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "all" as const, label: `全部 (${buyers.length})` },
              { id: "A" as const, label: `A 级 ≥80 (${countA})` },
              { id: "B" as const, label: `B 级 65–79 (${countB})` },
              { id: "green_dmu" as const, label: `绿标 DMU 85+ (${countGreen})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTierFilter(tab.id)}
                className={cn(
                  "rounded-[5px] border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                  tierFilter === tab.id
                    ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)] font-semibold"
                    : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSortBy((s) => (s === "score" ? "latest" : "score"))}
              className="rounded-[5px] border border-[var(--border-hairline)] bg-white px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] cursor-pointer"
            >
              排序：{sortBy === "score" ? "高分 A 级优先" : "最新弹出优先"}
            </button>

            {visibleBuyers.length > 0 && (
              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={() =>
                    onSelectAll(
                      allVisibleSelected ? [] : visibleBuyers.map((b) => b.domain)
                    )
                  }
                  className="h-3.5 w-3.5 rounded accent-[var(--clay-500)] cursor-pointer"
                />
                全选当前视图
              </label>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Buyer Cards Stack */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-[var(--canvas-bg)]/55">
        {visibleBuyers.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-8 py-12">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--clay-tint)] text-[var(--clay-600)]">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="mt-3 text-[14px] font-bold text-[var(--ink-primary)]">
              {status === "running"
                ? "A2 正在穿透筛选候选官网，首批 A/B 级真买家即将弹出…"
                : "真买家实时卡片池已就绪"}
            </div>
            <p className="mt-1.5 text-[12px] text-[var(--ink-muted)] leading-relaxed max-w-[380px]">
              每家通过两阶段精判的真买家都将在此实时弹出卡片，呈现企业规模、OEM 贴牌信号、采购决策人（DMU）85+ 验活绿标、1 句痛点破冰与可核验原文证据。
            </p>
          </div>
        ) : (
          visibleBuyers.map((buyer) => {
            const isSelected = selectedDomains.includes(buyer.domain);
            const isA = buyer.tier === "A";
            const dmu = buyer.topDmu;
            const initials = dmu
              ? dmu.fullName
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((w) => w[0]?.toUpperCase() ?? "")
                  .join("")
              : "DM";

            return (
              <article
                key={buyer.domain}
                className={cn(
                  "rounded-[10px] border bg-white p-3.5 space-y-3 transition-all animate-buyer-in",
                  isSelected
                    ? "border-[var(--cobalt-500)] ring-1 ring-[var(--cobalt-500)]/20"
                    : isA
                    ? "border-[var(--clay-border)] hover:border-[var(--clay-500)]"
                    : "border-[var(--border-strong)] hover:border-[var(--cobalt-500)]",
                  buyer.flaggedFalsePositive && "opacity-55"
                )}
              >
                {/* Row 1: Grade + Company Identity + Channel Tier + Fetch Mode */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggleSelect(buyer.domain)}
                      aria-label={`选择 ${buyer.companyName}`}
                      className="mt-1 h-3.5 w-3.5 rounded accent-[var(--clay-500)] cursor-pointer shrink-0"
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-[5px] px-1.5 py-0.5 font-mono-code text-[11px] font-bold",
                            isA
                              ? "bg-[var(--clay-500)] text-white"
                              : "bg-[var(--cobalt-500)] text-white"
                          )}
                        >
                          {buyer.tier} 级 · {buyer.scores.total}分
                        </span>
                        <h3 className="text-[14px] font-bold text-[var(--ink-primary)] truncate">
                          {buyer.companyName}
                        </h3>
                        <a
                          href={buyer.websiteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 font-mono-code text-[11px] text-[var(--cobalt-600)] hover:underline"
                        >
                          {buyer.domain}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <PillBadge tone={isA ? "clay" : "cobalt"}>{buyer.channelTierLabel}</PillBadge>
                        <PillBadge tone="neutral">
                          {buyer.countryCode} · {buyer.city ?? buyer.tradeBloc}
                        </PillBadge>
                        {buyer.vatNumber && (
                          <PillBadge tone="sage" className="font-mono-code text-[10px]">
                            <ShieldCheck className="h-3 w-3" />
                            VIES {buyer.vatNumber}
                          </PillBadge>
                        )}
                        {buyer.cacheHit ? (
                          <PillBadge tone="sage" className="font-mono-code text-[10px]">
                            <Zap className="h-2.5 w-2.5" />
                            14d 缓存复用 $0
                          </PillBadge>
                        ) : buyer.fetchMode === "escalated_tiny_agent" ? (
                          <PillBadge tone="fig" className="font-mono-code text-[10px]">
                            TinyAgent SPA 升阶
                          </PillBadge>
                        ) : (
                          <PillBadge tone="neutral" className="font-mono-code text-[10px]">
                            HTTP 3 页直取 $0
                          </PillBadge>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Row 2: Scale & OEM Signal Chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--surface-stone)] px-2 py-0.5 font-medium text-[var(--ink-primary)]">
                    <Building2 className="h-3 w-3 text-[var(--ink-muted)]" />
                    {buyer.scaleLabel}
                  </span>
                  <span className="rounded-[5px] bg-[var(--surface-stone)] px-2 py-0.5 font-mono-code text-[10.5px] font-semibold text-[var(--ink-secondary)]">
                    {buyer.shippingMode}
                  </span>
                  {buyer.oemSignals.map((sig) => (
                    <span
                      key={sig}
                      className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45 px-2 py-0.5 text-[11px] font-medium text-[var(--cobalt-700)]"
                    >
                      <Sparkles className="h-2.5 w-2.5 shrink-0" />
                      {sig}
                    </span>
                  ))}
                </div>

                {/* Row 3: DMU Decision Maker Spotlight (In-Place Light-Up on `dmu.verified`) */}
                <div
                  className={cn(
                    "rounded-[8px] border px-3 py-2.5 transition-all",
                    buyer.dmuStatus === "ready" && buyer.justVerifiedDmu
                      ? "animate-sage-flash"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                  )}
                >
                  {buyer.dmuStatus !== "ready" || !dmu ? (
                    <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--cobalt-700)]">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--clay-500)]" />
                        A3 正在穿透 /impressum 与 EU VIES 定位采购决策人（DMU）并执行 G1–G4 无发信验活…
                      </span>
                      <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                        85/55 闸门
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--ink-primary)] font-mono-code text-[11px] font-bold text-[#faf9f5]">
                          {initials}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 text-[12.5px] font-bold text-[var(--ink-primary)]">
                              <UserCheck className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                              {dmu.fullName}
                            </span>
                            <span className="text-[11.5px] text-[var(--ink-secondary)]">
                              {dmu.title}
                              {dmu.localizedTitle ? ` (${dmu.localizedTitle})` : ""}
                            </span>
                            <span className="rounded bg-white border border-[var(--border-hairline)] px-1.5 py-0.2 font-mono-code text-[10px] text-[var(--ink-muted)]">
                              W={dmu.roleWeight.toFixed(2)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px]">
                            <MaskedText
                              value={dmu.email}
                              kind="email"
                              mono
                              className="text-[11.5px] text-[var(--ink-primary)] font-medium"
                            />
                            <PillBadge tone="neutral" className="px-1.5 py-0 text-[9.5px]">
                              {DISCOVERY_LAYER_LABELS[dmu.discoveryLayer]}
                            </PillBadge>
                            {dmu.verification.smtpStatus === "catch_all" && (
                              <span className="font-mono-code text-[10px] text-[var(--amber-600)]">
                                Catch-All 泛收域已降权
                              </span>
                            )}
                            {dmu.verification.smtpStatus === "port25_blocked" && (
                              <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                                25端口受限·L1+MX实证放行
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <ConfidenceGateBadge score={dmu.confidence} />
                      </div>
                    </div>
                  )}
                </div>

                {/* Row 4: 1-Sentence Pain-Point Icebreaker */}
                <div className="rounded-[8px] border border-[var(--clay-border)]/70 bg-[var(--clay-tint)]/30 px-3 py-2 flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2 min-w-0">
                    <Quote className="h-3.5 w-3.5 text-[var(--clay-600)] mt-0.5 shrink-0" />
                    <div className="text-[12px] text-[var(--ink-primary)] leading-relaxed">
                      <span className="font-bold text-[var(--clay-700)] mr-1">1 句破冰点：</span>
                      {buyer.icebreakerLine}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyIcebreaker(buyer.domain, buyer.icebreakerLine)}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-white px-2 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] cursor-pointer"
                    title="复制 1 句破冰话术"
                  >
                    {copiedDomain === buyer.domain ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--sage-600)]" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        复制
                      </>
                    )}
                  </button>
                </div>

                {/* Row 5: Action Footer */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(buyer)}
                    className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/55 px-2.5 py-1 text-[12px] font-semibold text-[var(--cobalt-700)] hover:bg-[var(--cobalt-tint)] transition-colors cursor-pointer"
                  >
                    <FileSearch className="h-3.5 w-3.5" />
                    查看原文证据 ({buyer.evidenceClaims.length} 条 · DMU {buyer.contacts.length} 人)
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {buyer.sentToOutreach ? (
                      <Link
                        href="/outreach"
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--sage-border)] bg-[var(--sage-tint)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--sage-600)] hover:underline"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已入 08 触达队列 →
                      </Link>
                    ) : (
                      <ActionButton
                        variant="primary"
                        size="sm"
                        onClick={() => onPushOutreach(buyer)}
                      >
                        <Send className="h-3 w-3" />
                        送入触达
                      </ActionButton>
                    )}

                    {buyer.addedToRadar ? (
                      <Link
                        href="/radar"
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--fig-border)] bg-[var(--fig-tint)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--fig-500)] hover:underline"
                      >
                        <Radar className="h-3.5 w-3.5" />
                        已加 09 雷达 →
                      </Link>
                    ) : (
                      <ActionButton
                        variant="secondary"
                        size="sm"
                        onClick={() => onAddRadar(buyer)}
                      >
                        <Radar className="h-3 w-3 text-[var(--fig-500)]" />
                        加雷达
                      </ActionButton>
                    )}

                    <button
                      type="button"
                      disabled={buyer.flaggedFalsePositive}
                      onClick={() => onFlagFalsePositive(buyer)}
                      className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-transparent px-2 text-[11px] font-medium text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-stone)] hover:text-[var(--crimson-600)] cursor-pointer disabled:opacity-50"
                      title="若误判同行/非目标买家，点击记录纠偏至 data/icp/feedback-rules.json"
                    >
                      <Flag className="h-3 w-3" />
                      {buyer.flaggedFalsePositive ? "已标误放" : "误放"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </EditorialCard>
  );
}
