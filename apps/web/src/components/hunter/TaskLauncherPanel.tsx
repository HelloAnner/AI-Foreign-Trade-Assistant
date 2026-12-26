"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  FastForward,
  Languages,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
} from "lucide-react";
import type { HunterRunConfig, RunStatus } from "@/lib/hunter/types";
import {
  buildNativeQueryPack,
  HUNTER_PRESETS,
  TARGET_MARKETS,
} from "@/lib/hunter/query-pack";
import { ActionButton, cn, EditorialCard, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Task Launcher & Native-Language Query Pack Builder
   Explicitly highlights User's p.5 Approved Insight:
   "用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因"
   ========================================================================== */

interface Props {
  config: HunterRunConfig;
  status: RunStatus;
  modeUsed: "backend_sse" | "live_demo";
  speed: 1 | 2;
  buyerCount: number;
  onChangeConfig: (next: HunterRunConfig) => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onToggleSpeed: () => void;
  onExport: (format: "csv" | "json") => void;
  onBatchPush: (destination: "outreach" | "radar") => void;
  showTopology: boolean;
  onToggleTopology: () => void;
}

export function TaskLauncherPanel({
  config,
  status,
  modeUsed,
  speed,
  buyerCount,
  onChangeConfig,
  onStart,
  onPause,
  onResume,
  onCancel,
  onToggleSpeed,
  onExport,
  onBatchPush,
  showTopology,
  onToggleTopology,
}: Props) {
  const [expanded, setExpanded] = useState(true);
  const isRunning = status === "running";
  const isPaused = status === "paused";
  const isActive = isRunning || isPaused;

  const selectedMarket =
    TARGET_MARKETS.find((m) => m.code === config.targetCountry) ?? TARGET_MARKETS[0]!;
  const activePreset = HUNTER_PRESETS.find((p) => p.countryCode === config.targetCountry);

  const handleApplyPreset = (presetId: string) => {
    const preset = HUNTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const market = TARGET_MARKETS.find((m) => m.code === preset.countryCode) ?? TARGET_MARKETS[0]!;
    onChangeConfig({
      ...config,
      category: preset.category,
      targetCountry: preset.countryCode,
      targetBloc: market.bloc,
      targetCount: preset.defaultCount,
      routingMode: preset.routingMode,
      queryPack: preset.queryPack.map((q) => ({ ...q })),
    });
  };

  const handleCategoryChange = (category: string) => {
    onChangeConfig({
      ...config,
      category,
      queryPack: buildNativeQueryPack(category, config.targetCountry),
    });
  };

  const handleCountryChange = (countryCode: string) => {
    const market = TARGET_MARKETS.find((m) => m.code === countryCode) ?? TARGET_MARKETS[0]!;
    onChangeConfig({
      ...config,
      targetCountry: countryCode,
      targetBloc: market.bloc,
      queryPack: buildNativeQueryPack(config.category, countryCode),
    });
  };

  const toggleQuerySlot = (slotId: string) => {
    const nextPack = config.queryPack.map((q) =>
      q.id === slotId ? { ...q, enabled: !q.enabled } : q
    );
    if (nextPack.every((q) => !q.enabled)) return; // keep at least 1 slot enabled
    onChangeConfig({ ...config, queryPack: nextPack });
  };

  const enabledSlotsCount = config.queryPack.filter((q) => q.enabled).length;

  return (
    <EditorialCard className="overflow-hidden">
      {/* Top Command Control Strip (Always Visible) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[var(--surface-stage)] border-b border-[var(--border-hairline)]">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--clay-500)] text-white">
            <Compass className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-bold text-[var(--ink-primary)] truncate">
                {config.category || "工业外贸关键词拓客"}
              </span>
              <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                {selectedMarket.flag} {selectedMarket.code} · {selectedMarket.nativeLangName}母语扩词
              </PillBadge>
              <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
                {config.routingMode === "free_opensource_first"
                  ? "免费开源优先 ~$0.04/百站"
                  : "商业极速托管 ~$0.14/百站"}
              </PillBadge>
              {status !== "idle" && (
                <PillBadge
                  tone={modeUsed === "backend_sse" ? "sage" : "neutral"}
                  className="font-mono-code text-[10px]"
                >
                  {modeUsed === "backend_sse" ? "SSE 后端直连" : "12 事件 SSE 实录流"}
                </PillBadge>
              )}
            </div>
          </div>
        </div>

        {/* Right Controls: Launch / Pause / Resume / Cancel / Speed / Export / Push */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isActive ? (
            <ActionButton
              variant="primary"
              size="md"
              onClick={() => {
                setExpanded(false);
                onStart();
              }}
              className="font-bold shadow-xs"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {status === "completed" ? "再次深潜（命中缓存省钱）" : `启动 ${config.targetCount} 站深潜`}
            </ActionButton>
          ) : (
            <>
              {isRunning ? (
                <ActionButton variant="secondary" size="sm" onClick={onPause}>
                  <Pause className="h-3.5 w-3.5 text-[var(--amber-600)]" />
                  暂停（落检查点）
                </ActionButton>
              ) : (
                <ActionButton variant="primary" size="sm" onClick={onResume}>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  从检查点继续
                </ActionButton>
              )}
              <ActionButton variant="danger" size="sm" onClick={onCancel}>
                <Square className="h-3 w-3 fill-current" />
                终止
              </ActionButton>
            </>
          )}

          <button
            type="button"
            onClick={onToggleSpeed}
            title="切换 SSE 演示推流节奏（1x 真实节奏 / 2x 录屏快进）"
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 font-mono-code text-[11px] font-semibold transition-colors cursor-pointer",
              speed === 2
                ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
            )}
          >
            <FastForward className="h-3 w-3" />
            {speed}x
          </button>

          <button
            type="button"
            onClick={onToggleTopology}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 text-[11.5px] font-medium transition-colors cursor-pointer",
              showTopology
                ? "border-[var(--clay-border)] bg-[var(--clay-tint)]/60 text-[var(--clay-700)]"
                : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
            )}
          >
            <Sparkles className="h-3 w-3" />
            传包拓扑
          </button>

          {buyerCount > 0 && (
            <div className="flex items-center gap-1.5 pl-1.5 border-l border-[var(--border-hairline)]">
              <ActionButton variant="secondary" size="sm" onClick={() => onExport("csv")}>
                <Download className="h-3.5 w-3.5" />
                导出 CSV
              </ActionButton>
              <ActionButton
                variant="cobalt"
                size="sm"
                onClick={() => onBatchPush("outreach")}
                title="将当前筛选出的绿标真买家送入 08 跟进发信看板"
              >
                <Send className="h-3 w-3" />
                送入触达
              </ActionButton>
              <ActionButton
                variant="secondary"
                size="sm"
                onClick={() => onBatchPush("radar")}
                title="将当前真买家加入 09 大客户监控雷达"
              >
                <Radar className="h-3.5 w-3.5 text-[var(--fig-500)]" />
                加雷达
              </ActionButton>
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-white px-2 text-[11.5px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            {expanded ? "收起配置" : "展开扩词配置"}
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Expandable Task Launch Form + Native-Language Query Pack Inspector */}
      {expanded && (
        <div className="p-4 space-y-3.5 bg-white">
          {/* Quick Presets Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] font-semibold text-[var(--ink-muted)] mr-1">
                一键装填高难实测品类：
              </span>
              {HUNTER_PRESETS.map((p) => {
                const selected = config.category === p.category && config.targetCountry === p.countryCode;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={isActive}
                    onClick={() => handleApplyPreset(p.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer disabled:opacity-50",
                      selected
                        ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)] font-semibold"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:border-[var(--border-focus)]"
                    )}
                  >
                    <span>{p.title}</span>
                    <span className="rounded bg-white/80 px-1 py-0.2 font-mono-code text-[10px] text-[var(--ink-muted)]">
                      {p.badge}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 text-[11px] font-mono-code text-[var(--ink-muted)]">
              <span>法定公示页自动路由：</span>
              <PillBadge tone="neutral" className="font-mono-code text-[10.5px]">
                {selectedMarket.statutoryPath}
              </PillBadge>
            </div>
          </div>

          {/* Core Parameter Inputs Grid */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4 space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                产品品类 / 材质规格（支持中文或英文）
              </label>
              <input
                type="text"
                disabled={isActive}
                value={config.category}
                onChange={(e) => handleCategoryChange(e.target.value)}
                placeholder="例如：工业阀门（316L 不锈钢球阀 / 蝶阀）"
                className="w-full h-9 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 text-[13px] text-[var(--ink-primary)] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="md:col-span-3 space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                目的国 / 贸易区（自动映射母语词库）
              </label>
              <select
                disabled={isActive}
                value={config.targetCountry}
                onChange={(e) => handleCountryChange(e.target.value)}
                className="w-full h-9 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 text-[13px] text-[var(--ink-primary)] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none disabled:opacity-60"
              >
                {TARGET_MARKETS.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.flag} {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2 space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                目标扫描规模
              </label>
              <div className="grid grid-cols-2 gap-1.5 h-9">
                {([50, 100] as const).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    disabled={isActive}
                    onClick={() => onChangeConfig({ ...config, targetCount: cnt })}
                    className={cn(
                      "rounded-[7px] border font-mono-code text-[12px] font-semibold transition-all cursor-pointer disabled:opacity-50",
                      config.targetCount === cnt
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)]"
                    )}
                  >
                    {cnt} 站
                  </button>
                ))}
              </div>
            </div>

            <div className="md:col-span-3 space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                三阶成本瀑布路由档位
              </label>
              <div className="grid grid-cols-2 gap-1.5 h-9">
                <button
                  type="button"
                  disabled={isActive}
                  onClick={() =>
                    onChangeConfig({ ...config, routingMode: "free_opensource_first" })
                  }
                  className={cn(
                    "rounded-[7px] border px-2 text-[11.5px] font-semibold transition-all cursor-pointer disabled:opacity-50",
                    config.routingMode === "free_opensource_first"
                      ? "border-[var(--sage-500)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)]"
                  )}
                >
                  开源优先 $0.04
                </button>
                <button
                  type="button"
                  disabled={isActive}
                  onClick={() =>
                    onChangeConfig({ ...config, routingMode: "commercial_fast_hosted" })
                  }
                  className={cn(
                    "rounded-[7px] border px-2 text-[11.5px] font-semibold transition-all cursor-pointer disabled:opacity-50",
                    config.routingMode === "commercial_fast_hosted"
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)]"
                  )}
                >
                  托管极速 $0.14
                </button>
              </div>
            </div>
          </div>

          {/* Native-Language Query Pack Showcase (Directly Addresses User p.5 Highlight!) */}
          <div className="rounded-[9px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/28 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--cobalt-700)]">
                  <Languages className="h-4 w-4" />
                  A1 多语种母语扩词包（已启用 {enabledSlotsCount}/{config.queryPack.length} 槽位）
                </span>
                <PillBadge tone="cobalt" className="text-[10.5px]">
                  {activePreset?.nativeRecallBoostText ??
                    `${selectedMarket.nativeLangName}本土术语 + 渠道词，避开纯英文泛词低召回陷阱`}
                </PillBadge>
              </div>

              {selectedMarket.nativeLang !== "EN" && (
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="line-through text-[var(--crimson-600)] font-mono-code bg-[var(--crimson-tint)] px-1.5 py-0.5 rounded">
                    ✕ {activePreset?.englishGenericExample ?? "Germany industrial valve buyer"}
                  </span>
                  <span className="text-[var(--ink-muted)] hidden xl:inline">
                    纯英文泛词搜非英语工业强国 → 召回率偏低头号原因
                  </span>
                </div>
              )}
            </div>

            {/* Query Pack Slot Pills */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
              {config.queryPack.map((slot) => (
                <button
                  key={slot.id}
                  type="button"
                  disabled={isActive}
                  onClick={() => toggleQuerySlot(slot.id)}
                  className={cn(
                    "rounded-[7px] border p-2.5 text-left transition-all cursor-pointer disabled:cursor-default",
                    slot.enabled
                      ? "border-[var(--cobalt-border)] bg-white hover:border-[var(--cobalt-500)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stone)]/60 opacity-55"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="font-mono-code text-[11px] font-bold text-[var(--ink-primary)] whitespace-nowrap">
                        {slot.slotLabel}
                      </span>
                      <PillBadge
                        tone={slot.isNative ? "clay" : "neutral"}
                        className="px-1.5 py-0 text-[9.5px] font-mono-code"
                      >
                        {slot.language} {slot.isNative ? "母语" : "双语补充"}
                      </PillBadge>
                    </div>
                    <span className="text-[10.5px] text-[var(--ink-muted)] truncate">
                      {slot.targetBuyerType}
                    </span>
                  </div>
                  <div className="mt-1.5 font-mono-code text-[11px] text-[var(--ink-secondary)] line-clamp-1">
                    {slot.query}
                  </div>
                </button>
              ))}
            </div>

            {/* Deterministic Negative Operators Strip */}
            <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--crimson-600)]">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  外层强排除算子（源头切掉 60% 黄页/零售）:
                </span>
                {config.negativeOperators.map((op) => (
                  <span
                    key={op}
                    className="rounded bg-white/90 border border-[var(--crimson-border)] px-1.5 py-0.2 font-mono-code text-[10.5px] text-[var(--crimson-600)]"
                  >
                    {op}
                  </span>
                ))}
              </div>
              <button
                type="button"
                disabled={isActive}
                onClick={() =>
                  onChangeConfig({
                    ...config,
                    queryPack: buildNativeQueryPack(config.category, config.targetCountry),
                  })
                }
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--cobalt-600)] hover:underline cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" />
                重置母语扩词
              </button>
            </div>
          </div>
        </div>
      )}
    </EditorialCard>
  );
}
