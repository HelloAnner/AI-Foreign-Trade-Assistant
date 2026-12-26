"use client";

import React, { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Inbox, Send } from "lucide-react";
import { UnifiedReplyInboxPane } from "@/components/outreach/UnifiedReplyInboxPane";
import { EditorialCard, PillBadge } from "@/components/ui/primitives";
import { InboxSkeleton } from "@/components/ui/skeletons";

function InboxPageInner() {
  const searchParams = useSearchParams();
  const intent = searchParams.get("intent");
  const threadId = searchParams.get("threadId");

  return (
    <div className="space-y-4 animate-reveal">
      <EditorialCard className="p-4 bg-white flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Inbox className="h-4 w-4 text-[var(--clay-600)]" />
            <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
              统一回复收件箱（AI 意向分类 + IMAP 90s 熔断 + 一键采纳草稿）
            </h2>
            <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
              零漏跟 · 零骚扰
            </PillBadge>
          </div>
          <p className="text-[12px] text-[var(--ink-muted)]">
            自动汇总全部发件箱入站回复，按 6 大外贸意向分类，捕获高意向即刻熔断 D3/D7/D14 并生成可采纳回复稿。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 text-[12px] font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回作战总控台
          </Link>
          <Link
            href="/outreach"
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/55 px-3 text-[12px] font-semibold text-[var(--clay-700)] hover:border-[var(--clay-500)]"
          >
            <Send className="h-3.5 w-3.5" />
            切换批量审核台
          </Link>
        </div>
      </EditorialCard>

      <UnifiedReplyInboxPane initialIntent={intent} initialThreadId={threadId} />
    </div>
  );
}

export default function UnifiedInboxPage() {
  return (
    <Suspense fallback={<InboxSkeleton />}>
      <InboxPageInner />
    </Suspense>
  );
}
