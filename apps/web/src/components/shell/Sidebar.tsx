"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Building2,
  Compass,
  Crosshair,
  FileSpreadsheet,
  Inbox,
  LayoutDashboard,
  QrCode,
  Radar,
  Send,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { getGlobalRadarAndOutreachCounts } from "@/lib/radar-outreach/client";
import { getCachedInboxUnreadSummary } from "@/lib/dashboard/client";
import { cn, PillBadge, type BadgeTone } from "@/components/ui/primitives";

interface NavEntry {
  num: string;
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  badgeTone?: BadgeTone;
  featuredAccent?: "cobalt" | "clay";
}

export function Sidebar() {
  const pathname = usePathname();
  const { supplierDiagnostics, icp, connectedChannelCount, totalEnabledChannels } = useWorkspace();
  const [liveCounts, setLiveCounts] = useState<{
    activeAlerts: number;
    draftPending: number;
    repliedCount: number;
  } | null>(null);
  const [inboxSummary, setInboxSummary] = useState<{ unread: number; highIntent: number } | null>(
    null
  );

  useEffect(() => {
    setLiveCounts(getGlobalRadarAndOutreachCounts());
    setInboxSummary(getCachedInboxUnreadSummary());
  }, [pathname]);

  const dmuActiveCount = icp.dmuRoles.filter(
    (r) => r.enabled && r.priority !== "AVOID_GATEKEEPER"
  ).length;

  const groups: Array<{ title: string; items: NavEntry[] }> = [
    {
      title: "全局总览",
      items: [
        {
          num: "01",
          label: "作战总控台",
          href: "/",
          icon: LayoutDashboard,
          badge: "LIVE",
          badgeTone: "sage",
        },
      ],
    },
    {
      title: "一、配齐标尺与弹药",
      items: [
        {
          num: "02",
          label: "我方企业画像",
          href: "/company",
          icon: Building2,
          badge: `${supplierDiagnostics.score}%`,
          badgeTone: supplierDiagnostics.score >= 85 ? "clay" : "amber",
        },
        {
          num: "03",
          label: "目标客群画像",
          href: "/icp",
          icon: Crosshair,
          badge: `DMU·${dmuActiveCount}`,
          badgeTone: "cobalt",
        },
      ],
    },
    {
      title: "二、多入口发现真买家",
      items: [
        {
          num: "04",
          label: "关键词拓客",
          href: "/hunter",
          icon: Compass,
          badge: "ReAct",
          badgeTone: "neutral",
        },
        {
          num: "05",
          label: "展会与扫码 Agent",
          href: "/expo",
          icon: QrCode,
          badge: "55s",
          badgeTone: "neutral",
        },
        {
          num: "06",
          label: "死名单复活导入",
          href: "/import",
          icon: FileSpreadsheet,
          badge: "缓存",
          badgeTone: "neutral",
        },
      ],
    },
    {
      title: "三、管客户、看跟进、盯时机",
      items: [
        {
          num: "07",
          label: "客户库与分布洞察",
          href: "/customers",
          icon: Users,
          badge: "73",
          badgeTone: "cobalt",
          featuredAccent: "cobalt",
        },
        {
          num: "08",
          label: "跟进与发信看板",
          href: "/outreach",
          icon: Send,
          badge: liveCounts ? `${liveCounts.draftPending} 待审` : "6 待审",
          badgeTone: "clay",
          featuredAccent: "clay",
        },
        {
          num: "8B",
          label: "统一回复收件箱",
          href: "/inbox",
          icon: Inbox,
          badge:
            inboxSummary && inboxSummary.unread > 0
              ? `${inboxSummary.unread} 未读`
              : `${inboxSummary?.highIntent ?? 2} RFQ`,
          badgeTone: "clay",
          featuredAccent: "clay",
        },
        {
          num: "09",
          label: "大客户监控雷达",
          href: "/radar",
          icon: Radar,
          badge: liveCounts ? `${liveCounts.activeAlerts} 异动` : "5 异动",
          badgeTone: "fig",
        },
      ],
    },
  ];

  const isProviderActive = pathname === "/providers";

  return (
    <aside className="fixed inset-y-0 left-0 z-30 flex w-[var(--sidebar-width)] flex-col border-r border-[var(--border-hairline)] bg-[var(--surface-stone)] select-none">
      {/* Brand Header */}
      <div className="flex h-[var(--topbar-height)] items-center justify-between border-b border-[var(--border-hairline)] px-4">
        <Link href="/" className="flex items-center gap-2.5 group">
          <div className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-[var(--ink-primary)] text-[#faf9f5] font-mono-code text-[12px] font-bold tracking-tight">
            TP
          </div>
          <div className="leading-tight">
            <div className="text-[13.5px] font-bold tracking-[-0.015em] text-[var(--ink-primary)]">
              TradePilot
            </div>
            <div className="font-mono-code text-[10px] text-[var(--ink-muted)]">
              Pi Agent · 作战台
            </div>
          </div>
        </Link>
        <span
          className="inline-flex items-center gap-1 rounded-full bg-[var(--sage-tint)] border border-[var(--sage-border)] px-1.5 py-0.5 font-mono-code text-[9.5px] font-semibold text-[var(--sage-600)]"
          title="纯 TypeScript + Pi Agent 多循环引擎在线"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-500)] animate-live-dot" />
          v1
        </span>
      </div>

      {/* Scrollable 9-Entry Workflow Navigation (01 -> 09) */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4" aria-label="外贸作业流主导航">
        {groups.map((group) => (
          <div key={group.title}>
            <div className="px-2 pb-1.5 text-[10.5px] font-semibold tracking-[0.03em] text-[var(--ink-muted)]">
              {group.title}
            </div>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);

                const activeClasses =
                  item.featuredAccent === "cobalt"
                    ? "bg-[var(--cobalt-tint)] border-[var(--cobalt-500)] text-[var(--cobalt-700)] font-semibold"
                    : item.featuredAccent === "clay"
                    ? "bg-[var(--clay-tint)] border-[var(--clay-500)] text-[var(--clay-700)] font-semibold"
                    : "bg-[var(--surface-card)] border-[var(--border-strong)] text-[var(--ink-primary)] font-semibold";

                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={cn(
                        "group flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-1.5 text-[12.5px] transition-all",
                        active
                          ? activeClasses
                          : "border-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]/75 hover:border-[var(--border-hairline)] hover:text-[var(--ink-primary)]"
                      )}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={cn(
                            "font-mono-code text-[10.5px] w-4 shrink-0",
                            active ? "opacity-90 font-bold" : "text-[var(--ink-muted)]"
                          )}
                        >
                          {item.num}
                        </span>
                        <Icon
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            active ? "opacity-100" : "opacity-70 group-hover:opacity-100"
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <PillBadge
                          tone={item.badgeTone}
                          className="px-1.5 py-0 text-[10px] font-mono-code shrink-0"
                        >
                          {item.badge}
                        </PillBadge>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Bottom Dedicated Entry 10: Multi-Provider Hub + Local data/ Health */}
      <div className="border-t border-[var(--border-hairline)] bg-[var(--surface-mat)]/55 p-2.5 space-y-2">
        <Link
          href="/providers"
          className={cn(
            "flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2 text-[12.5px] transition-all",
            isProviderActive
              ? "bg-[var(--surface-card)] border-[var(--ink-primary)] text-[var(--ink-primary)] font-semibold"
              : "bg-[var(--surface-card)]/80 border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--surface-card)]"
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="font-mono-code text-[10.5px] font-bold text-[var(--ink-muted)]">10</span>
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate font-medium">模型与接口配置</span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono-code text-[10.5px] font-semibold text-[var(--sage-600)] shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-500)]" />
            {connectedChannelCount}/{totalEnabledChannels}
          </span>
        </Link>

        <div className="flex items-center justify-between px-1.5 text-[10.5px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1 font-mono-code">
            <Activity className="h-3 w-3 text-[var(--sage-500)]" />
            data/ 一企一夹
          </span>
          <span className="font-mono-code text-[var(--sage-600)]">退信 &lt;2.5%</span>
        </div>
      </div>
    </aside>
  );
}
