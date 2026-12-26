"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FilterX,
  Loader2,
  ShieldAlert,
  Sparkles,
  Undo2,
  Wrench,
  Zap,
} from "lucide-react";
import type {
  EliminatedDomainItem,
  EliminationReasonCode,
  RunStatus,
  StreamLogEntry,
} from "@/lib/hunter/types";
import { cn, EditorialCard, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Left Column (5/12): Live Pi Agent ReAct Stream + Collapsible Eliminated Drawer
   Implements WDWNFAXK Section 5.2 & Plan DoD #2:
   - Real-time scrolling AI browsing steps, thought bubbles, tool calls,
     `命中缓存 $0` badges, and low-contrast eliminated noise entries
   - Collapsible 「已淘汰噪音（同行/死站/零售/黄页）」drawer with one-click
     「误杀纠偏 → feedback-rules.json」
   ========================================================================== */

const REASON_META: Record<
  EliminationReasonCode,
  { label: string; tone: "neutral" | "crimson" | "amber" | "sage" }
> = {
  peer_factory: { label: "同行制造厂", tone: "crimson" },
  dead_or_blocked: { label: "≤5s 死站/停泊", tone: "crimson" },
  b2c_retail: { label: "B2C 散单零售", tone: "amber" },
  freight_forwarder: { label: "货代/物流", tone: "neutral" },
  directory_yellowpage: { label: "公海黄页目录", tone: "neutral" },
  cached_eliminated: { label: "30d 缓存秒跳", tone: "sage" },
  irrelevant_category: { label: "品类不符", tone: "neutral" },
};

interface Props {
  logs: StreamLogEntry[];
  eliminated: EliminatedDomainItem[];
  status: RunStatus;
  onReportFalseNegative: (item: EliminatedDomainItem) => void;
}

export function ReActStreamPane({
  logs,
  eliminated,
  status,
  onReportFalseNegative,
}: Props) {
  const [filter, setFilter] = useState<"all" | "agent" | "cache" | "eliminated">("all");
  const [autoScroll, setAutoScroll] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const filteredLogs = useMemo(() => {
    switch (filter) {
      case "agent":
        return logs.filter(
          (l) => l.kind === "thought" || l.kind === "tool_call" || l.kind === "tool_result"
        );
      case "cache":
        return logs.filter((l) => l.cacheHit);
      case "eliminated":
        return logs.filter((l) => l.kind === "eliminated");
      default:
        return logs;
    }
  }, [logs, filter]);

  const elimStats = useMemo(() => {
    let peers = 0;
    let dead = 0;
    let retailDir = 0;
    let cached = 0;
    eliminated.forEach((e) => {
      if (e.cacheHit) cached += 1;
      if (e.reasonCode === "peer_factory" || e.reasonCode === "freight_forwarder") peers += 1;
      else if (e.reasonCode === "dead_or_blocked") dead += 1;
      else retailDir += 1;
    });
    return { peers, dead, retailDir, cached };
  }, [eliminated]);

  // Smooth auto-scroll to bottom when new logs arrive
  useEffect(() => {
    if (!autoScroll || !scrollContainerRef.current) return;
    scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
  }, [filteredLogs.length, autoScroll]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 64 && autoScroll) {
      setAutoScroll(false);
    } else if (distanceFromBottom <= 24 && !autoScroll) {
      setAutoScroll(true);
    }
  };

  return (
    <EditorialCard className="flex flex-col h-[680px] overflow-hidden">
      {/* Sticky Pane Header */}
      <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3.5 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-[var(--cobalt-600)]" />
            <h2 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
              AI 浏览官网 ReAct 实时滚屏流
            </h2>
            {status === "running" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cobalt-tint)] border border-[var(--cobalt-border)] px-2 py-0.5 font-mono-code text-[10px] font-semibold text-[var(--cobalt-700)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--cobalt-500)] animate-live-dot" />
                SSE 推流中
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setAutoScroll(true);
              if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
              }
            }}
            className={cn(
              "inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
              autoScroll
                ? "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
            )}
          >
            <ArrowDownToLine className="h-3 w-3" />
            {autoScroll ? "自动滚屏" : "跳回最新"}
          </button>
        </div>

        {/* Stream Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "all" as const, label: `全部 (${logs.length})` },
            { id: "agent" as const, label: "思考与抓页" },
            { id: "cache" as const, label: "命中缓存 $0" },
            { id: "eliminated" as const, label: `淘汰记录 (${eliminated.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={cn(
                "rounded-[5px] border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                filter === tab.id
                  ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[#faf9f5]"
                  : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Scrolling Stream Feed */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 py-3 space-y-2 bg-[var(--canvas-bg)]/55"
      >
        {filteredLogs.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-stone)] text-[var(--ink-muted)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="mt-3 text-[13.5px] font-bold text-[var(--ink-primary)]">
              准备就绪 · 点击上方「启动深潜」开始实时滚屏
            </div>
            <p className="mt-1.5 text-[12px] text-[var(--ink-muted)] leading-relaxed max-w-[320px]">
              启动后将按五步递增漏斗实时滚动 A1 母语扩词、A2 并发抓取首页/产品页/法定页、5s 死站熔断与 S1 同行淘汰理由。
            </p>
          </div>
        ) : (
          filteredLogs.map((entry) => {
            if (entry.kind === "eliminated") {
              const rMeta = entry.reasonCode
                ? REASON_META[entry.reasonCode]
                : { label: "已淘汰", tone: "neutral" as const };
              return (
                <div
                  key={entry.id}
                  className="rounded-[7px] border border-[var(--border-hairline)]/80 bg-[var(--surface-stone)]/60 px-2.5 py-2 text-[11.5px] text-[var(--ink-muted)] animate-reveal"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FilterX className="h-3 w-3 shrink-0 text-[var(--ink-subtle)]" />
                      <span className="font-mono-code font-medium line-through truncate">
                        {entry.domain}
                      </span>
                      <PillBadge tone={rMeta.tone} className="px-1.5 py-0 text-[9.5px]">
                        {rMeta.label}
                      </PillBadge>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-code text-[10px] shrink-0">
                      {entry.cacheHit && (
                        <span className="text-[var(--sage-600)] font-semibold">$0 缓存</span>
                      )}
                      {entry.latencyMs !== undefined && <span>{entry.latencyMs}ms</span>}
                    </div>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-[var(--ink-muted)]">
                    {entry.detail}
                  </p>
                </div>
              );
            }

            if (entry.kind === "qualified" || entry.kind === "dmu") {
              return (
                <div
                  key={entry.id}
                  className={cn(
                    "rounded-[8px] border px-3 py-2 text-[12px] animate-reveal",
                    entry.kind === "dmu"
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/65"
                      : "border-[var(--clay-border)] bg-[var(--clay-tint)]/65"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "font-bold flex items-center gap-1.5",
                        entry.kind === "dmu" ? "text-[var(--sage-600)]" : "text-[var(--clay-700)]"
                      )}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      {entry.title}
                    </span>
                    <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                      #{entry.seq}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[var(--ink-secondary)] leading-snug">
                    {entry.detail}
                  </p>
                </div>
              );
            }

            if (entry.kind === "tool_call" || entry.kind === "tool_result") {
              const isRunningTool = entry.kind === "tool_call" && entry.status === "running";
              return (
                <div
                  key={entry.id}
                  className={cn(
                    "rounded-[8px] border bg-white px-3 py-2 text-[12px] animate-reveal",
                    isRunningTool
                      ? "border-[var(--clay-border)]"
                      : entry.cacheHit
                      ? "border-[var(--sage-border)]"
                      : "border-[var(--border-hairline)]"
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {entry.agentId && (
                        <span className="rounded bg-[var(--surface-stone)] px-1.5 py-0.2 font-mono-code text-[10px] font-bold text-[var(--ink-primary)]">
                          {entry.agentId}
                        </span>
                      )}
                      {isRunningTool ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--clay-500)] shrink-0" />
                      ) : (
                        <Wrench className="h-3 w-3 text-[var(--cobalt-600)] shrink-0" />
                      )}
                      <span className="font-mono-code text-[11.5px] font-semibold text-[var(--ink-primary)] truncate">
                        {entry.title}
                      </span>
                      {entry.domain && (
                        <span className="font-mono-code text-[10.5px] text-[var(--cobalt-600)] truncate">
                          {entry.domain}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {entry.cacheHit && (
                        <PillBadge tone="sage" className="px-1.5 py-0 text-[9.5px] font-mono-code">
                          <Zap className="h-2.5 w-2.5" />
                          命中缓存 $0
                        </PillBadge>
                      )}
                      {entry.latencyMs !== undefined && (
                        <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                          {entry.latencyMs}ms
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)] leading-snug">
                    {entry.detail}
                  </p>
                </div>
              );
            }

            // Thought / System / Budget
            return (
              <div
                key={entry.id}
                className={cn(
                  "rounded-[8px] border px-3 py-2 text-[12px] animate-reveal",
                  entry.kind === "budget"
                    ? "border-[var(--amber-border)] bg-[var(--amber-tint)]/70"
                    : entry.kind === "system"
                    ? "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45"
                    : "border-[var(--border-hairline)] bg-white"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {entry.agentId && (
                      <span className="rounded bg-[var(--cobalt-tint)] px-1.5 py-0.2 font-mono-code text-[10px] font-bold text-[var(--cobalt-700)]">
                        {entry.agentId}
                      </span>
                    )}
                    {entry.kind === "budget" && (
                      <AlertCircle className="h-3.5 w-3.5 text-[var(--amber-600)] shrink-0" />
                    )}
                    <span className="font-semibold text-[var(--ink-primary)] truncate">
                      {entry.title}
                    </span>
                    {entry.domain && (
                      <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)] truncate">
                        {entry.domain}
                      </span>
                    )}
                  </div>
                  <span className="font-mono-code text-[10px] text-[var(--ink-muted)] shrink-0">
                    #{entry.seq}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                  {entry.detail}
                </p>
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible Eliminated Noise Drawer (Folded by Default so it never steals main visual!) */}
      <div className="border-t border-[var(--border-hairline)] bg-[var(--surface-stone)]">
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="h-3.5 w-3.5 text-[var(--crimson-500)] shrink-0" />
            <span className="text-[12px] font-bold text-[var(--ink-primary)]">
              已淘汰噪音抽屉（{eliminated.length} 家明细）
            </span>
            <span className="hidden sm:inline font-mono-code text-[10.5px] text-[var(--ink-muted)]">
              同行 {elimStats.peers} · 死站 {elimStats.dead} · 零售/黄页 {elimStats.retailDir} · 缓存{" "}
              {elimStats.cached}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ink-secondary)] shrink-0">
            {drawerOpen ? "收起" : "展开复核/误杀纠偏"}
            {drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </span>
        </button>

        {drawerOpen && (
          <div className="max-h-[210px] overflow-y-auto border-t border-[var(--border-hairline)] bg-white divide-y divide-[var(--border-hairline)]">
            {eliminated.length === 0 ? (
              <div className="px-4 py-4 text-center text-[11.5px] text-[var(--ink-muted)]">
                暂无淘汰记录
              </div>
            ) : (
              eliminated.map((item) => {
                const rMeta = REASON_META[item.reasonCode];
                return (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2.5 px-3.5 py-2.5 text-[11.5px]"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono-code font-semibold text-[var(--ink-primary)]">
                          {item.domain}
                        </span>
                        <PillBadge tone={rMeta.tone} className="px-1.5 py-0 text-[9.5px]">
                          {rMeta.label}
                        </PillBadge>
                        <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                          {item.latencyMs}ms
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--ink-secondary)] leading-snug">
                        {item.reasonText}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={item.feedbackSubmitted}
                      onClick={() => onReportFalseNegative(item)}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer disabled:cursor-default",
                        item.feedbackSubmitted
                          ? "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                          : "border-[var(--border-strong)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:border-[var(--clay-500)] hover:text-[var(--clay-700)]"
                      )}
                      title="若 AI 误杀真实买家，点击写入 data/icp/feedback-rules.json 下一轮自动生效"
                    >
                      <Undo2 className="h-3 w-3" />
                      {item.feedbackSubmitted ? "已回写纠偏" : "误杀纠偏"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </EditorialCard>
  );
}
