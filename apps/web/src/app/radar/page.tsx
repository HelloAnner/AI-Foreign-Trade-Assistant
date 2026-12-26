"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  Clock,
  ExternalLink,
  Filter,
  Flame,
  Pause,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type {
  ExtendedRadarSignalType,
  RadarAlertRecord,
  RadarWatchlistEntry,
} from "@/lib/radar-outreach/types";
import { getSignalMeta } from "@/lib/radar-outreach/engine";
import {
  addWatchlistEntryRemote,
  computeRadarTelemetry,
  fetchRadarState,
  saveRadarStateLocal,
  toggleWatchlistActiveRemote,
  triggerInstantRadarScan,
} from "@/lib/radar-outreach/client";
import { RadarPursuitDrawer } from "@/components/radar/RadarPursuitDrawer";
import { AddWatchlistModal } from "@/components/radar/AddWatchlistModal";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 09 · 「大客户雷达告警中心 UI」 (/radar)
   Aligned with D4.3 DoD #1 + PDF #3 (VDGS9D6Q Sec 3):
   - 22-site Watchlist Health Matrix (18 Key Buyers + 4 Competitors)
   - L1 Hash Short-Circuit (82%, $0 LLM, 0% False Positive) + L2 Semantic Filter
     + 14-Day Cooldown Dedup Telemetry Strip
   - Red/Orange Signal Timeline with Before/After Diff Evidence & Historical Notes
   - One-Click Instant Scan ("一键立即巡检") for live demos
   - 2-Step Pursuit Slide-Over Drawer + Feishu Interactive Card 2.0 Preview
   ========================================================================== */

type AlertSeverityFilter = "all" | "high" | "medium" | "pending" | "queued";
type WatchlistFilter = "all" | "key_buyer" | "competitor" | "alert_active" | "cooldown";

export default function RadarAlertCenterPage() {
  const [watchlist, setWatchlist] = useState<RadarWatchlistEntry[]>([]);
  const [alerts, setAlerts] = useState<RadarAlertRecord[]>([]);
  const [backendLive, setBackendLive] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<AlertSeverityFilter>("all");
  const [signalFilter, setSignalFilter] = useState<ExtendedRadarSignalType | "all">("all");
  const [watchlistFilter, setWatchlistFilter] = useState<WatchlistFilter>("all");
  const [watchlistQuery, setWatchlistQuery] = useState("");
  const [activeDrawerAlert, setActiveDrawerAlert] = useState<RadarAlertRecord | null>(null);
  const [drawerInitialMode, setDrawerInitialMode] = useState<"pursuit" | "feishu_preview">("pursuit");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const state = await fetchRadarState();
      if (!active) return;
      setWatchlist(state.watchlist);
      setAlerts(state.alerts);
      setBackendLive(state.backendLive);
    })();
    return () => {
      active = false;
    };
  }, []);

  const telemetry = useMemo(() => computeRadarTelemetry(watchlist, alerts), [watchlist, alerts]);

  const filteredAlerts = useMemo(() => {
    return alerts.filter((a) => {
      if (severityFilter === "high" && a.severity !== "high") return false;
      if (severityFilter === "medium" && a.severity !== "medium") return false;
      if (severityFilter === "pending" && a.reviewState !== "new") return false;
      if (severityFilter === "queued" && a.reviewState !== "queued_to_outreach") return false;
      if (signalFilter !== "all" && a.signalType !== signalFilter) return false;
      return true;
    });
  }, [alerts, severityFilter, signalFilter]);

  const filteredWatchlist = useMemo(() => {
    const q = watchlistQuery.trim().toLowerCase();
    return watchlist.filter((w) => {
      if (watchlistFilter === "key_buyer" && w.entityKind !== "key_buyer") return false;
      if (watchlistFilter === "competitor" && w.entityKind !== "competitor") return false;
      if (watchlistFilter === "alert_active" && w.healthState !== "alert_active") return false;
      if (watchlistFilter === "cooldown" && w.healthState !== "cooldown") return false;
      if (q && !`${w.companyName} ${w.rootDomain} ${w.countryLabel}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [watchlist, watchlistFilter, watchlistQuery]);

  const handleRunInstantScan = async (targetDomain?: string) => {
    setScanning(true);
    setScanProgress(
      targetDomain
        ? `正在单站深潜巡检 ${targetDomain}（L1 规范化哈希 + L2 语义比对）…`
        : `正在并行巡检 ${watchlist.length} 家大买家/竞品 Watchlist（L1 去噪哈希短路中）…`
    );

    await new Promise((r) => setTimeout(r, 520));
    try {
      const res = await triggerInstantRadarScan(watchlist, alerts, targetDomain);
      setWatchlist(res.watchlist);
      setAlerts(res.alerts);
      setBackendLive(res.backendLive);
      if (res.newlyDetectedAlert) {
        showToast(
          `巡检完成！${res.l1SkippedCount} 站 L1 零误报短路，新捕捉红标异动：${res.newlyDetectedAlert.companyName}（已推送飞书卡片）`
        );
      } else {
        showToast(
          `巡检完成：全部 ${res.watchlist.length} 站已核验，L1 哈希短路 ${res.l1SkippedCount} 站，无变化误报率 0%`
        );
      }
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  };

  const handleToggleWatchActive = (id: string) => {
    const next = watchlist.map((w) => (w.id === id ? { ...w, active: !w.active } : w));
    setWatchlist(next);
    saveRadarStateLocal(next, alerts);
    const target = next.find((w) => w.id === id);
    if (target) {
      void toggleWatchlistActiveRemote(target.rootDomain, target.active);
      showToast(target.active ? `已恢复 ${target.companyName} 定时巡检` : `已暂停 ${target.companyName} 定时巡检`);
    }
  };

  const handleAddWatchlist = (entry: RadarWatchlistEntry) => {
    const next = [entry, ...watchlist];
    setWatchlist(next);
    saveRadarStateLocal(next, alerts);
    void addWatchlistEntryRemote(entry);
    showToast(`已将 ${entry.companyName} (${entry.rootDomain}) 加入大客户监控雷达`);
  };

  const handleAlertQueued = (alertId: string, draftId: string) => {
    const nextAlerts = alerts.map((a) =>
      a.id === alertId
        ? { ...a, reviewState: "queued_to_outreach" as const, queuedDraftId: draftId }
        : a
    );
    setAlerts(nextAlerts);
    saveRadarStateLocal(watchlist, nextAlerts);
  };

  const openPursuitDrawer = (alert: RadarAlertRecord, mode: "pursuit" | "feishu_preview") => {
    setDrawerInitialMode(mode);
    setActiveDrawerAlert(alert);
  };

  const existingDomainSet = useMemo(() => new Set(watchlist.map((w) => w.rootDomain)), [watchlist]);

  return (
    <div className="space-y-4 animate-reveal">
      {/* Live Toast */}
      {toast && (
        <div className="fixed bottom-5 right-6 z-50 animate-reveal">
          <PillBadge
            tone="sage"
            className="px-3.5 py-2 text-[12.5px] shadow-lg bg-white border-[var(--sage-500)]"
          >
            <CheckCircle2 className="h-4 w-4 text-[var(--sage-600)]" />
            {toast}
          </PillBadge>
        </div>
      )}

      {/* Top Executive Command & Dual-Layer Denoising Telemetry Strip */}
      <EditorialCard className="p-4 space-y-3.5 border-[var(--border-strong)] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-[var(--fig-tint)] border border-[var(--fig-border)] text-[var(--fig-500)]">
              <Radar className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                  大客户与同行动态监控雷达（Watchlist）
                </h2>
                <PillBadge tone={backendLive ? "sage" : "cobalt"}>
                  <Activity className="h-3 w-3" />
                  {backendLive ? "A5 雷达引擎实时直连" : "22 站巡检台就绪 · 自动探测 /api/radar"}
                </PillBadge>
                <PillBadge tone="sage" className="font-mono-code">
                  <ShieldCheck className="h-3 w-3" />
                  无变化误报率 {telemetry.falsePositiveRatePct}%
                </PillBadge>
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5">
                盯盘 <strong className="text-[var(--ink-primary)]">{telemetry.totalMonitored} 家</strong>
                （{telemetry.keyBuyersCount} 家海外 A/B 大买家 + {telemetry.competitorsCount} 家标杆竞品）· L1 规范化哈希短路 + L2 语义 Diff 去噪 + 14 天冷却防刷屏
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/outreach"
              className="inline-flex h-8.5 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 text-[12.5px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
            >
              <Send className="h-3.5 w-3.5 text-[var(--clay-500)]" />
              前往页面 08 批量触达审核台
            </Link>
            <ActionButton variant="secondary" onClick={() => setAddModalOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              加入盯盘
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={scanning}
              onClick={() => handleRunInstantScan()}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
              {scanning ? "巡检去噪中…" : "一键立即巡检"}
            </ActionButton>
          </div>
        </div>

        {/* Scanning Progress Banner */}
        {scanProgress && (
          <div className="flex items-center justify-between gap-3 rounded-[7px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/60 px-3.5 py-2 text-[12px] text-[var(--clay-700)]">
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="h-2 w-2 rounded-full bg-[var(--clay-500)] animate-live-dot" />
              {scanProgress}
            </span>
            <span className="font-mono-code text-[11px]">L1 SHA-256 → L2 Diff → Cooldown</span>
          </div>
        )}

        {/* 5-Metric KPI + Dual-Layer Denoising Funnel Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">巡检池健康度</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-code text-[20px] font-bold text-[var(--ink-primary)]">
                {watchlist.filter((w) => w.lastHttpStatus === 200).length}/{telemetry.totalMonitored}
              </span>
              <span className="text-[11px] font-semibold text-[var(--sage-600)]">在线正常</span>
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--ink-muted)]">
              24h 扫页 {telemetry.pagesScanned24h} 次 · 退避异常{" "}
              {watchlist.filter((w) => w.healthState === "fetch_error").length} 站
            </div>
          </div>

          <div className="rounded-[8px] border border-[var(--crimson-border)] bg-[var(--crimson-tint)]/45 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--crimson-600)]">红标高危商机</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-code text-[20px] font-bold text-[var(--crimson-600)]">
                {telemetry.highAlertsCount}
              </span>
              <span className="text-[11px] text-[var(--ink-secondary)]">新品 / 扩产 / 招采购 / 双源</span>
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--ink-muted)]">
              待审核 {alerts.filter((a) => a.severity === "high" && a.reviewState === "new").length} 条
            </div>
          </div>

          <div className="rounded-[8px] border border-[var(--amber-border)] bg-[var(--amber-tint)]/45 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--amber-600)]">橙标中级动态</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-code text-[20px] font-bold text-[var(--amber-600)]">
                {telemetry.mediumAlertsCount}
              </span>
              <span className="text-[11px] text-[var(--ink-secondary)]">参展预告 / 竞品异常</span>
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--ink-muted)]">
              已入触达台 {alerts.filter((a) => a.reviewState === "queued_to_outreach").length} 条
            </div>
          </div>

          <div className="rounded-[8px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/45 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--sage-600)]">双层降噪漏斗</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-code text-[20px] font-bold text-[var(--sage-600)]">
                94%
              </span>
              <span className="text-[11px] text-[var(--ink-secondary)]">噪音拦截</span>
            </div>
            <div className="mt-1 text-[10.5px] font-mono-code text-[var(--ink-muted)]">
              L1 82% ($0) · L2 12% · 14d冷却 {telemetry.cooldownDedupCount}
            </div>
          </div>

          <div className="rounded-[8px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--cobalt-600)]">飞书 / 企微卡片送达</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-code text-[20px] font-bold text-[var(--cobalt-700)]">
                {telemetry.feishuDeliveredCount}/{alerts.length}
              </span>
              <span className="text-[11px] text-[var(--ink-secondary)]">含直链切入信</span>
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--ink-muted)]">
              Interactive Card 2.0 · HMAC 签名
            </div>
          </div>
        </div>
      </EditorialCard>

      {/* Main Split Command Workspace: Left = Red/Orange Alert Stream | Right = 22-Company Watchlist Health Matrix */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (7/12): Red & Orange Signal Timeline with Before/After Diff Evidence */}
        <div className="xl:col-span-7 space-y-3">
          {/* Alert Filter Bar */}
          <EditorialCard className="p-3 space-y-2.5 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flame className="h-4 w-4 text-[var(--clay-500)]" />
                <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                  红 / 橙商机异动时间流
                </span>
                <PillBadge tone="neutral" className="font-mono-code">
                  {filteredAlerts.length} 条
                </PillBadge>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: "全部" },
                    { id: "high", label: "🔴 红标高危" },
                    { id: "medium", label: "🟠 橙标中级" },
                    { id: "pending", label: "待审核" },
                    { id: "queued", label: "已入触达台" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSeverityFilter(f.id)}
                    className={cn(
                      "rounded-[6px] border px-2.5 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer",
                      severityFilter === f.id
                        ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 7-Signal Category Chips */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Filter className="h-3 w-3 text-[var(--ink-muted)]" />
              <button
                type="button"
                onClick={() => setSignalFilter("all")}
                className={cn(
                  "rounded-[5px] border px-2 py-0.5 text-[11px] font-medium cursor-pointer",
                  signalFilter === "all"
                    ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                    : "border-[var(--border-hairline)] bg-white text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                )}
              >
                全信号类型
              </button>
              {(
                [
                  "new_product_line",
                  "factory_expansion",
                  "hiring_sourcing",
                  "executive_change",
                  "dual_sourcing",
                  "trade_show_announcement",
                  "competitor_anomaly",
                ] as ExtendedRadarSignalType[]
              ).map((sig) => (
                <button
                  key={sig}
                  type="button"
                  onClick={() => setSignalFilter(sig)}
                  className={cn(
                    "rounded-[5px] border px-2 py-0.5 text-[11px] font-medium cursor-pointer",
                    signalFilter === sig
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                      : "border-[var(--border-hairline)] bg-white text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  )}
                >
                  {getSignalMeta(sig).label}
                </button>
              ))}
            </div>
          </EditorialCard>

          {/* Alert Cards */}
          <div className="space-y-3">
            {filteredAlerts.length === 0 ? (
              <EditorialCard className="p-8 text-center text-[13px] text-[var(--ink-muted)]">
                当前筛选条件下暂无异动告警，点击右上角「一键立即巡检」可实时检测最新变更。
              </EditorialCard>
            ) : (
              filteredAlerts.map((alert) => {
                const meta = getSignalMeta(alert.signalType);
                const isHigh = alert.severity === "high";
                const isQueued = alert.reviewState === "queued_to_outreach";

                return (
                  <EditorialCard
                    key={alert.id}
                    className={cn(
                      "p-4 space-y-3 border-l-[3.5px] transition-all hover:border-[var(--border-strong)]",
                      isHigh
                        ? "border-l-[var(--crimson-500)]"
                        : "border-l-[var(--amber-500)]"
                    )}
                  >
                    {/* Card Header Row */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <PillBadge tone={isHigh ? "crimson" : "amber"}>
                            {meta.shortTag}
                          </PillBadge>
                          <span className="rounded px-1.5 py-0.5 font-mono-code text-[10.5px] font-bold bg-[var(--ink-primary)] text-white">
                            {alert.grade} 级
                          </span>
                          <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                            {alert.companyName}
                          </span>
                          <span className="text-[11.5px] text-[var(--ink-muted)]">
                            {alert.countryLabel} ·{" "}
                            <span className="font-mono-code">{alert.rootDomain}</span>
                          </span>
                        </div>
                        <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)] leading-snug">
                          {alert.headline}
                        </h3>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isQueued ? (
                          <PillBadge tone="sage">
                            <CheckCircle2 className="h-3 w-3" />
                            已入触达审核台
                          </PillBadge>
                        ) : (
                          <PillBadge tone="clay">待 2 步审核</PillBadge>
                        )}
                        <ConfidenceGateBadge score={alert.targetDmu.confidenceScore} compact />
                      </div>
                    </div>

                    {/* Before / After Diff Evidence Strip */}
                    <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span className="font-semibold text-[var(--ink-secondary)]">
                          前后变更证据（{alert.sourcePathLabel}）
                        </span>
                        <a
                          href={alert.watchUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono-code text-[var(--cobalt-600)] hover:underline"
                        >
                          查看原文
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <div className="space-y-1 font-mono-code text-[11.5px]">
                        <div className="rounded-[5px] bg-[var(--crimson-tint)]/70 border border-[var(--crimson-border)] px-2.5 py-1.5 text-[var(--crimson-600)] line-through decoration-[var(--crimson-500)]/45">
                          <span className="font-bold mr-1">− 前：</span>
                          {alert.beforeSnippet}
                        </div>
                        <div className="rounded-[5px] bg-[var(--sage-tint)]/85 border border-[var(--sage-border)] px-2.5 py-1.5 text-[#1c3825]">
                          <span className="font-bold mr-1">+ 后：</span>
                          {alert.afterSnippet}
                        </div>
                      </div>

                      {/* Noise Stripped & Historical Context */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {alert.noiseStrippedNotes.map((n, i) => (
                            <span
                              key={i}
                              className="inline-flex items-center gap-1 rounded bg-[var(--surface-stone)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-muted)]"
                            >
                              <ShieldCheck className="h-2.5 w-2.5 text-[var(--sage-600)]" />
                              {n}
                            </span>
                          ))}
                        </div>
                        <span className="font-mono-code text-[10.5px] text-[var(--ink-subtle)]">
                          14d 冷却键：{alert.dedupKey.split("::").slice(-1)[0]}
                        </span>
                      </div>
                    </div>

                    {/* Historical Note + Suggested Opening Preview */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[12px]">
                      {alert.historicalNote && (
                        <div className="rounded-[7px] border border-[var(--amber-border)] bg-[var(--amber-tint)]/45 px-3 py-2 text-[var(--ink-secondary)]">
                          <div className="text-[10.5px] font-bold text-[var(--amber-600)] mb-0.5">
                            历史互动 / 展会记忆
                          </div>
                          {alert.historicalNote}
                        </div>
                      )}
                      <div className="rounded-[7px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/40 px-3 py-2 text-[var(--ink-secondary)]">
                        <div className="text-[10.5px] font-bold text-[var(--cobalt-700)] mb-0.5">
                          AI 已草拟今日切入信（{alert.preferredLanguage}）
                        </div>
                        <div className="truncate font-semibold text-[var(--ink-primary)]">
                          {alert.suggestedSubject}
                        </div>
                      </div>
                    </div>

                    {/* Footer Action Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-hairline)]">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {new Date(alert.capturedAt).toLocaleString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        <PillBadge
                          tone={alert.feishuStatus === "sent" ? "cobalt" : "neutral"}
                          className="text-[10.5px] px-1.5 py-0"
                        >
                          <BellRing className="h-2.5 w-2.5" />
                          {alert.feishuStatus === "sent" ? "飞书卡片已推" : "飞书待推"}
                        </PillBadge>
                        {alert.wecomStatus === "sent" && (
                          <PillBadge tone="sage" className="text-[10.5px] px-1.5 py-0">
                            企微已推
                          </PillBadge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <ActionButton
                          size="sm"
                          variant="ghost"
                          onClick={() => openPursuitDrawer(alert, "feishu_preview")}
                        >
                          <BellRing className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                          飞书卡片
                        </ActionButton>
                        {isQueued && alert.queuedDraftId && (
                          <Link
                            href={`/outreach?draftId=${encodeURIComponent(
                              alert.queuedDraftId
                            )}&source=radar&alertId=${encodeURIComponent(alert.id)}`}
                            className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--sage-border)] bg-[var(--sage-tint)] px-2.5 text-[12px] font-semibold text-[var(--sage-600)] hover:bg-[var(--sage-500)] hover:text-white"
                          >
                            在触达台查看
                            <ArrowRight className="h-3 w-3" />
                          </Link>
                        )}
                        <ActionButton
                          size="sm"
                          variant={isQueued ? "secondary" : "primary"}
                          onClick={() => openPursuitDrawer(alert, "pursuit")}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {isQueued ? "重新审核切入信" : "2 步审核切入信 →"}
                        </ActionButton>
                      </div>
                    </div>
                  </EditorialCard>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN (5/12): 22-Site Watchlist Health Matrix */}
        <div className="xl:col-span-5 space-y-3">
          <EditorialCard className="p-3.5 bg-white space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[var(--sage-600)]" />
                <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                  20+ 大买家巡检健康度池
                </span>
                <PillBadge tone="neutral" className="font-mono-code">
                  {filteredWatchlist.length}/{watchlist.length}
                </PillBadge>
              </div>

              <div className="relative flex-1 min-w-[160px] max-w-[220px]">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-subtle)]" />
                <input
                  type="text"
                  value={watchlistQuery}
                  onChange={(e) => setWatchlistQuery(e.target.value)}
                  placeholder="搜大买家 / 域名 / 国家…"
                  className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] pl-8 pr-2.5 py-1 text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {/* Watchlist Sub-Filters */}
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: `全部 (${watchlist.length})` },
                  { id: "key_buyer", label: `大买家 (${telemetry.keyBuyersCount})` },
                  { id: "competitor", label: `竞品 (${telemetry.competitorsCount})` },
                  {
                    id: "alert_active",
                    label: `有异动 (${watchlist.filter((w) => w.healthState === "alert_active").length})`,
                  },
                  {
                    id: "cooldown",
                    label: `14d 冷却 (${telemetry.cooldownDedupCount})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWatchlistFilter(tab.id)}
                  className={cn(
                    "rounded-[5px] border px-2 py-0.5 text-[11px] font-semibold cursor-pointer",
                    watchlistFilter === tab.id
                      ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Scrollable High-Density Watchlist Rows */}
            <div className="max-h-[820px] overflow-y-auto divide-y divide-[var(--border-hairline)] -mx-3.5 px-3.5">
              {filteredWatchlist.map((entry) => {
                const linkedAlert = alerts.find((a) => a.rootDomain === entry.rootDomain);
                return (
                  <div
                    key={entry.id}
                    className={cn(
                      "py-2.5 flex items-start justify-between gap-2.5 transition-colors",
                      !entry.active && "opacity-55"
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "h-2 w-2 rounded-full shrink-0",
                            entry.healthState === "alert_active"
                              ? "bg-[var(--crimson-500)] animate-live-dot"
                              : entry.healthState === "cooldown"
                              ? "bg-[var(--amber-500)]"
                              : entry.healthState === "fetch_error"
                              ? "bg-[var(--crimson-600)]"
                              : "bg-[var(--sage-500)]"
                          )}
                          title={entry.healthState}
                        />
                        <span className="truncate text-[12.5px] font-bold text-[var(--ink-primary)]">
                          {entry.companyName}
                        </span>
                        <PillBadge
                          tone={entry.entityKind === "competitor" ? "fig" : entry.grade === "A" ? "clay" : "cobalt"}
                          className="px-1.5 py-0 text-[10px]"
                        >
                          {entry.entityKind === "competitor" ? "竞品" : `${entry.grade}级`}
                        </PillBadge>
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {entry.countryLabel}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                        <span>{entry.rootDomain}</span>
                        <span>·</span>
                        <span>{entry.watchUrls.length} 路径 / {entry.cadenceHours}h</span>
                        <span>·</span>
                        <span
                          className={
                            entry.lastHttpStatus === 200
                              ? "text-[var(--sage-600)]"
                              : "text-[var(--crimson-600)]"
                          }
                        >
                          HTTP {entry.lastHttpStatus} ({entry.lastLatencyMs}ms)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                        <span className="rounded bg-[var(--surface-stone)] px-1.5 py-0.5 font-mono-code text-[var(--ink-secondary)]">
                          L1 短路 ×{entry.l1HashShortCircuitCount}
                        </span>
                        {entry.healthState === "cooldown" && (
                          <span className="rounded bg-[var(--amber-tint)] border border-[var(--amber-border)] px-1.5 py-0.5 text-[var(--amber-600)]">
                            14天防刷屏冷却中
                          </span>
                        )}
                        {entry.healthState === "fetch_error" && (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--crimson-tint)] border border-[var(--crimson-border)] px-1.5 py-0.5 text-[var(--crimson-600)]">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            限流退避（零误报）
                          </span>
                        )}
                        {linkedAlert && (
                          <button
                            type="button"
                            onClick={() => openPursuitDrawer(linkedAlert, "pursuit")}
                            className="inline-flex items-center gap-1 rounded bg-[var(--clay-tint)] border border-[var(--clay-border)] px-1.5 py-0.5 font-semibold text-[var(--clay-700)] hover:bg-[var(--clay-500)] hover:text-white cursor-pointer"
                          >
                            查看异动 & 2步追击
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Row Quick Controls */}
                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleRunInstantScan(entry.rootDomain)}
                        disabled={scanning}
                        title={`立即巡检 ${entry.rootDomain}`}
                        className="rounded-[5px] border border-[var(--border-hairline)] p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-40"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleWatchActive(entry.id)}
                        title={entry.active ? "暂停巡检" : "恢复巡检"}
                        className="rounded-[5px] border border-[var(--border-hairline)] p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {entry.active ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </EditorialCard>
        </div>
      </div>

      {/* 2-Step Pursuit & Feishu Card Preview Slide-Over Drawer */}
      <RadarPursuitDrawer
        alert={activeDrawerAlert}
        initialMode={drawerInitialMode}
        onClose={() => setActiveDrawerAlert(null)}
        onQueued={handleAlertQueued}
        onToast={showToast}
      />

      {/* Add Watchlist Modal */}
      <AddWatchlistModal
        open={addModalOpen}
        existingDomains={existingDomainSet}
        onClose={() => setAddModalOpen(false)}
        onAdd={handleAddWatchlist}
      />
    </div>
  );
}
