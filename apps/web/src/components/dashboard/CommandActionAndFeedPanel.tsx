"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  Flame,
  Inbox,
  Radar,
  Radio,
} from "lucide-react";
import type { ActionTodoItem, LiveActivityItem } from "@/lib/dashboard/types";
import {
  cn,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 01 · Right Column: Actionable Todo Queue + Real-Time Radar/IMAP Feed
   ========================================================================== */

type TodoTab = "all" | "replies" | "radar";

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "刚刚";
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 2) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

export function CommandActionAndFeedPanel({
  todos,
  activities,
  unreadInboxCount,
  activeRadarAlerts,
}: {
  todos: ActionTodoItem[];
  activities: LiveActivityItem[];
  unreadInboxCount: number;
  activeRadarAlerts: number;
}) {
  const [todoTab, setTodoTab] = useState<TodoTab>("all");

  const visibleTodos = useMemo(() => {
    if (todoTab === "replies") {
      return todos.filter(
        (t) => t.category === "high_intent_reply" || t.category === "catchall_verify"
      );
    }
    if (todoTab === "radar") {
      return todos.filter((t) => t.category === "radar_alert");
    }
    return todos;
  }, [todoTab, todos]);

  return (
    <div className="space-y-4">
      {/* 1. Actionable Priority Todo Queue */}
      <EditorialCard className="p-4 space-y-3 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--clay-tint)] text-[var(--clay-600)]">
              <Flame className="h-3.5 w-3.5" />
            </span>
            <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
              今日作战待办（高意向优先）
            </h2>
          </div>

          <div className="inline-flex rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stone)] p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: `全部 ${todos.length}` },
                { id: "replies", label: `回信 ${unreadInboxCount}` },
                { id: "radar", label: `雷达 ${activeRadarAlerts}` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTodoTab(tab.id)}
                className={cn(
                  "rounded-[4px] px-2 py-0.5 font-semibold transition-all cursor-pointer",
                  todoTab === tab.id
                    ? "bg-white text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          {visibleTodos.length === 0 ? (
            <div className="rounded-[8px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-stage)] p-5 text-center text-[12px] text-[var(--ink-muted)]">
              <CheckCircle2 className="h-4 w-4 mx-auto mb-1 text-[var(--sage-600)]" />
              当前分类待办已清零
            </div>
          ) : (
            visibleTodos.map((todo) => (
              <Link
                key={todo.id}
                href={todo.href}
                className={cn(
                  "group block rounded-[8px] border p-3 transition-all",
                  todo.priority === "urgent"
                    ? "border-[var(--clay-border)] bg-[var(--clay-tint)]/28 hover:border-[var(--clay-500)] hover:bg-[var(--clay-tint)]/45"
                    : "border-[var(--border-hairline)] bg-[var(--surface-stage)] hover:border-[var(--border-focus)] hover:bg-white"
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <PillBadge
                      tone={
                        todo.category === "high_intent_reply"
                          ? "clay"
                          : todo.category === "radar_alert"
                          ? "fig"
                          : "amber"
                      }
                      className="px-1.5 py-0 text-[10px]"
                    >
                      {todo.categoryLabel}
                    </PillBadge>
                    <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                      {todo.metaTag}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--clay-600)] shrink-0 group-hover:translate-x-0.5 transition-transform">
                    {todo.ctaLabel}
                    <ArrowRight className="h-3 w-3" />
                  </span>
                </div>

                <div className="mt-1.5 text-[12.5px] font-bold text-[var(--ink-primary)] leading-snug">
                  {todo.title}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)] line-clamp-1">
                  {todo.subtitle}
                </div>
                {todo.contactEmail && (
                  <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--ink-muted)]">
                    <MaskedText value={todo.contactEmail} kind="email" mono />
                    <span className="font-mono-code">{formatRelativeTime(todo.timestamp)}</span>
                  </div>
                )}
              </Link>
            ))
          )}
        </div>
      </EditorialCard>

      {/* 2. Live Radar & IMAP Activity Stream */}
      <EditorialCard className="p-4 space-y-3 bg-white">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--fig-tint)] text-[var(--fig-500)]">
              <Radio className="h-3.5 w-3.5" />
            </span>
            <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
              实时作战动态（IMAP 熔断 &amp; 雷达异动）
            </h2>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <Link
              href="/outreach?view=inbox"
              className="inline-flex items-center gap-1 font-semibold text-[var(--cobalt-600)] hover:underline"
            >
              <Inbox className="h-3 w-3" />
              收件箱
            </Link>
            <span className="text-[var(--border-strong)]">·</span>
            <Link
              href="/radar"
              className="inline-flex items-center gap-1 font-semibold text-[var(--fig-500)] hover:underline"
            >
              <Radar className="h-3 w-3" />
              雷达
            </Link>
          </div>
        </div>

        <div className="relative space-y-2.5 pl-3 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-[var(--border-hairline)]">
          {activities.map((act) => (
            <Link
              key={act.id}
              href={act.href}
              className="group relative block rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-2 hover:border-[var(--border-focus)] hover:bg-white transition-all"
            >
              <span
                className={cn(
                  "absolute -left-[10.5px] top-3 h-2 w-2 rounded-full ring-2 ring-white",
                  act.tone === "clay"
                    ? "bg-[var(--clay-500)]"
                    : act.tone === "fig"
                    ? "bg-[var(--fig-500)]"
                    : act.tone === "cobalt"
                    ? "bg-[var(--cobalt-500)]"
                    : act.tone === "sage"
                    ? "bg-[var(--sage-500)]"
                    : "bg-[var(--ink-muted)]"
                )}
              />
              <div className="flex items-center justify-between gap-2">
                <PillBadge tone={act.tone} className="px-1.5 py-0 text-[10px] font-mono-code">
                  {act.kind === "radar_alert" && <BellRing className="h-2.5 w-2.5" />}
                  {act.badge}
                </PillBadge>
                <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                  {formatRelativeTime(act.timestamp)}
                </span>
              </div>
              <div className="mt-1 text-[12px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--clay-600)] transition-colors">
                {act.title}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ink-muted)] line-clamp-1">
                {act.detail}
              </div>
            </Link>
          ))}
        </div>
      </EditorialCard>
    </div>
  );
}
