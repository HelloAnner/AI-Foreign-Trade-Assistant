"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { AccountGrade } from "@fta/shared";
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  Flame,
  FolderOpen,
  Radar,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import type { CustomerAssetRecord, ExtendedSourceOrigin } from "@/lib/expo-crm/types";
import {
  batchPushCustomers,
  fetchCustomerAssets,
  getSourceLabelZh,
} from "@/lib/expo-crm/client";
import { buildUtf8BomCsv } from "@/lib/expo-crm/merge-engine";
import { Customer360Drawer } from "@/components/customers/Customer360Drawer";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 07 · Customer Asset Hub & 4-Strip Visual Distribution Insights
   Implements DoD #3 + F4TMC8FR Page 07 + VDGS9D6Q Sec 2.3:
   - 4-Strip clickable visual distribution bar (Geo/Bloc, Grade A-D, Channel Role,
     Source Convergence & Multi-Source Merge Upgrade count)
   - High-density customer list clearly displaying "多来源合并跃升" badges
   - Multi-select batch action bar: one-click push to Outreach (08) or Radar (09)
   - Slide-over 360° Detail Drawer with live GET /api/companies/:domain hydration
   ========================================================================== */

type QuickFilter = "all" | "upgraded" | "green_dmu" | "expo" | "csv" | "keyword" | "radar";

export default function CustomersPage() {
  const [customers, setCustomers] = useState<CustomerAssetRecord[]>([]);
  const [backendLive, setBackendLive] = useState(false);
  const [loading, setLoading] = useState(true);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState<AccountGrade | "ALL">("ALL");
  const [blocFilter, setBlocFilter] = useState<string>("ALL");
  const [channelFilter, setChannelFilter] = useState<string>("ALL");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");

  // Selection & Drawer
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [activeDrawerDomain, setActiveDrawerDomain] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  }, []);

  const refreshAssets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchCustomerAssets();
      setCustomers(res.customers);
      setBackendLive(res.backendLive);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAssets();
  }, [refreshAssets]);

  // 4-Strip Distribution Calculations
  const distribution = useMemo(() => {
    const total = Math.max(1, customers.length);
    const byBloc = new Map<string, number>();
    const byGrade: Record<AccountGrade, number> = { A: 0, B: 0, C: 0, D: 0 };
    const byChannel = new Map<string, number>();
    let upgradedCount = 0;
    let multiSourceCount = 0;
    let expoCount = 0;
    let csvCount = 0;
    let keywordCount = 0;

    for (const c of customers) {
      byBloc.set(c.tradeBloc, (byBloc.get(c.tradeBloc) ?? 0) + 1);
      byGrade[c.grade] += 1;
      byChannel.set(c.channelTierLabel, (byChannel.get(c.channelTierLabel) ?? 0) + 1);
      if (c.mergedUpgraded) upgradedCount += 1;
      if (c.sources.length >= 2) multiSourceCount += 1;
      if (
        c.sources.includes("expo_batch_card") ||
        c.sources.includes("expo_batch_ocr") ||
        c.sources.includes("expo_booth_qr") ||
        c.sources.includes("expo_exhibitor")
      ) {
        expoCount += 1;
      }
      if (c.sources.includes("csv_revival")) csvCount += 1;
      if (c.sources.includes("keyword_search")) keywordCount += 1;
    }

    const topBlocs = Array.from(byBloc.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([bloc, count]) => ({ bloc, count, pct: Math.round((count / total) * 100) }));

    const topChannels = Array.from(byChannel.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([label, count]) => ({ label, count, pct: Math.round((count / total) * 100) }));

    return {
      total: customers.length,
      byGrade,
      topBlocs,
      topChannels,
      upgradedCount,
      multiSourceCount,
      expoCount,
      csvCount,
      keywordCount,
    };
  }, [customers]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return customers.filter((c) => {
      if (gradeFilter !== "ALL" && c.grade !== gradeFilter) return false;
      if (blocFilter !== "ALL" && c.tradeBloc !== blocFilter) return false;
      if (channelFilter !== "ALL" && c.channelTierLabel !== channelFilter) return false;

      if (quickFilter === "upgraded" && !c.mergedUpgraded) return false;
      if (
        quickFilter === "green_dmu" &&
        !c.dmuContacts.some((d) => d.confidenceScore >= 85)
      ) {
        return false;
      }
      if (
        quickFilter === "expo" &&
        !c.sources.some((s) => s.startsWith("expo_"))
      ) {
        return false;
      }
      if (quickFilter === "csv" && !c.sources.includes("csv_revival")) return false;
      if (quickFilter === "keyword" && !c.sources.includes("keyword_search")) return false;
      if (quickFilter === "radar" && !c.inRadarWatchlist) return false;

      if (q) {
        const hay = `${c.companyName} ${c.rootDomain} ${c.countryLabel} ${c.channelTierLabel} ${c.dmuContacts
          .map((d) => `${d.fullName} ${d.email ?? ""}`)
          .join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [blocFilter, channelFilter, customers, gradeFilter, quickFilter, searchQuery]);

  const activeCustomer = useMemo(
    () => customers.find((c) => c.rootDomain === activeDrawerDomain) ?? null,
    [activeDrawerDomain, customers]
  );

  const toggleSelect = (domain: string) => {
    setSelectedDomains((prev) =>
      prev.includes(domain) ? prev.filter((d) => d !== domain) : [...prev, domain]
    );
  };

  const toggleSelectAllFiltered = () => {
    const allFiltered = filtered.map((c) => c.rootDomain);
    const allSelected =
      allFiltered.length > 0 && allFiltered.every((d) => selectedDomains.includes(d));
    setSelectedDomains(allSelected ? [] : allFiltered);
  };

  const handleBatchAction = async (
    domains: string[],
    destination: "outreach" | "radar"
  ) => {
    if (domains.length === 0) return;
    const res = await batchPushCustomers(domains, destination);
    const set = new Set(domains);
    setCustomers((prev) =>
      prev.map((c) => {
        if (!set.has(c.rootDomain)) return c;
        if (destination === "outreach") {
          return {
            ...c,
            pushedToOutreach: true,
            outreachStatus: c.outreachStatus === "none" ? "queued" : c.outreachStatus,
          };
        }
        return {
          ...c,
          inRadarWatchlist: true,
          sources: Array.from(new Set<ExtendedSourceOrigin>([...c.sources, "radar_watchlist"])),
        };
      })
    );
    showToast(
      destination === "outreach"
        ? `已批量将 ${res.count} 家客户推入 08 触达审核台${res.syncedBackend ? "（已落盘）" : ""}`
        : `已批量将 ${res.count} 家客户加入 09 大客户监控雷达${res.syncedBackend ? "（已同步 Watchlist）" : ""}`
    );
  };

  const handleExportSelected = () => {
    const targets =
      selectedDomains.length > 0
        ? customers.filter((c) => selectedDomains.includes(c.rootDomain))
        : filtered;
    const csv = buildUtf8BomCsv(
      [
        "公司名称",
        "主域",
        "国家",
        "评级",
        "综合分",
        "多源合并跃升",
        "来源渠道",
        "渠道角色",
        "首推 DMU",
        "邮箱",
        "邮箱置信度",
        "触达状态",
        "监控雷达",
      ],
      targets.map((c) => {
        const topDmu = c.dmuContacts[0];
        return [
          c.companyName,
          c.rootDomain,
          c.countryLabel,
          c.grade,
          c.score.total,
          c.mergedUpgraded ? "是" : "否",
          c.sources.map(getSourceLabelZh).join(" + "),
          c.channelTierLabel,
          topDmu ? `${topDmu.fullName} (${topDmu.title})` : "",
          topDmu?.email ?? "",
          topDmu?.confidenceScore ?? 0,
          c.pushedToOutreach ? "已入触达" : "未触达",
          c.inRadarWatchlist ? "监控中" : "未加入",
        ];
      })
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `customers-asset-hub-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${targets.length} 家客户资产表（UTF-8 BOM CSV）`);
  };

  const resetAllFilters = () => {
    setSearchQuery("");
    setGradeFilter("ALL");
    setBlocFilter("ALL");
    setChannelFilter("ALL");
    setQuickFilter("all");
  };

  const hasActiveFilter =
    Boolean(searchQuery) ||
    gradeFilter !== "ALL" ||
    blocFilter !== "ALL" ||
    channelFilter !== "ALL" ||
    quickFilter !== "all";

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

      {/* 1. 4-Strip Visual Distribution Insights Bar (F4TMC8FR Page 07) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* Strip 1: Trade Bloc / Geography Distribution */}
        <EditorialCard className="p-4 space-y-2.5 border-[var(--cobalt-border)]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[var(--ink-primary)]">
              ① 贸易区 / 地理分布
            </span>
            {blocFilter !== "ALL" && (
              <button
                type="button"
                onClick={() => setBlocFilter("ALL")}
                className="text-[10.5px] text-[var(--cobalt-600)] hover:underline cursor-pointer"
              >
                清除
              </button>
            )}
          </div>
          <div className="space-y-2">
            {distribution.topBlocs.map((row) => (
              <button
                key={row.bloc}
                type="button"
                onClick={() => setBlocFilter((cur) => (cur === row.bloc ? "ALL" : row.bloc))}
                className={cn(
                  "w-full text-left space-y-0.5 rounded px-1 py-0.5 transition-colors cursor-pointer",
                  blocFilter === row.bloc ? "bg-[var(--cobalt-tint)]" : "hover:bg-[var(--surface-stage)]"
                )}
              >
                <div className="flex justify-between text-[11.5px]">
                  <span className="font-medium text-[var(--ink-secondary)]">{row.bloc}</span>
                  <span className="font-mono-code font-semibold text-[var(--ink-primary)]">
                    {row.count} 家 ({row.pct}%)
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--surface-stone)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--cobalt-500)]"
                    style={{ width: `${row.pct}%` }}
                  />
                </div>
              </button>
            ))}
          </div>
        </EditorialCard>

        {/* Strip 2: A/B/C/D Grade Capsule Filter */}
        <EditorialCard className="p-4 space-y-2.5 border-[var(--cobalt-border)]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[var(--ink-primary)]">
              ② A / B / C 评级分层
            </span>
            <button
              type="button"
              onClick={() => setGradeFilter("ALL")}
              className="text-[11px] text-[var(--cobalt-600)] hover:underline cursor-pointer"
            >
              全部 ({distribution.total})
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-0.5">
            {(
              [
                {
                  g: "A" as AccountGrade,
                  label: "A · 重点大客",
                  style: "bg-[var(--clay-500)] text-white border-[var(--clay-600)]",
                },
                {
                  g: "B" as AccountGrade,
                  label: "B · 高潜跟进",
                  style: "bg-[var(--cobalt-tint)] text-[var(--cobalt-700)] border-[var(--cobalt-border)]",
                },
                {
                  g: "C" as AccountGrade,
                  label: "C · 长线培育",
                  style: "bg-[var(--surface-stone)] text-[var(--ink-secondary)] border-[var(--border-strong)]",
                },
                {
                  g: "D" as AccountGrade,
                  label: "D · 淘汰/误放",
                  style: "bg-[var(--crimson-tint)] text-[var(--crimson-600)] border-[var(--crimson-border)]",
                },
              ]
            ).map((item) => (
              <button
                key={item.g}
                type="button"
                onClick={() => setGradeFilter((cur) => (cur === item.g ? "ALL" : item.g))}
                className={cn(
                  "rounded-[7px] border px-2.5 py-2 text-left transition-transform hover:scale-[1.01] cursor-pointer",
                  item.style,
                  gradeFilter === item.g && "ring-2 ring-[var(--ink-primary)]"
                )}
              >
                <div className="text-[10.5px] opacity-90">{item.label}</div>
                <div className="font-mono-code text-[16px] font-bold leading-tight">
                  {distribution.byGrade[item.g]}
                </div>
              </button>
            ))}
          </div>
        </EditorialCard>

        {/* Strip 3: Buyer Channel Tier Breakdown */}
        <EditorialCard className="p-4 space-y-2 border-[var(--cobalt-border)]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[var(--ink-primary)]">
              ③ 买方渠道角色占比
            </span>
            {channelFilter !== "ALL" && (
              <button
                type="button"
                onClick={() => setChannelFilter("ALL")}
                className="text-[10.5px] text-[var(--cobalt-600)] hover:underline cursor-pointer"
              >
                清除
              </button>
            )}
          </div>
          <div className="space-y-1.5 pt-0.5 text-[11.5px]">
            {distribution.topChannels.map((ch, idx) => (
              <button
                key={ch.label}
                type="button"
                onClick={() =>
                  setChannelFilter((cur) => (cur === ch.label ? "ALL" : ch.label))
                }
                className={cn(
                  "w-full flex items-center justify-between rounded px-1.5 py-1 transition-colors cursor-pointer",
                  channelFilter === ch.label
                    ? "bg-[var(--cobalt-tint)] font-bold text-[var(--cobalt-700)]"
                    : "hover:bg-[var(--surface-stage)] text-[var(--ink-secondary)]"
                )}
              >
                <span className="truncate">
                  <span
                    className={cn(
                      "mr-1.5",
                      idx === 0
                        ? "text-[var(--clay-500)]"
                        : idx === 1
                        ? "text-[var(--cobalt-500)]"
                        : "text-[var(--sage-500)]"
                    )}
                  >
                    ●
                  </span>
                  {ch.label}
                </span>
                <span className="font-mono-code font-semibold shrink-0">{ch.pct}%</span>
              </button>
            ))}
          </div>
        </EditorialCard>

        {/* Strip 4: Multi-Source Convergence & Upgrade Highlight */}
        <EditorialCard className="p-4 space-y-2.5 border-[var(--clay-border)] bg-[var(--clay-tint)]/30">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[var(--clay-700)] flex items-center gap-1">
              <Flame className="h-3.5 w-3.5 text-[var(--clay-500)]" />
              ④ 多来源合流跃升
            </span>
            <button
              type="button"
              onClick={() =>
                setQuickFilter((cur) => (cur === "upgraded" ? "all" : "upgraded"))
              }
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10.5px] font-bold cursor-pointer transition-colors",
                quickFilter === "upgraded"
                  ? "bg-[var(--clay-500)] text-white border-[var(--clay-600)]"
                  : "bg-white text-[var(--clay-700)] border-[var(--clay-border)] hover:bg-[var(--clay-tint)]"
              )}
            >
              仅看跃升
            </button>
          </div>

          <div className="flex items-baseline gap-2">
            <span className="font-mono-code text-[28px] font-bold leading-none text-[var(--ink-primary)]">
              {distribution.upgradedCount}
            </span>
            <span className="text-[11.5px] text-[var(--ink-secondary)]">
              家客户触发「多来源合并跃升」
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 pt-1 text-center font-mono-code text-[10.5px]">
            <div className="rounded bg-white/90 border border-[var(--border-hairline)] py-1">
              <div className="font-bold text-[var(--ink-primary)]">{distribution.keywordCount}</div>
              <div className="text-[9.5px] text-[var(--ink-muted)]">冷拓</div>
            </div>
            <div className="rounded bg-white/90 border border-[var(--border-hairline)] py-1">
              <div className="font-bold text-[var(--clay-600)]">{distribution.expoCount}</div>
              <div className="text-[9.5px] text-[var(--ink-muted)]">展会</div>
            </div>
            <div className="rounded bg-white/90 border border-[var(--border-hairline)] py-1">
              <div className="font-bold text-[var(--cobalt-600)]">{distribution.csvCount}</div>
              <div className="text-[9.5px] text-[var(--ink-muted)]">CSV复活</div>
            </div>
          </div>
        </EditorialCard>
      </div>

      {/* 2. Search, Quick Filter Pills & Batch Action Bar */}
      <EditorialCard className="p-3.5 space-y-3 border-[var(--border-strong)]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜公司名、主域、国家、采购决策人或邮箱…"
                className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] pl-8 pr-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", "全部"],
                  ["upgraded", `⚡ 多来源合并跃升 (${distribution.upgradedCount})`],
                  ["green_dmu", "85+ 绿标 DMU"],
                  ["expo", "展会来源"],
                  ["csv", "CSV 复活"],
                  ["keyword", "关键词冷拓"],
                  ["radar", "监控雷达中"],
                ] as Array<[QuickFilter, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setQuickFilter(k)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                    quickFilter === k
                      ? k === "upgraded"
                        ? "bg-[var(--clay-500)] text-white border-[var(--clay-600)]"
                        : "bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]"
                      : "bg-white text-[var(--ink-secondary)] border-[var(--border-strong)] hover:bg-[var(--surface-stone)]"
                  )}
                >
                  {label}
                </button>
              ))}
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-[11.5px] font-semibold text-[var(--cobalt-600)] hover:underline px-1 cursor-pointer"
                >
                  重置筛选
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PillBadge tone={backendLive ? "sage" : "neutral"} className="font-mono-code text-[10.5px]">
              <ShieldCheck className="h-3 w-3" />
              {backendLive ? "直连 /api/companies" : "本地资产视图"}
            </PillBadge>
            <button
              type="button"
              onClick={() => void refreshAssets()}
              className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] cursor-pointer"
              title="刷新资产库"
              aria-label="刷新客户资产库"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            </button>
          </div>
        </div>

        {/* Batch Operations Bar (Visible Always, Highlighted when >=1 Selected) */}
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2.5 rounded-[8px] border px-3.5 py-2 transition-colors",
            selectedDomains.length > 0
              ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/55"
              : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
          )}
        >
          <div className="flex items-center gap-2.5 text-[12px]">
            <label className="inline-flex items-center gap-2 font-semibold text-[var(--ink-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={
                  filtered.length > 0 &&
                  filtered.every((c) => selectedDomains.includes(c.rootDomain))
                }
                onChange={toggleSelectAllFiltered}
                className="h-3.5 w-3.5 accent-[var(--clay-500)] cursor-pointer"
              />
              <span>
                {selectedDomains.length > 0
                  ? `已勾选 ${selectedDomains.length} 家客户（共显示 ${filtered.length} 家）`
                  : `全选当前列表 (${filtered.length} 家)`}
              </span>
            </label>
            {selectedDomains.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedDomains([])}
                className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                取消勾选
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              variant="primary"
              size="sm"
              disabled={selectedDomains.length === 0}
              onClick={() => void handleBatchAction(selectedDomains, "outreach")}
            >
              <Send className="h-3.5 w-3.5" />
              一键批量推入 08 触达 ({selectedDomains.length})
            </ActionButton>
            <ActionButton
              variant="cobalt"
              size="sm"
              disabled={selectedDomains.length === 0}
              onClick={() => void handleBatchAction(selectedDomains, "radar")}
            >
              <Radar className="h-3.5 w-3.5" />
              一键加入 09 监控雷达 ({selectedDomains.length})
            </ActionButton>
            <ActionButton variant="secondary" size="sm" onClick={handleExportSelected}>
              <Download className="h-3.5 w-3.5" />
              导出 CSV
            </ActionButton>
          </div>
        </div>
      </EditorialCard>

      {/* 3. High-Density Customer Asset Table */}
      <EditorialCard className="overflow-hidden border-[var(--border-strong)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-[var(--border-hairline)] bg-[var(--surface-stone)]/65 text-[11px] font-semibold text-[var(--ink-muted)]">
              <tr>
                <th className="py-2.5 pl-4 pr-2 w-9">选</th>
                <th className="py-2.5 px-3">企业档案与一企一夹路径</th>
                <th className="py-2.5 px-3">评级 & 合流跃升</th>
                <th className="py-2.5 px-3">来源渠道与角色</th>
                <th className="py-2.5 px-3">首推 DMU 与 85 分验活闸门</th>
                <th className="py-2.5 pl-3 pr-4 text-right">快捷流转 / 360°</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] bg-white">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-[13px] text-[var(--ink-muted)]">
                    没有匹配当前筛选条件的客户档案，
                    <button
                      type="button"
                      onClick={resetAllFilters}
                      className="text-[var(--cobalt-600)] font-semibold hover:underline cursor-pointer"
                    >
                      点击重置筛选
                    </button>
                    ，或前往{" "}
                    <Link href="/expo" className="text-[var(--clay-600)] font-semibold hover:underline">
                      05 展会名片收割台
                    </Link>{" "}
                    导入新线索。
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const isChecked = selectedDomains.includes(c.rootDomain);
                  const topDmu = c.dmuContacts[0];
                  return (
                    <tr
                      key={c.rootDomain}
                      className={cn(
                        "transition-colors hover:bg-[var(--surface-stage)]",
                        isChecked && "bg-[var(--clay-tint)]/25"
                      )}
                    >
                      <td className="py-3 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(c.rootDomain)}
                          className="mt-1 h-3.5 w-3.5 accent-[var(--clay-500)] cursor-pointer"
                          aria-label={`选择 ${c.companyName}`}
                        />
                      </td>

                      {/* Company & Folder Path */}
                      <td className="py-3 px-3 align-top">
                        <button
                          type="button"
                          onClick={() => setActiveDrawerDomain(c.rootDomain)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13.5px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--cobalt-600)] transition-colors">
                              {c.companyName}
                            </span>
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              {c.countryLabel} · {c.tradeBloc}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono-code text-[11px] text-[var(--ink-muted)]">
                            <FolderOpen className="h-3 w-3 text-[var(--clay-500)]" />
                            <span>data/companies/{c.rootDomain}/</span>
                            <span className="text-[var(--ink-subtle)]">({c.files.length} 文件)</span>
                          </div>
                          {c.boothNotes && (
                            <div className="mt-1 max-w-[340px] truncate text-[11px] text-[var(--clay-700)] bg-[var(--clay-tint)]/55 rounded px-1.5 py-0.5">
                              展会备注：{c.boothNotes}
                            </div>
                          )}
                        </button>
                      </td>

                      {/* Grade + Multi-Source Merge Upgrade Badge */}
                      <td className="py-3 px-3 align-top">
                        <div className="flex flex-col items-start gap-1.5">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-[5px] px-2 py-0.5 font-mono-code text-[11.5px] font-bold text-white",
                              c.grade === "A"
                                ? "bg-[var(--clay-500)]"
                                : c.grade === "B"
                                ? "bg-[var(--cobalt-500)]"
                                : c.grade === "C"
                                ? "bg-[#6b6a64]"
                                : "bg-[var(--crimson-500)]"
                            )}
                          >
                            {c.grade} 级 · {c.score.total} 分
                          </span>

                          {c.mergedUpgraded && (
                            <span
                              className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--clay-500)] bg-[#141413] px-2 py-0.5 text-[10.5px] font-bold text-[#fde4c8]"
                              title={c.upgradeNote || "多入口线索同域合并触发评级单调跃升"}
                            >
                              <Sparkles className="h-3 w-3 text-[var(--clay-500)]" />
                              多来源合并跃升
                              {c.previousGrade && c.previousGrade !== c.grade
                                ? ` ${c.previousGrade}→${c.grade}`
                                : ""}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Sources & Channel Tier */}
                      <td className="py-3 px-3 align-top space-y-1.5">
                        <div className="text-[12px] font-semibold text-[var(--ink-secondary)]">
                          {c.channelTierLabel}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {c.sources.map((src) => (
                            <PillBadge
                              key={src}
                              tone={
                                src.startsWith("expo_")
                                  ? "clay"
                                  : src === "csv_revival"
                                  ? "cobalt"
                                  : src === "radar_watchlist"
                                  ? "fig"
                                  : "neutral"
                              }
                              className="text-[10px] px-1.5 py-0"
                            >
                              {getSourceLabelZh(src)}
                            </PillBadge>
                          ))}
                        </div>
                      </td>

                      {/* Top DMU Contact & Verification Gate */}
                      <td className="py-3 px-3 align-top">
                        {topDmu ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-primary)]">
                              <UserCheck className="h-3.5 w-3.5 text-[var(--cobalt-600)] shrink-0" />
                              <span className="truncate max-w-[190px]">{topDmu.fullName}</span>
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)] truncate max-w-[210px]">
                              {topDmu.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {topDmu.email && (
                                <MaskedText
                                  value={topDmu.email}
                                  kind="email"
                                  mono
                                  className="text-[11px] text-[var(--ink-secondary)]"
                                />
                              )}
                              <ConfidenceGateBadge score={topDmu.confidenceScore} compact />
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-[var(--ink-muted)]">待补全 DMU</span>
                        )}
                      </td>

                      {/* Quick Actions + Open 360° Drawer */}
                      <td className="py-3 pl-3 pr-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-end gap-1.5">
                          <div className="flex items-center gap-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleBatchAction([c.rootDomain], "outreach")}
                              className={cn(
                                "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                                c.pushedToOutreach
                                  ? "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                                  : "border-[var(--clay-border)] bg-[var(--clay-tint)] text-[var(--clay-700)] hover:bg-[var(--clay-500)] hover:text-white"
                              )}
                            >
                              <Send className="h-3 w-3 shrink-0" />
                              {c.pushedToOutreach ? "已入触达" : "推触达"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleBatchAction([c.rootDomain], "radar")}
                              className={cn(
                                "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                                c.inRadarWatchlist
                                  ? "border-[var(--fig-border)] bg-[var(--fig-tint)] text-[var(--fig-500)]"
                                  : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                              )}
                              title="加入 09 大客户监控雷达"
                            >
                              <Radar className="h-3 w-3 shrink-0" />
                              {c.inRadarWatchlist ? "监控中" : "雷达"}
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => setActiveDrawerDomain(c.rootDomain)}
                            className="inline-flex items-center gap-1 text-[11.5px] font-bold text-[var(--cobalt-600)] hover:underline whitespace-nowrap cursor-pointer"
                          >
                            打开 360° 详情抽屉
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </EditorialCard>

      {/* Slide-Over 360° Customer Detail Drawer */}
      <Customer360Drawer
        customer={activeCustomer}
        onClose={() => setActiveDrawerDomain(null)}
        onUpdated={(next) =>
          setCustomers((prev) =>
            prev.map((c) => (c.rootDomain === next.rootDomain ? next : c))
          )
        }
        onPushOutreach={(domain) => void handleBatchAction([domain], "outreach")}
        onAddRadar={(domain) => void handleBatchAction([domain], "radar")}
        onToast={showToast}
      />
    </div>
  );
}
