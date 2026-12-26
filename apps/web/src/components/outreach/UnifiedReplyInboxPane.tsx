"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Archive,
  BellRing,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Flame,
  Inbox,
  MailCheck,
  MessageCircle,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  UserPlus,
} from "lucide-react";
import type {
  AiReplyDraftVariant,
  InboxCountsSummary,
  InboxIntentCategory,
  UnifiedInboxThread,
} from "@/lib/dashboard/types";
import { INTENT_META } from "@/lib/dashboard/seed-data";
import {
  computeClientInboxCounts,
  fetchUnifiedInbox,
  submitInboxThreadAction,
} from "@/lib/dashboard/client";
import { buildWhatsAppLaunchUrl } from "@/lib/radar-outreach/engine";
import { useDemoMask } from "@/contexts/demo-mask-context";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";
import { InboxSkeleton } from "@/components/ui/skeletons";

/* ==========================================================================
   Unified Reply Inbox Pane
   - Filterable by all 6 S5 AI intent categories + unread/needs-reply toggle
   - Displays full outbound/inbound thread + IMAP 90s circuit-breaker audit
   - One-click adopt AI reply draft -> editable composer -> send & persist
   - Bounce backup-DMU handoff + Unsubscribe suppression proof
   ========================================================================== */

const INTENT_ORDER: InboxIntentCategory[] = [
  "positive_rfq",
  "question",
  "not_now",
  "auto_ooo",
  "unsubscribe",
  "bounce",
];

function maskInlineSensitiveCopy(text: string, masked: boolean): string {
  if (!masked || !text) return text;
  // Mask any inline email address inside reply body while keeping prose readable
  return text.replace(
    /([a-zA-Z0-9._%+-]{1,3})[a-zA-Z0-9._%+-]*@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
    "$1***@$2"
  );
}

function formatTs(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function UnifiedReplyInboxPane({
  initialIntent,
  initialThreadId,
  onToast,
}: {
  initialIntent?: string | null;
  initialThreadId?: string | null;
  onToast?: (msg: string) => void;
}) {
  const { masked } = useDemoMask();

  const [threads, setThreads] = useState<UnifiedInboxThread[]>([]);
  const [counts, setCounts] = useState<InboxCountsSummary | null>(null);
  const [dataMode, setDataMode] = useState<"live" | "hybrid" | "demo">("demo");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [intentFilter, setIntentFilter] = useState<InboxIntentCategory | "all">(() => {
    if (initialIntent && INTENT_ORDER.includes(initialIntent as InboxIntentCategory)) {
      return initialIntent as InboxIntentCategory;
    }
    return "all";
  });
  const [onlyNeedsReply, setOnlyNeedsReply] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialThreadId ?? null);

  // Composer state
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [replySubject, setReplySubject] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [replyAttachments, setReplyAttachments] = useState<string[]>([]);
  const [composerFlash, setComposerFlash] = useState(false);
  const [sending, setSending] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string) => {
      if (onToast) {
        onToast(msg);
      } else {
        setLocalToast(msg);
        window.setTimeout(() => setLocalToast((cur) => (cur === msg ? null : cur)), 3400);
      }
    },
    [onToast]
  );

  const loadInbox = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await fetchUnifiedInbox();
        setThreads(res.threads);
        setCounts(res.counts);
        setDataMode(res.dataMode);
        setSelectedId((cur) => {
          if (initialThreadId && res.threads.some((t) => t.id === initialThreadId)) {
            return initialThreadId;
          }
          if (cur && res.threads.some((t) => t.id === cur)) return cur;
          return res.threads[0]?.id ?? null;
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [initialThreadId]
  );

  useEffect(() => {
    void loadInbox(false);
  }, [loadInbox]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (intentFilter !== "all" && t.intent !== intentFilter) return false;
      if (onlyNeedsReply && t.status !== "needs_reply") return false;
      if (q) {
        const hay = `${t.companyName} ${t.rootDomain} ${t.contactName} ${t.contactEmail} ${t.intentSummaryZh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [intentFilter, onlyNeedsReply, searchQuery, threads]);

  const activeThread = useMemo(() => {
    return (
      filteredThreads.find((t) => t.id === selectedId) ??
      threads.find((t) => t.id === selectedId) ??
      filteredThreads[0] ??
      null
    );
  }, [filteredThreads, selectedId, threads]);

  // Reset composer when switching active thread
  useEffect(() => {
    if (!activeThread) return;
    const firstDraft = activeThread.aiDrafts[0];
    setSelectedVariantId(firstDraft?.id ?? null);
    setReplySubject(
      firstDraft?.subject ??
        `Re: ${(activeThread.messages[0]?.subject ?? activeThread.companyName).replace(/^Re:\s*/i, "")}`
    );
    setReplyBody("");
    setReplyAttachments(firstDraft?.recommendedAttachments ?? []);
  }, [activeThread?.id]);

  const activeDraftVariant: AiReplyDraftVariant | null = useMemo(() => {
    if (!activeThread || activeThread.aiDrafts.length === 0) return null;
    return (
      activeThread.aiDrafts.find((d) => d.id === selectedVariantId) ??
      activeThread.aiDrafts[0] ??
      null
    );
  }, [activeThread, selectedVariantId]);

  const handleSelectThread = async (thread: UnifiedInboxThread) => {
    setSelectedId(thread.id);
    if (thread.unread) {
      const res = await submitInboxThreadAction({
        threadId: thread.id,
        action: "mark_read",
        currentThreads: threads,
      });
      setThreads(res.threads);
      setCounts(computeClientInboxCounts(res.threads));
    }
  };

  const handleAdoptDraft = (variant: AiReplyDraftVariant) => {
    setSelectedVariantId(variant.id);
    setReplySubject(variant.subject);
    setReplyBody(variant.bodyText);
    setReplyAttachments(variant.recommendedAttachments);
    setComposerFlash(true);
    window.setTimeout(() => setComposerFlash(false), 1200);
    notify(`已一键采纳 AI 回复草稿「${variant.label}」，可微调后直接发送`);
  };

  const handleSendReply = async () => {
    if (!activeThread) return;
    if (!replyBody.trim()) {
      notify("请先点击「一键采纳 AI 回复草稿」或输入回复正文");
      return;
    }
    setSending(true);
    try {
      const res = await submitInboxThreadAction({
        threadId: activeThread.id,
        action: "adopt_and_send",
        draftId: activeDraftVariant?.id,
        subject: replySubject,
        bodyText: replyBody,
        attachments: replyAttachments,
        currentThreads: threads,
      });
      setThreads(res.threads);
      setCounts(computeClientInboxCounts(res.threads));
      setReplyBody("");
      notify(
        `已回复 ${activeThread.contactName}（${activeThread.companyName}）并同步落盘会话记录`
      );
    } finally {
      setSending(false);
    }
  };

  const handleSwitchBackupDmu = async () => {
    if (!activeThread?.backupDmuSuggestion) return;
    setSending(true);
    try {
      const res = await submitInboxThreadAction({
        threadId: activeThread.id,
        action: "switch_backup_dmu",
        draftId: activeDraftVariant?.id,
        currentThreads: threads,
      });
      setThreads(res.threads);
      setCounts(computeClientInboxCounts(res.threads));
      notify(
        `已切换备选 DMU ${activeThread.backupDmuSuggestion.fullName}（${activeThread.backupDmuSuggestion.confidenceScore}分绿标）接力跟进`
      );
    } finally {
      setSending(false);
    }
  };

  const handleArchiveThread = async () => {
    if (!activeThread) return;
    const res = await submitInboxThreadAction({
      threadId: activeThread.id,
      action: "archive",
      currentThreads: threads,
    });
    setThreads(res.threads);
    setCounts(computeClientInboxCounts(res.threads));
    notify(`已归档 ${activeThread.companyName} 会话`);
  };

  if (loading) {
    return <InboxSkeleton />;
  }

  const liveCounts = counts ?? computeClientInboxCounts(threads);
  const waUrl =
    activeThread?.contactWhatsapp && activeThread?.whatsappQuickReply
      ? buildWhatsAppLaunchUrl(activeThread.contactWhatsapp, activeThread.whatsappQuickReply)
      : null;

  return (
    <div className="space-y-3.5 animate-reveal">
      {localToast && (
        <div className="fixed bottom-5 right-6 z-50 animate-reveal">
          <PillBadge
            tone="sage"
            className="px-3.5 py-2 text-[12.5px] shadow-lg bg-white border-[var(--sage-500)]"
          >
            <CheckCircle2 className="h-4 w-4 text-[var(--sage-600)]" />
            {localToast}
          </PillBadge>
        </div>
      )}

      {/* Top Intent Classification Filter Bar */}
      <EditorialCard className="p-3 bg-white space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setIntentFilter("all")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
                intentFilter === "all"
                  ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[#faf9f5]"
                  : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]"
              )}
            >
              <Inbox className="h-3.5 w-3.5" />
              <span>全部回信</span>
              <span className="font-mono-code text-[11px] opacity-80">{liveCounts.total}</span>
            </button>

            {INTENT_ORDER.map((intent) => {
              const meta = INTENT_META[intent];
              const count = liveCounts.byIntent[intent];
              const active = intentFilter === intent;
              return (
                <button
                  key={intent}
                  type="button"
                  onClick={() => setIntentFilter(intent)}
                  title={meta.description}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
                    active
                      ? intent === "positive_rfq"
                        ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                        : intent === "question"
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                        : intent === "unsubscribe"
                        ? "border-[var(--crimson-500)] bg-[var(--crimson-tint)] text-[var(--crimson-600)]"
                        : intent === "bounce"
                        ? "border-[var(--fig-500)] bg-[var(--fig-tint)] text-[var(--fig-500)]"
                        : "border-[var(--border-strong)] bg-[var(--surface-stone)] text-[var(--ink-primary)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                  )}
                >
                  {intent === "positive_rfq" && <Flame className="h-3 w-3 text-[var(--clay-600)]" />}
                  <span>{meta.shortLabel}</span>
                  <span className="font-mono-code text-[11px] opacity-75">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyNeedsReply}
                onChange={(e) => setOnlyNeedsReply(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--clay-600)]"
              />
              仅看待回复 ({liveCounts.needsReply})
            </label>
            <PillBadge tone={dataMode === "live" ? "sage" : "cobalt"} className="font-mono-code text-[10.5px]">
              IMAP 90s 熔断 · {dataMode === "live" ? "实盘" : "混合演示"}
            </PillBadge>
            <button
              type="button"
              onClick={() => void loadInbox(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
              同步
            </button>
          </div>
        </div>
      </EditorialCard>

      {/* Main 12-Col Master-Detail Unified Inbox */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left 4 Cols: Intent-Tagged Thread List */}
        <EditorialCard className="xl:col-span-4 p-3 bg-white space-y-2.5">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜公司、联系人、域名或意向摘要…"
              className="w-full rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] pl-8 pr-3 py-1.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-subtle)] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="space-y-1.5 max-h-[680px] overflow-y-auto pr-0.5">
            {filteredThreads.length === 0 ? (
              <div className="rounded-[8px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-stage)] p-6 text-center text-[12px] text-[var(--ink-muted)]">
                当前筛选条件下暂无回信线程
              </div>
            ) : (
              filteredThreads.map((thread) => {
                const meta = INTENT_META[thread.intent];
                const isSelected = activeThread?.id === thread.id;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => void handleSelectThread(thread)}
                    className={cn(
                      "w-full text-left rounded-[8px] border p-3 space-y-1.5 transition-all cursor-pointer",
                      isSelected
                        ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/32 shadow-2xs"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)]/65 hover:border-[var(--border-focus)] hover:bg-white"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {thread.unread && (
                          <span
                            className="h-2 w-2 rounded-full bg-[var(--clay-500)] shrink-0"
                            title="未读"
                          />
                        )}
                        <span className="truncate text-[13px] font-bold text-[var(--ink-primary)]">
                          {thread.companyName}
                        </span>
                        <PillBadge tone="neutral" className="px-1.5 py-0 text-[10px] font-mono-code">
                          {thread.grade}
                        </PillBadge>
                      </div>
                      <span className="font-mono-code text-[10px] text-[var(--ink-muted)] shrink-0">
                        {formatTs(thread.lastMessageAt)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <PillBadge tone={meta.tone} className="px-1.5 py-0 text-[10px]">
                        {meta.shortLabel} · {thread.intentConfidence}%
                      </PillBadge>
                      {thread.circuitBroken && (
                        <PillBadge tone="sage" className="px-1.5 py-0 text-[10px] font-mono-code">
                          {thread.imapLatencySec}s 熔断
                        </PillBadge>
                      )}
                      {thread.status === "replied" && (
                        <PillBadge tone="cobalt" className="px-1.5 py-0 text-[10px]">
                          ✓ 已回复
                        </PillBadge>
                      )}
                    </div>

                    <div className="text-[11.5px] text-[var(--ink-secondary)] line-clamp-2 leading-snug">
                      {thread.intentSummaryZh}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] text-[var(--ink-muted)]">
                      <span className="truncate">
                        {thread.contactName} ·{" "}
                        <MaskedText value={thread.contactEmail} kind="email" mono />
                      </span>
                      <span className="font-mono-code shrink-0">{thread.countryCode}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </EditorialCard>

        {/* Right 8 Cols: Thread Detail + IMAP Circuit-Breaker Proof + AI Draft Adoption */}
        <EditorialCard className="xl:col-span-8 bg-white overflow-hidden">
          {!activeThread ? (
            <div className="p-10 text-center text-[13px] text-[var(--ink-muted)]">
              请从左侧选择一条买家回信会话
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)]">
              {/* Thread Header */}
              <div className="p-4 bg-[var(--surface-stage)]/70 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15.5px] font-bold text-[var(--ink-primary)]">
                        {activeThread.companyName}
                      </h3>
                      <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                        {activeThread.grade} 级 · {activeThread.countryLabel}
                      </PillBadge>
                      <PillBadge tone={INTENT_META[activeThread.intent].tone}>
                        {INTENT_META[activeThread.intent].label} ({activeThread.intentConfidence}%)
                      </PillBadge>
                      {activeThread.status === "replied" && (
                        <PillBadge tone="sage">
                          <Check className="h-3 w-3" />
                          已采纳并回复
                        </PillBadge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {activeThread.contactName}
                      </span>
                      <span className="text-[var(--ink-muted)]">({activeThread.contactTitle})</span>
                      <span className="text-[var(--border-strong)]">|</span>
                      <MaskedText
                        value={activeThread.contactEmail}
                        kind="email"
                        mono
                        className="font-semibold text-[11.5px]"
                      />
                      <span className="text-[var(--border-strong)]">|</span>
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {activeThread.sourceLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Link
                      href="/customers"
                      className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 text-[11.5px] font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      <UserCheck className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                      客户 360°
                    </Link>
                    {waUrl && (
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--sage-border)] bg-[var(--sage-tint)] px-2.5 text-[11.5px] font-semibold text-[var(--sage-600)] hover:bg-[var(--sage-500)] hover:text-white transition-colors"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WA 同步聊
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleArchiveThread()}
                      className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-white px-2 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                      title="归档当前会话"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      归档
                    </button>
                  </div>
                </div>

                {/* IMAP 90s Circuit-Breaker & Compliance Proof Banner */}
                <div
                  className={cn(
                    "rounded-[8px] border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]",
                    activeThread.intent === "unsubscribe"
                      ? "border-[var(--crimson-border)] bg-[var(--crimson-tint)]/60 text-[var(--crimson-600)]"
                      : activeThread.intent === "bounce"
                      ? "border-[var(--fig-border)] bg-[var(--fig-tint)]/65 text-[var(--ink-primary)]"
                      : activeThread.circuitBroken
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/55 text-[var(--sage-600)]"
                      : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)]"
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {activeThread.intent === "unsubscribe" ? (
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                    ) : (
                      <MailCheck className="h-4 w-4 shrink-0" />
                    )}
                    <span className="font-semibold">
                      {activeThread.autoActionNote ||
                        `IMAP ${activeThread.imapLatencySec}s 实时捕获回信并完成意向分类`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono-code text-[10.5px]">
                    {activeThread.cancelledSteps.length > 0 && (
                      <span className="rounded bg-white/85 border border-current/20 px-1.5 py-0.5">
                        已熔断：{activeThread.cancelledSteps.join(" / ")}
                      </span>
                    )}
                    {activeThread.feishuPushed && (
                      <span className="inline-flex items-center gap-1 rounded bg-white/85 border border-current/20 px-1.5 py-0.5">
                        <BellRing className="h-3 w-3" />
                        飞书秒推已送达
                      </span>
                    )}
                    {activeThread.suppressionSynced && (
                      <span className="inline-flex items-center gap-1 rounded bg-white/85 border border-current/20 px-1.5 py-0.5">
                        <ShieldCheck className="h-3 w-3" />
                        已写入 suppression.jsonl
                      </span>
                    )}
                  </div>
                </div>

                {/* Bounce Auto-Handoff Backup DMU Card */}
                {activeThread.backupDmuSuggestion && (
                  <div className="rounded-[8px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <UserPlus className="h-3.5 w-3.5 text-[var(--cobalt-600)] shrink-0" />
                        <span className="font-bold text-[var(--cobalt-700)]">
                          同公司备选采购决策人接力：
                        </span>
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {activeThread.backupDmuSuggestion.fullName}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          ({activeThread.backupDmuSuggestion.title})
                        </span>
                        <ConfidenceGateBadge
                          score={activeThread.backupDmuSuggestion.confidenceScore}
                          compact
                        />
                      </div>
                      <div className="text-[11.5px] text-[var(--ink-secondary)] pl-5">
                        新目标邮箱：
                        <MaskedText
                          value={activeThread.backupDmuSuggestion.email}
                          kind="email"
                          mono
                          className="font-semibold"
                        />
                      </div>
                    </div>

                    <ActionButton
                      variant={activeThread.backupDmuSuggestion.switched ? "secondary" : "cobalt"}
                      size="sm"
                      disabled={sending || activeThread.backupDmuSuggestion.switched}
                      onClick={() => void handleSwitchBackupDmu()}
                    >
                      {activeThread.backupDmuSuggestion.switched ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--sage-600)]" />
                          已切换接力
                        </>
                      ) : (
                        <>
                          <UserPlus className="h-3.5 w-3.5" />
                          一键切换备选 DMU
                        </>
                      )}
                    </ActionButton>
                  </div>
                )}
              </div>

              {/* Conversation History Messages */}
              <div className="p-4 space-y-3 max-h-[300px] overflow-y-auto bg-[var(--canvas-bg)]/45">
                {activeThread.messages.map((msg) => {
                  const isInbound = msg.direction === "inbound";
                  return (
                    <div
                      key={msg.id}
                      className={cn(
                        "rounded-[9px] border p-3.5 space-y-2",
                        isInbound
                          ? "border-[var(--cobalt-500)] bg-white shadow-2xs"
                          : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <PillBadge
                            tone={isInbound ? "cobalt" : "neutral"}
                            className="px-1.5 py-0 text-[10px]"
                          >
                            {isInbound
                              ? "📥 买家回信"
                              : msg.stepTag === "MANUAL_REPLY"
                              ? "📤 人工采纳回复"
                              : `📤 我方 ${msg.stepTag ?? "D0"}`}
                          </PillBadge>
                          <MaskedText
                            value={msg.from}
                            kind="email"
                            mono
                            className="font-semibold text-[var(--ink-primary)]"
                          />
                          <span className="text-[var(--ink-subtle)]">→</span>
                          <MaskedText
                            value={msg.to}
                            kind="email"
                            mono
                            className="text-[var(--ink-muted)]"
                          />
                        </div>
                        <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                          {formatTs(msg.timestamp)}
                        </span>
                      </div>

                      <div className="text-[12px] font-bold text-[var(--ink-primary)]">
                        {msg.subject}
                      </div>

                      <p className="whitespace-pre-line text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                        {maskInlineSensitiveCopy(msg.bodyText, masked)}
                      </p>

                      {(msg.attachments && msg.attachments.length > 0) || msg.rfcMessageId ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-hairline)] text-[10.5px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {msg.attachments?.map((att) => (
                              <span
                                key={att}
                                className="inline-flex items-center gap-1 rounded bg-[var(--clay-tint)] border border-[var(--clay-border)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--clay-700)]"
                              >
                                <Paperclip className="h-2.5 w-2.5" />
                                {att}
                              </span>
                            ))}
                          </div>
                          {msg.rfcMessageId && (
                            <span className="font-mono-code text-[9.5px] text-[var(--ink-subtle)] truncate max-w-[260px]">
                              {maskInlineSensitiveCopy(msg.rfcMessageId, masked)}
                            </span>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* AI Reply Draft Recommendation + One-Click Adopt & Send Composer */}
              <div className="p-4 space-y-3.5 bg-white">
                {activeThread.aiDrafts.length > 0 ? (
                  <div className="rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/28 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-[var(--clay-600)]" />
                        <span className="text-[13px] font-bold text-[var(--clay-700)]">
                          A6 定制 AI 回复草稿（直连我方认证/PDF 书架）
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {activeThread.aiDrafts.map((variant) => (
                          <button
                            key={variant.id}
                            type="button"
                            onClick={() => setSelectedVariantId(variant.id)}
                            className={cn(
                              "rounded-[6px] border px-2 py-0.5 text-[11px] font-semibold transition-all cursor-pointer",
                              activeDraftVariant?.id === variant.id
                                ? "border-[var(--clay-500)] bg-white text-[var(--clay-700)]"
                                : "border-[var(--border-hairline)] bg-white/60 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                            )}
                          >
                            {variant.language} · {variant.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {activeDraftVariant && (
                      <>
                        <div className="text-[11.5px] text-[var(--ink-secondary)]">
                          <strong>策略锚点：</strong>
                          {activeDraftVariant.reasoningSummary}
                        </div>

                        <div className="rounded-[7px] border border-[var(--border-hairline)] bg-white p-3 space-y-1.5">
                          <div className="text-[12px] font-bold text-[var(--ink-primary)]">
                            主旨：{activeDraftVariant.subject}
                          </div>
                          <p className="whitespace-pre-line text-[12px] text-[var(--ink-secondary)] leading-relaxed max-h-36 overflow-y-auto">
                            {maskInlineSensitiveCopy(activeDraftVariant.bodyText, masked)}
                          </p>
                          {activeDraftVariant.recommendedAttachments.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              {activeDraftVariant.recommendedAttachments.map((att) => (
                                <PillBadge
                                  key={att}
                                  tone="clay"
                                  className="px-1.5 py-0 text-[10px] font-mono-code"
                                >
                                  <FileText className="h-2.5 w-2.5" />
                                  {att}
                                </PillBadge>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            采纳后可在下方微调价格/交期并直接发送，系统自动保留邮件线程关联
                          </span>
                          <div className="flex items-center gap-2">
                            <ActionButton
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                void navigator.clipboard?.writeText(activeDraftVariant.bodyText);
                                notify("已复制 AI 草稿至剪贴板");
                              }}
                            >
                              <Copy className="h-3 w-3" />
                              仅复制
                            </ActionButton>
                            <ActionButton
                              variant="primary"
                              size="sm"
                              onClick={() => handleAdoptDraft(activeDraftVariant)}
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              一键采纳 AI 回复草稿
                            </ActionButton>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="rounded-[8px] border border-[var(--crimson-border)] bg-[var(--crimson-tint)]/35 px-3.5 py-2.5 text-[12px] text-[var(--crimson-600)]">
                    该会话为退订合规指令，系统已自动熔断后续发信并拉黑，严禁再次回复推销。
                  </div>
                )}

                {/* Editable Reply Composer (Disabled for unsubscribe compliance) */}
                {activeThread.intent !== "unsubscribe" && (
                  <div
                    className={cn(
                      "rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-stage)] p-3.5 space-y-2.5 transition-colors",
                      composerFlash && "animate-clay-flash"
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                      <span className="font-bold text-[var(--ink-primary)]">
                        直接回复编辑器 →{" "}
                        <MaskedText
                          value={
                            activeThread.backupDmuSuggestion?.switched
                              ? activeThread.backupDmuSuggestion.email
                              : activeThread.contactEmail
                          }
                          kind="email"
                          mono
                          className="text-[var(--cobalt-600)]"
                        />
                      </span>
                      {replyAttachments.length > 0 && (
                        <span className="font-mono-code text-[10.5px] text-[var(--clay-700)]">
                          已挂 {replyAttachments.length} 份 PDF 附件
                        </span>
                      )}
                    </div>

                    <input
                      type="text"
                      value={replySubject}
                      onChange={(e) => setReplySubject(e.target.value)}
                      placeholder="回复邮件主旨…"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-white px-3 py-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:outline-none"
                    />

                    <textarea
                      rows={4}
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      placeholder="点击上方「一键采纳 AI 回复草稿」自动填充专业回复，或直接在此编辑…"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-white px-3 py-2 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-subtle)] leading-relaxed focus:border-[var(--clay-500)] focus:outline-none"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {replyAttachments.map((att) => (
                          <PillBadge key={att} tone="neutral" className="text-[10px] font-mono-code">
                            <Paperclip className="h-2.5 w-2.5" />
                            {att}
                          </PillBadge>
                        ))}
                      </div>
                      <ActionButton
                        variant="primary"
                        size="md"
                        disabled={sending || !replyBody.trim()}
                        onClick={() => void handleSendReply()}
                      >
                        <Send className="h-3.5 w-3.5" />
                        {sending ? "发送落盘中…" : "发送回复并记录"}
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </EditorialCard>
      </div>
    </div>
  );
}
