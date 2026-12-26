"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  Coins,
  FilterX,
  Globe2,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type { FunnelStats, RunSessionSnapshot, RunStatus } from "@/lib/hunter/types";
import { cn, EditorialCard, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Animated Live Funnel Telemetry Bar
   Smoothly interpolates tabular-nums counters on every SSE `funnel.stats`
   frame + renders a proportional 5-stage visual ribbon & budget warning bar.
   ========================================================================== */

function useAnimatedNumber(target: number, durationMs = 360): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const startVal = currentRef.current;
    if (startVal === target) return;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // easeOutCubic
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (target - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return display;
}

interface Props {
  funnel: FunnelStats;
  status: RunStatus;
  budgetAlert: RunSessionSnapshot["budgetAlert"];
}

export function FunnelTelemetryBar({ funnel, status, budgetAlert }: Props) {
  const totalEliminated = funnel.deadKilled + funnel.peersCut + funnel.retailOrDirectoryCut;
  const totalQualified = funnel.qualifiedA + funnel.qualifiedB;

  const animScanned = Math.round(useAnimatedNumber(funnel.scanned));
  const animCacheHits = Math.round(useAnimatedNumber(funnel.cacheHits));
  const animEliminated = Math.round(useAnimatedNumber(totalEliminated));
  const animQualified = Math.round(useAnimatedNumber(totalQualified));
  const animDmuGreen = Math.round(useAnimatedNumber(funnel.dmuGreenCount));
  const animSpent = useAnimatedNumber(funnel.spentUsd, 420);

  const scanPct = Math.min(100, Math.round((funnel.scanned / Math.max(1, funnel.targetCount)) * 100));
  const budgetPct = Math.min(100, Math.round((funnel.spentUsd / Math.max(0.01, funnel.budgetUsd)) * 100));

  // Proportional funnel bar segments
  const denom = Math.max(1, funnel.scanned);
  const deadPct = (funnel.deadKilled / denom) * 100;
  const peerPct = (funnel.peersCut / denom) * 100;
  const retailPct = (funnel.retailOrDirectoryCut / denom) * 100;
  const buyerPct = (totalQualified / denom) * 100;

  return (
    <div className="space-y-2.5">
      {/* Budget Warning / Hard-Stop Banner */}
      {budgetAlert && (
        <div
          className={cn(
            "flex items-center justify-between gap-3 rounded-[9px] border px-4 py-2 text-[12.5px] font-medium animate-reveal",
            budgetAlert.level === "hard_stop"
              ? "border-[var(--crimson-border)] bg-[var(--crimson-tint)] text-[var(--crimson-600)]"
              : "border-[var(--amber-border)] bg-[var(--amber-tint)] text-[var(--amber-600)]"
          )}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{budgetAlert.message}</span>
          </div>
          <span className="font-mono-code text-[12px] font-bold shrink-0">
            ${budgetAlert.spentUsd.toFixed(4)} / ${budgetAlert.limitUsd.toFixed(2)}
          </span>
        </div>
      )}

      {/* 5-Tile Animated Funnel Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {/* 1. Scanned Domains */}
        <EditorialCard className="p-3.5 relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--ink-muted)] flex items-center gap-1">
              <Globe2 className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
              扫描候选主域
            </span>
            <PillBadge
              tone={status === "running" ? "cobalt" : status === "completed" ? "sage" : "neutral"}
              className="font-mono-code text-[10px] px-1.5 py-0"
            >
              {status === "running" && (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--cobalt-500)] animate-live-dot" />
              )}
              {scanPct}%
            </PillBadge>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono-code text-[26px] font-bold leading-none text-[var(--ink-primary)] tabular-nums">
              {animScanned}
            </span>
            <span className="font-mono-code text-[12px] text-[var(--ink-muted)]">
              / {funnel.targetCount} 站
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--surface-stone)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--cobalt-500)] transition-all duration-300"
              style={{ width: `${scanPct}%` }}
            />
          </div>
        </EditorialCard>

        {/* 2. Eliminated Noise */}
        <EditorialCard className="p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--ink-muted)] flex items-center gap-1">
              <FilterX className="h-3.5 w-3.5 text-[var(--crimson-500)]" />
              淘汰同行 / 死站 / 零售
            </span>
            <span className="font-mono-code text-[10.5px] font-semibold text-[var(--ink-muted)]">
              去噪 {funnel.scanned > 0 ? Math.round((totalEliminated / funnel.scanned) * 100) : 0}%
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono-code text-[26px] font-bold leading-none text-[var(--ink-secondary)] tabular-nums">
              {animEliminated}
            </span>
            <span className="text-[11.5px] text-[var(--ink-muted)]">家已拦截</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono-code text-[10.5px] text-[var(--ink-muted)]">
            <span>同行 {funnel.peersCut}</span>
            <span>·</span>
            <span>死站 {funnel.deadKilled}</span>
            <span>·</span>
            <span>零售/黄页 {funnel.retailOrDirectoryCut}</span>
          </div>
        </EditorialCard>

        {/* 3. Qualified A/B Buyers (Hero Metric!) */}
        <EditorialCard className="p-3.5 border-[var(--clay-border)] bg-gradient-to-br from-white to-[var(--clay-tint)]/35">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--clay-700)] flex items-center gap-1">
              <Award className="h-3.5 w-3.5 text-[var(--clay-600)]" />
              留存 A/B 真买家
            </span>
            <PillBadge tone="clay" className="font-mono-code text-[10px] px-1.5 py-0">
              100% 附原文
            </PillBadge>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-code text-[26px] font-bold leading-none text-[var(--clay-600)] tabular-nums">
              {animQualified}
            </span>
            <span className="font-mono-code text-[11.5px] font-semibold text-[var(--ink-secondary)]">
              A 级 {funnel.qualifiedA} · B 级 {funnel.qualifiedB}
            </span>
          </div>
          <div className="mt-1.5 text-[10.5px] font-mono-code text-[var(--ink-muted)]">
            TinyAgent 按需升阶 {funnel.escalatedTinyAgent} 站（≤15% 控流）
          </div>
        </EditorialCard>

        {/* 4. DMU Verified Green Gate */}
        <EditorialCard className="p-3.5 border-[var(--sage-border)] bg-gradient-to-br from-white to-[var(--sage-tint)]/35">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--sage-600)] flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)]" />
              DMU 85+ 验活绿标
            </span>
            <PillBadge tone="sage" className="font-mono-code text-[10px] px-1.5 py-0">
              退信 &lt;2.5%
            </PillBadge>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-code text-[26px] font-bold leading-none text-[var(--sage-600)] tabular-nums">
              {animDmuGreen}
            </span>
            <span className="font-mono-code text-[11.5px] text-[var(--ink-secondary)]">
              绿标直发 · {funnel.dmuYellowCount} 待审
            </span>
          </div>
          <div className="mt-1.5 text-[10.5px] font-mono-code text-[var(--ink-muted)]">
            L1 /impressum + EU VIES + G1–G4
          </div>
        </EditorialCard>

        {/* 5. Cache Savings & Real-Time Spend */}
        <EditorialCard className="p-3.5 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--ink-muted)] flex items-center gap-1">
              <Coins className="h-3.5 w-3.5 text-[var(--amber-600)]" />
              实耗费用与缓存省钱
            </span>
            <PillBadge tone="sage" className="font-mono-code text-[10px] px-1.5 py-0">
              <Zap className="h-2.5 w-2.5" />
              省 {funnel.cacheSavedPct}%
            </PillBadge>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono-code text-[24px] font-bold leading-none text-[var(--ink-primary)] tabular-nums">
              ${animSpent.toFixed(4)}
            </span>
            <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
              / ${funnel.budgetUsd.toFixed(2)}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono-code text-[var(--ink-muted)]">
            <span>缓存秒跳 {animCacheHits} 站 ($0)</span>
            <span>{funnel.elapsedSec}s</span>
          </div>
          <div className="mt-1 h-1 w-full rounded-full bg-[var(--surface-stone)] overflow-hidden">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300",
                budgetPct >= 80 ? "bg-[var(--amber-500)]" : "bg-[var(--sage-500)]"
              )}
              style={{ width: `${Math.max(4, budgetPct)}%` }}
            />
          </div>
        </EditorialCard>
      </div>

      {/* Live Proportional Funnel Ribbon */}
      {funnel.scanned > 0 && (
        <div className="rounded-[8px] border border-[var(--border-hairline)] bg-white px-3.5 py-2 flex flex-col sm:flex-row sm:items-center gap-2.5">
          <span className="text-[11px] font-semibold text-[var(--ink-muted)] shrink-0">
            实时漏斗分流比例
          </span>
          <div className="flex-1 h-2.5 rounded-full bg-[var(--surface-stone)] overflow-hidden flex">
            {peerPct > 0 && (
              <div
                className="h-full bg-[#c9c5b8] transition-all duration-500"
                style={{ width: `${peerPct}%` }}
                title={`S1 淘汰同行工厂: ${funnel.peersCut}`}
              />
            )}
            {deadPct > 0 && (
              <div
                className="h-full bg-[#df9b94] transition-all duration-500"
                style={{ width: `${deadPct}%` }}
                title={`5s 熔断死站: ${funnel.deadKilled}`}
              />
            )}
            {retailPct > 0 && (
              <div
                className="h-full bg-[#e5d2a7] transition-all duration-500"
                style={{ width: `${retailPct}%` }}
                title={`零售/黄页拦截: ${funnel.retailOrDirectoryCut}`}
              />
            )}
            {buyerPct > 0 && (
              <div
                className="h-full bg-[var(--clay-500)] transition-all duration-500"
                style={{ width: `${Math.max(4, buyerPct)}%` }}
                title={`留存 A/B 真买家: ${totalQualified}`}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono-code text-[10.5px] text-[var(--ink-secondary)] shrink-0">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#c9c5b8]" /> 同行
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#df9b94]" /> 死站
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#e5d2a7]" /> 零售/黄页
            </span>
            <span className="inline-flex items-center gap-1 font-bold text-[var(--clay-600)]">
              <span className="h-2 w-2 rounded-full bg-[var(--clay-500)]" /> 真买家
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
