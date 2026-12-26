"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Activity,
  CheckCircle2,
  Clock,
  GitCommitHorizontal,
  Inbox,
  Kanban,
  ListChecks,
  Radar,
  Send,
  ShieldCheck,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import type { OutreachReviewItem, SenderMailboxQuota } from "@/lib/radar-outreach/types";
import { computeTimezoneWindow } from "@/lib/radar-outreach/engine";
import {
  approveAndEnqueueOutreachItems,
  fetchOutreachState,
  mergeSupplierPdfAssets,
  saveOutreachDraftPatchRemote,
  saveOutreachStateLocal,
} from "@/lib/radar-outreach/client";
import { OutreachWorkbenchPane } from "@/components/outreach/OutreachWorkbenchPane";
import {
  OutreachPulseTimeline,
  OutreachSwimlaneBoard,
} from "@/components/outreach/OutreachBoardAndTimeline";
import { UnifiedReplyInboxPane } from "@/components/outreach/UnifiedReplyInboxPane";
import { InboxSkeleton } from "@/components/ui/skeletons";
import { getCachedInboxUnreadSummary } from "@/lib/dashboard/client";
import { cn, EditorialCard, MaskedText, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Page 08 · 「人机协同批量触达审核台 & 发信状态看板 UI」 (/outreach)
   Aligned with D4.3 DoD #2 + PDF #1 Page 08 + PDF #3 Sec 4:
   - Unifies Scene 1 (Cold Hunter/CSV), Scene 2 (Expo Follow-up), Scene 3 (Radar/Feishu)
   - Supports Feishu Deep-Link: /outreach?draftId=<id>&source=radar
   - 3 Seamless Views: Batch Review Workbench | 4-Col Swimlane Board | Pulse Timeline
   ========================================================================== */

type OutreachViewMode = "workbench" | "inbox" | "board" | "timeline";

const GLOBAL_TIMEZONE_STRIP = [
  { label: "DACH 德语区", tz: "Europe/Berlin", cc: "DE" },
  { label: "英国 UK", tz: "Europe/London", cc: "GB" },
  { label: "美东 US", tz: "America/New_York", cc: "US" },
  { label: "中东 GCC", tz: "Asia/Dubai", cc: "AE" },
];

function OutreachPageInner() {
  const searchParams = useSearchParams();
  const { supplier } = useWorkspace();

  const deepLinkView = searchParams.get("view") ?? searchParams.get("tab");
  const deepLinkIntent = searchParams.get("intent");
  const deepLinkReplyId = searchParams.get("replyId");
  const deepLinkThreadId =
    searchParams.get("threadId") ?? (deepLinkReplyId ? `thr_live_${deepLinkReplyId}` : null);
  const deepLinkDraftId = searchParams.get("draftId");
  const deepLinkSource = searchParams.get("source");
  const deepLinkDomain = searchParams.get("domain");

  const [viewMode, setViewMode] = useState<OutreachViewMode>(() =>
    deepLinkView === "inbox" || deepLinkThreadId || deepLinkIntent ? "inbox" : "workbench"
  );
  const [items, setItems] = useState<OutreachReviewItem[]>([]);
  const [quotas, setQuotas] = useState<SenderMailboxQuota[]>([]);
  const [backendLive, setBackendLive] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [inboxUnread, setInboxUnread] = useState<number>(0);

  useEffect(() => {
    setInboxUnread(getCachedInboxUnreadSummary().unread);
  }, [viewMode]);

  useEffect(() => {
    if (deepLinkView === "inbox" || deepLinkThreadId || deepLinkIntent) {
      setViewMode("inbox");
    }
  }, [deepLinkIntent, deepLinkThreadId, deepLinkView]);

  const attachments = useMemo(() => {
    const base = mergeSupplierPdfAssets(supplier.assets);
    const byId = new Map(base.map((a) => [a.id, a]));
    for (const item of items) {
      for (const att of item.customAttachments ?? []) {
        if (!byId.has(att.id)) byId.set(att.id, att);
      }
    }
    return Array.from(byId.values());
  }, [supplier.assets, items]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const state = await fetchOutreachState();
      if (!active) return;
      setItems(state.items);
      setQuotas(state.quotas);
      setBackendLive(state.backendLive);

      if (deepLinkDraftId) {
        const match = state.items.find(
          (i) => i.id === deepLinkDraftId || i.radarAlertId === deepLinkDraftId
        );
        if (match) {
          setSelectedId(match.id);
          setViewMode("workbench");
          return;
        }
      }
      if (deepLinkDomain) {
        const match = state.items.find((i) => i.rootDomain === deepLinkDomain);
        if (match) {
          setSelectedId(match.id);
          setViewMode("workbench");
          return;
        }
      }
      setSelectedId((cur) => cur ?? state.items[0]?.id ?? null);
    })();
    return () => {
      active = false;
    };
  }, [deepLinkDraftId, deepLinkDomain]);

  const totalSentToday = useMemo(
    () => quotas.reduce((sum, q) => sum + q.sentToday, 0),
    [quotas]
  );
  const totalDailyLimit = useMemo(
    () => Math.max(1, quotas.reduce((sum, q) => sum + q.dailyLimit, 0)),
    [quotas]
  );
  const avgBouncePct = useMemo(() => {
    if (quotas.length === 0) return 1.4;
    const avg = quotas.reduce((sum, q) => sum + q.bounceRatePct, 0) / quotas.length;
    return Number(avg.toFixed(1));
  }, [quotas]);

  const handleUpdateItem = useCallback(
    (next: OutreachReviewItem) => {
      setItems((prev) => {
        const updated = prev.map((x) => (x.id === next.id ? next : x));
        saveOutreachStateLocal(updated, quotas);
        return updated;
      });
      void saveOutreachDraftPatchRemote(next);
    },
    [quotas]
  );

  const handleApproveBatch = useCallback(
    async (ids: string[]) => {
      const res = await approveAndEnqueueOutreachItems(ids, items, quotas, attachments);
      setItems(res.items);
      setQuotas(res.quotas);
      if (res.approvedCount > 0 && res.blockedIds.length === 0) {
        showToast(`已批准 ${res.approvedCount} 封开发信进入时区节流发信队列（随机抖动 180–480s）`);
      } else if (res.approvedCount > 0 && res.blockedIds.length > 0) {
        showToast(
          `已批准 ${res.approvedCount} 封入队；另有 ${res.blockedIds.length} 封因未过四重硬闸门被安全拦截`
        );
      } else {
        showToast("选中草稿未通过发前四重硬拦截墙（请核对 85/55 闸门、退订状态或 10MB 附件上限）");
      }
    },
    [items, quotas, attachments, showToast]
  );

  const handleTogglePause = useCallback(
    (id: string) => {
      setItems((prev) => {
        const updated = prev.map((x) =>
          x.id === id
            ? {
                ...x,
                sequenceStatus:
                  x.sequenceStatus === "paused"
                    ? ("queued_throttled" as const)
                    : ("paused" as const),
              }
            : x
        );
        saveOutreachStateLocal(updated, quotas);
        return updated;
      });
      showToast("已切换该客户发信序列暂停/运行状态");
    },
    [quotas, showToast]
  );

  const handleOpenInWorkbench = useCallback((id: string) => {
    setSelectedId(id);
    setViewMode("workbench");
  }, []);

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

      {/* Top Quota, Hard-Bounce Guard & Global UTC Working Windows Strip */}
      <EditorialCard className="p-4 space-y-3 border-[var(--clay-border)] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Send className="h-4 w-4 text-[var(--clay-600)]" />
              <span className="text-[14.5px] font-bold text-[var(--ink-primary)]">
                今日发信配额：{totalSentToday} / {totalDailyLimit} 封
              </span>
            </div>
            <div className="h-2 w-36 rounded-full bg-[var(--surface-stone)] border border-[var(--clay-border)] overflow-hidden">
              <div
                className="h-full bg-[var(--clay-500)] rounded-full transition-all"
                style={{ width: `${Math.min(100, Math.round((totalSentToday / totalDailyLimit) * 100))}%` }}
              />
            </div>
            <PillBadge tone={avgBouncePct < 2.5 ? "sage" : "crimson"}>
              <ShieldCheck className="h-3 w-3" />
              硬退信 {avgBouncePct}%（红线 &lt;2.5%）
            </PillBadge>
            <PillBadge tone={backendLive ? "sage" : "cobalt"}>
              <Activity className="h-3 w-3" />
              {backendLive ? "D4.2 节流发信引擎直连" : "四重硬墙 + 时区节流就绪"}
            </PillBadge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/radar"
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 text-[12px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
            >
              <Radar className="h-3.5 w-3.5 text-[var(--fig-500)]" />
              查看雷达告警中心
            </Link>

            {/* 4-View Switcher (including Unified Reply Inbox) */}
            <div className="inline-flex flex-wrap rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stone)] p-0.5">
              {(
                [
                  { id: "workbench", label: "批量审核工作台", icon: ListChecks },
                  { id: "inbox", label: "统一回复收件箱", icon: Inbox, badge: inboxUnread },
                  { id: "board", label: "四列泳道看板", icon: Kanban },
                  { id: "timeline", label: "脉冲时间轴", icon: GitCommitHorizontal },
                ] as Array<{
                  id: OutreachViewMode;
                  label: string;
                  icon: React.ComponentType<{ className?: string }>;
                  badge?: number;
                }>
              ).map((tab) => {
                const Icon = tab.icon;
                const active = viewMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setViewMode(tab.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
                      active
                        ? "bg-white text-[var(--ink-primary)] shadow-xs"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {tab.label}
                    {tab.badge && tab.badge > 0 ? (
                      <span className="rounded-full bg-[var(--clay-500)] px-1.5 py-0 font-mono-code text-[10px] text-white">
                        {tab.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Multi-Mailbox Pool + Global IANA Timezone Window Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-hairline)] text-[11.5px]">
          <div className="flex flex-wrap items-center gap-2">
            {quotas.map((box) => (
              <span
                key={box.id}
                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-500)]" />
                <MaskedText value={box.email} kind="email" mono className="text-[11px] font-semibold" />
                <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                  {box.sentToday}/{box.dailyLimit} · 抖动 +{box.nextAvailableInSec}s
                </span>
              </span>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
            {GLOBAL_TIMEZONE_STRIP.map((zone) => {
              const info = computeTimezoneWindow(zone.tz, zone.cc);
              return (
                <span
                  key={zone.tz}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 font-mono-code text-[10.5px]",
                    info.inWorkingWindow
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stone)] text-[var(--ink-muted)]"
                  )}
                  title={`${zone.label} · ${info.workweekLabel}`}
                >
                  <span>{zone.label}</span>
                  <span>{info.localTimeLabel}</span>
                </span>
              );
            })}
          </div>
        </div>
      </EditorialCard>

      {/* Active View */}
      {viewMode === "workbench" && (
        <OutreachWorkbenchPane
          items={items}
          quotas={quotas}
          attachments={attachments}
          selectedId={selectedId}
          deepLinkSource={deepLinkSource}
          onSelectId={setSelectedId}
          onUpdateItem={handleUpdateItem}
          onApproveBatch={handleApproveBatch}
          onToast={showToast}
        />
      )}

      {viewMode === "inbox" && (
        <UnifiedReplyInboxPane
          initialIntent={deepLinkIntent}
          initialThreadId={deepLinkThreadId}
          onToast={showToast}
        />
      )}

      {viewMode === "board" && (
        <OutreachSwimlaneBoard
          items={items}
          onOpenInWorkbench={handleOpenInWorkbench}
          onTogglePause={handleTogglePause}
        />
      )}

      {viewMode === "timeline" && (
        <OutreachPulseTimeline
          items={items}
          onOpenInWorkbench={handleOpenInWorkbench}
        />
      )}
    </div>
  );
}

export default function OutreachBoardPage() {
  return (
    <Suspense fallback={<InboxSkeleton />}>
      <OutreachPageInner />
    </Suspense>
  );
}
