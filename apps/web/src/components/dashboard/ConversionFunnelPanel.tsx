"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, Filter, ShieldCheck, Sparkles } from "lucide-react";
import type { ConversionFunnelStage } from "@/lib/dashboard/types";
import { cn, EditorialCard, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Page 01 · Editorial SVG Full-Funnel Visualization
   Visualizes: 扫描 → (剔除噪音/缓存分流) → 真买家 → 触达 → 有效回复 → 高意向
   True spatial proportion encoding with crisp vector SVG geometry for 2x video
   ========================================================================== */

const STAGE_COLORS: Record<
  ConversionFunnelStage["tone"],
  { fill: string; stroke: string; text: string; barBg: string }
> = {
  stone: {
    fill: "#e8e6dc",
    stroke: "#c9c5b8",
    text: "#141413",
    barBg: "bg-[var(--surface-mat)]",
  },
  sage: {
    fill: "#edf3ee",
    stroke: "#5e8a6a",
    text: "#446b4f",
    barBg: "bg-[var(--sage-500)]",
  },
  cobalt: {
    fill: "#e7eef6",
    stroke: "#3987e5",
    text: "#1b4b85",
    barBg: "bg-[var(--cobalt-500)]",
  },
  clay: {
    fill: "#f7ede8",
    stroke: "#d97757",
    text: "#963f24",
    barBg: "bg-[var(--clay-500)]",
  },
  fig: {
    fill: "#f8edf1",
    stroke: "#c46686",
    text: "#8f3c59",
    barBg: "bg-[var(--fig-500)]",
  },
  ink: {
    fill: "#141413",
    stroke: "#141413",
    text: "#faf9f5",
    barBg: "bg-[var(--ink-primary)]",
  },
};

export function ConversionFunnelPanel({
  stages,
  cacheSavedUsd,
  hardBounceRatePct,
}: {
  stages: ConversionFunnelStage[];
  cacheSavedUsd: number;
  hardBounceRatePct: number;
}) {
  const scanned = stages.find((s) => s.id === "scanned");
  const filtered = stages.find((s) => s.id === "noise_filtered");
  const mainPipeline = stages.filter((s) => !s.isElimination);
  const maxCount = Math.max(1, scanned?.count ?? 100);

  // Geometric widths for crisp SVG funnel trapezoids (viewBox 0 0 656 236)
  const svgWidth = 656;
  const centerX = 240;
  const maxBarW = 376;
  const minBarW = 92;
  const rowH = 38;
  const gapY = 7;

  const getWidth = (count: number, idx: number) => {
    const ratio = Math.max(0, Math.min(1, count / maxCount));
    // Mild sqrt curve so small high-intent counts remain readable & proportional
    const visualRatio = idx === 0 ? 1 : Math.max(0.24, Math.pow(ratio, 0.56));
    return Math.round(minBarW + (maxBarW - minBarW) * visualRatio);
  };

  return (
    <EditorialCard className="p-4 space-y-3.5 bg-white">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--clay-tint)] text-[var(--clay-600)] shrink-0">
            <Filter className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-[14.5px] font-bold text-[var(--ink-primary)] leading-tight truncate">
              全链路外贸转化漏斗（扫描 → 剔除噪音 → 真买家 → 触达 → 有效回复 → 高意向）
            </h2>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
            <ShieldCheck className="h-3 w-3" />
            缓存省 ${cacheSavedUsd.toFixed(1)} · 退信 {hardBounceRatePct}%
          </PillBadge>
        </div>
      </div>

      {/* Warm-Stone Inner Stage with Crisp Vector Funnel + Noise-Diversion Branch */}
      <div className="rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
          {/* Left 8 cols: Proportional SVG Funnel Geometry */}
          <div className="lg:col-span-8">
            <svg
              viewBox={`0 0 ${svgWidth} 234`}
              className="w-full h-auto select-none"
              role="img"
              aria-label="全链路外贸转化漏斗矢量图"
            >
              {/* Subtle vertical spine */}
              <line
                x1={centerX}
                y1={8}
                x2={centerX}
                y2={226}
                stroke="#e5e2d9"
                strokeWidth="1"
                strokeDasharray="3 3"
              />

              {/* Noise Diversion Callout Branch (off stage 0 -> right side) */}
              {filtered && (
                <g>
                  <path
                    d={`M ${centerX + maxBarW / 2 - 4} 26 C ${centerX + maxBarW / 2 + 28} 26, ${
                      centerX + maxBarW / 2 + 22
                    } 54, ${centerX + maxBarW / 2 + 46} 54`}
                    fill="none"
                    stroke="#5e8a6a"
                    strokeWidth="1.75"
                    strokeDasharray="4 3"
                  />
                  <polygon
                    points={`${centerX + maxBarW / 2 + 44},50 ${centerX + maxBarW / 2 + 52},54 ${
                      centerX + maxBarW / 2 + 44
                    },58`}
                    fill="#5e8a6a"
                  />
                  <rect
                    x={476}
                    y={22}
                    width={174}
                    height={66}
                    rx={8}
                    fill="#edf3ee"
                    stroke="#5e8a6a"
                    strokeWidth="1.25"
                  />
                  <text
                    x={488}
                    y={40}
                    fill="#446b4f"
                    fontSize="10.5"
                    fontWeight="700"
                    fontFamily="var(--font-sans)"
                  >
                    剔除噪音 &amp; 缓存省钱
                  </text>
                  <text
                    x={488}
                    y={61}
                    fill="#141413"
                    fontSize="15.5"
                    fontWeight="800"
                    fontFamily="var(--font-mono)"
                  >
                    -{filtered.count} 站
                    <tspan dx="6" fill="#446b4f" fontSize="10.5" fontWeight="600">
                      ({filtered.pctOfScanned}%)
                    </tspan>
                  </text>
                  <text
                    x={488}
                    y={78}
                    fill="#5c5a54"
                    fontSize="9.5"
                    fontFamily="var(--font-sans)"
                  >
                    同行/黄页/死站自动拦截
                  </text>
                </g>
              )}

              {/* High-Intent Highlight Callout (off final stage -> right side) */}
              {mainPipeline[4] && (
                <g>
                  <path
                    d={`M ${centerX + getWidth(mainPipeline[4].count, 4) / 2 + 4} 206 L 472 206`}
                    fill="none"
                    stroke="#d97757"
                    strokeWidth="1.6"
                  />
                  <circle cx={472} cy={206} r={3.5} fill="#d97757" />
                  <rect
                    x={476}
                    y={178}
                    width={174}
                    height={50}
                    rx={8}
                    fill="#f7ede8"
                    stroke="#d97757"
                    strokeWidth="1.25"
                  />
                  <text
                    x={488}
                    y={197}
                    fill="#963f24"
                    fontSize="10.5"
                    fontWeight="700"
                    fontFamily="var(--font-sans)"
                  >
                    高意向直出飞书抢单
                  </text>
                  <text
                    x={488}
                    y={216}
                    fill="#141413"
                    fontSize="12"
                    fontWeight="700"
                    fontFamily="var(--font-mono)"
                  >
                    {mainPipeline[4].count} 笔 RFQ · 零漏跟
                  </text>
                </g>
              )}

              {/* Main 5 Funnel Trapezoids */}
              {mainPipeline.map((stage, idx) => {
                const topW = getWidth(stage.count, idx);
                const nextStage = mainPipeline[idx + 1];
                const botW = nextStage
                  ? Math.round((topW + getWidth(nextStage.count, idx + 1)) / 2)
                  : Math.max(84, topW - 14);
                const y = 8 + idx * (rowH + gapY);
                const x1 = centerX - topW / 2;
                const x2 = centerX + topW / 2;
                const x3 = centerX + botW / 2;
                const x4 = centerX - botW / 2;
                const col = STAGE_COLORS[stage.tone];
                const isDark = stage.tone === "ink";

                return (
                  <g key={stage.id}>
                    <polygon
                      points={`${x1},${y} ${x2},${y} ${x3},${y + rowH} ${x4},${y + rowH}`}
                      fill={col.fill}
                      stroke={col.stroke}
                      strokeWidth="1.35"
                    />
                    {/* Stage Step Index */}
                    <text
                      x={12}
                      y={y + 23}
                      fill="#73726c"
                      fontSize="10.5"
                      fontWeight="700"
                      fontFamily="var(--font-mono)"
                    >
                      0{idx + 1}
                    </text>
                    {/* Inside Trapezoid Label + Count */}
                    <text
                      x={centerX}
                      y={y + 17}
                      textAnchor="middle"
                      fill={col.text}
                      fontSize="11.5"
                      fontWeight="700"
                      fontFamily="var(--font-sans)"
                    >
                      {stage.shortLabel} · {stage.count}
                    </text>
                    <text
                      x={centerX}
                      y={y + 31}
                      textAnchor="middle"
                      fill={isDark ? "#e8e6dc" : "#5c5a54"}
                      fontSize="9.8"
                      fontWeight="600"
                      fontFamily="var(--font-mono)"
                    >
                      {stage.stepRateLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Right 4 cols: Interactive Clickable Stage Breakdown */}
          <div className="lg:col-span-4 space-y-1.5">
            {stages.map((st) => (
              <Link
                key={st.id}
                href={st.href}
                className={cn(
                  "group flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-1.5 transition-all",
                  st.id === "high_intent"
                    ? "border-[var(--clay-border)] bg-[var(--clay-tint)]/55 hover:border-[var(--clay-500)]"
                    : st.isElimination
                    ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/45 hover:border-[var(--sage-500)]"
                    : "border-[var(--border-hairline)] bg-white hover:border-[var(--border-focus)]"
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn("h-2 w-2 rounded-full shrink-0", STAGE_COLORS[st.tone].barBg)}
                    />
                    <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                      {st.shortLabel}
                    </span>
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)] mt-0.5">
                    {st.note}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-mono-code text-[13px] font-bold text-[var(--ink-primary)]">
                    {st.count}
                  </span>
                  <ArrowRight className="h-3 w-3 text-[var(--ink-subtle)] group-hover:translate-x-0.5 group-hover:text-[var(--ink-primary)] transition-transform" />
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Formula Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)] px-0.5">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3 w-3 text-[var(--clay-500)]" />
          点击右侧任意漏斗层级可直达对应作业台，全部数字实时聚合自 <code className="font-mono-code">data/</code> 本地文件库
        </span>
        <span className="font-mono-code text-[var(--sage-600)] font-semibold">
          净有效询盘转化率：{scanned ? ((stages[5]?.count ?? 0) / Math.max(1, scanned.count) * 100).toFixed(1) : "2.4"}%
        </span>
      </div>
    </EditorialCard>
  );
}
