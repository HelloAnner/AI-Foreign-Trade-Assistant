"use client";

import React from "react";
import Link from "next/link";
import { ArrowUpRight, QrCode, TrendingUp } from "lucide-react";
import type { ExpoChannelRoiRow, ExpoHeroMetrics } from "@/lib/dashboard/types";
import { EditorialCard, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Page 01 · Expo ROI & Multi-Channel Attribution Comparison Panel
   Highlights Hannover Messe 55s Booth Proposal & 30-Card 3-Min Harvest ROI
   alongside crisp comparative bars for all 4 acquisition channels.
   ========================================================================== */

export function ExpoChannelRoiPanel({
  channels,
  expoMetrics,
}: {
  channels: ExpoChannelRoiRow[];
  expoMetrics: ExpoHeroMetrics;
}) {
  const maxAB = Math.max(1, ...channels.map((c) => c.gradeABCount));

  return (
    <EditorialCard className="p-4 space-y-3.5 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--cobalt-tint)] text-[var(--cobalt-600)] shrink-0">
            <TrendingUp className="h-3.5 w-3.5" />
          </span>
          <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
            展会 ROI 战报与四入口获客成本归因
          </h2>
        </div>
        <Link
          href="/expo"
          className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--clay-600)] hover:underline"
        >
          进入 05 · 展会收割台 <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Expo Highlight Strip */}
      <div className="rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-8 w-8 items-center justify-center rounded-[7px] bg-white border border-[var(--clay-border)] text-[var(--clay-600)] shrink-0">
            <QrCode className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[13px] font-bold text-[var(--ink-primary)]">
                {expoMetrics.expoBatchName}
              </span>
              <PillBadge tone="clay" className="font-mono-code text-[10px]">
                {expoMetrics.roiMultipleLabel}
              </PillBadge>
            </div>
            <div className="text-[11px] text-[var(--ink-secondary)] mt-0.5">
              {expoMetrics.cardsScanned} 张歪斜名片 {expoMetrics.batchDurationLabel} 收割 ·{" "}
              {expoMetrics.booth55sProposals} 份现场 55s 定制 PDF · {expoMetrics.multiSourceUpgrades}{" "}
              企双源跃升 A 级
            </div>
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[10.5px] text-[var(--ink-muted)]">预估高意向管道</div>
          <div className="font-mono-code text-[16px] font-bold text-[var(--ink-primary)]">
            ${(expoMetrics.estimatedPipelineUsd / 1000).toFixed(0)}k
            <span className="text-[11px] font-normal text-[var(--ink-muted)]"> USD</span>
          </div>
        </div>
      </div>

      {/* 4-Channel Attribution Comparative Bars */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {channels.map((ch) => {
          const widthPct = Math.max(14, Math.round((ch.gradeABCount / maxAB) * 100));
          return (
            <Link
              key={ch.id}
              href={ch.href}
              className="group rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 hover:border-[var(--border-focus)] hover:bg-white transition-all space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="h-2.5 w-2.5 rounded-[3px] shrink-0"
                    style={{ backgroundColor: ch.accentHex }}
                  />
                  <span className="truncate text-[12.5px] font-bold text-[var(--ink-primary)]">
                    {ch.channelLabel}
                  </span>
                </div>
                <span className="font-mono-code text-[11px] font-semibold text-[var(--sage-600)] shrink-0">
                  ${ch.avgCostUsdPerBuyer.toFixed(2)}/买
                </span>
              </div>

              {/* Crisp Proportional Bar */}
              <div className="space-y-1">
                <div className="h-2 w-full rounded-full bg-[var(--surface-mat)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${widthPct}%`, backgroundColor: ch.accentHex }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono-code text-[10.5px] text-[var(--ink-secondary)]">
                  <span>
                    A/B <strong>{ch.gradeABCount}</strong> / {ch.leadsTotal}（{ch.conversionPct}%）
                  </span>
                  <span>
                    回信 <strong>{ch.repliedCount}</strong> · RFQ{" "}
                    <strong className="text-[var(--clay-600)]">{ch.highIntentCount}</strong>
                  </span>
                </div>
              </div>

              <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                {ch.highlightNote}
              </div>
            </Link>
          );
        })}
      </div>
    </EditorialCard>
  );
}
