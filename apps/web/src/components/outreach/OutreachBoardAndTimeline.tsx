"use client";

import React from "react";
import {
  CheckCircle2,
  Clock,
  FileText,
  MailCheck,
  MessageCircle,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { OutreachBoardColumn, OutreachReviewItem } from "@/lib/radar-outreach/types";
import {
  buildWhatsAppLaunchUrl,
  computeTimezoneWindow,
  SCENARIO_META,
} from "@/lib/radar-outreach/engine";
import {
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
  type BadgeTone,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 08 · View B (Four-Column Swimlane Board) & View C (Horizontal Pulse Timeline)
   ========================================================================== */

interface BoardProps {
  items: OutreachReviewItem[];
  onOpenInWorkbench: (id: string) => void;
  onTogglePause: (id: string) => void;
}

const COLUMNS: Array<{ id: OutreachBoardColumn; title: string; tone: BadgeTone; desc: string }> = [
  { id: "draft_review", title: "待审草稿", tone: "neutral", desc: "三场景汇聚 · 待人工快审" },
  { id: "queued_d0", title: "节流排队 / D0 已发", tone: "cobalt", desc: "时区窗内 + 180–480s 抖动" },
  { id: "followup_active", title: "D3/D7 多轮跟进中", tone: "clay", desc: "换角度递进 · 同线程折叠" },
  { id: "replied_broken", title: "已回信硬熔断", tone: "sage", desc: "IMAP 90s 捕获 · 零骚扰追发" },
];

export function OutreachSwimlaneBoard({ items, onOpenInWorkbench, onTogglePause }: BoardProps) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
      {COLUMNS.map((col) => {
        const cards = items.filter((i) => i.boardColumn === col.id);
        return (
          <EditorialCard key={col.id} className="p-3 bg-[var(--surface-stone)]/55 space-y-2.5">
            <div className="px-1 space-y-0.5">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                  {col.title}
                </span>
                <PillBadge tone={col.tone} className="font-mono-code">
                  {cards.length}
                </PillBadge>
              </div>
              <div className="text-[10.5px] text-[var(--ink-muted)]">{col.desc}</div>
            </div>

            <div className="space-y-2.5">
              {cards.map((card) => {
                const isReplied = col.id === "replied_broken";
                const isPaused = card.sequenceStatus === "paused";
                const tz = computeTimezoneWindow(card.timezone, card.countryCode);
                const waUrl = buildWhatsAppLaunchUrl(card.contactWhatsapp, card.whatsappScript);

                return (
                  <div
                    key={card.id}
                    onClick={() => onOpenInWorkbench(card.id)}
                    className={cn(
                      "rounded-[8px] border p-3 space-y-2 cursor-pointer transition-all",
                      isReplied
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-500)] text-white shadow-xs"
                        : "border-[var(--border-hairline)] bg-white hover:border-[var(--clay-500)]",
                      isPaused && !isReplied && "opacity-60"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "h-2 w-2 rounded-full shrink-0",
                              isReplied
                                ? "bg-white"
                                : col.id === "queued_d0" || col.id === "followup_active"
                                ? "bg-[var(--clay-500)] animate-live-dot"
                                : "bg-[var(--ink-subtle)]"
                            )}
                          />
                          <span className="truncate text-[13px] font-bold">{card.companyName}</span>
                        </div>
                        <div
                          className={cn(
                            "text-[11px] mt-0.5 truncate",
                            isReplied ? "text-white/85" : "text-[var(--ink-muted)]"
                          )}
                        >
                          <MaskedText value={card.contactEmail} kind="email" mono className="truncate block" />
                        </div>
                      </div>

                      {isReplied ? (
                        <MailCheck className="h-4 w-4 text-white shrink-0" />
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTogglePause(card.id);
                          }}
                          title={isPaused ? "恢复序列" : "暂停序列"}
                          className="text-[var(--ink-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {isPaused ? (
                            <PlayCircle className="h-4 w-4 text-[var(--sage-600)]" />
                          ) : (
                            <PauseCircle className="h-4 w-4" />
                          )}
                        </button>
                      )}
                    </div>

                    <div
                      className={cn(
                        "text-[11.5px] line-clamp-2",
                        isReplied ? "text-white/95" : "text-[var(--ink-secondary)]"
                      )}
                    >
                      {card.subject}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {isReplied ? (
                        <span className="inline-flex items-center gap-1 rounded bg-white/20 px-2 py-0.5 text-[10.5px] font-semibold">
                          ✓ D3/D7/D14 已硬熔断 · 点击查看回复建议
                        </span>
                      ) : (
                        <>
                          <PillBadge tone="neutral" className="px-1.5 py-0 text-[10px]">
                            {SCENARIO_META[card.scenario].shortLabel}
                          </PillBadge>
                          <ConfidenceGateBadge score={card.emailConfidence} compact />
                          {card.attachmentIds.length > 0 && (
                            <PillBadge tone="clay" className="px-1.5 py-0 text-[10px] font-mono-code">
                              <FileText className="h-2.5 w-2.5" />
                              {card.attachmentIds.length} PDF
                            </PillBadge>
                          )}
                        </>
                      )}
                    </div>

                    {!isReplied && (
                      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2 text-[10.5px] text-[var(--ink-muted)]">
                        <span className="inline-flex items-center gap-1 font-mono-code">
                          <Clock className="h-3 w-3 text-[var(--cobalt-600)]" />
                          {tz.localTimeLabel} · {tz.inWorkingWindow ? "窗内" : "顺延"}
                        </span>
                        {waUrl && (
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 font-semibold text-[var(--sage-600)] hover:underline"
                          >
                            <MessageCircle className="h-3 w-3" />
                            WA 聊
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </EditorialCard>
        );
      })}
    </div>
  );
}

export function OutreachPulseTimeline({
  items,
  onOpenInWorkbench,
}: {
  items: OutreachReviewItem[];
  onOpenInWorkbench: (id: string) => void;
}) {
  return (
    <div className="space-y-3">
      {items.map((item) => {
        const tz = computeTimezoneWindow(item.timezone, item.countryCode);
        const isBroken = item.boardColumn === "replied_broken";

        return (
          <EditorialCard
            key={item.id}
            className={cn(
              "p-4 bg-white space-y-3 transition-colors hover:border-[var(--border-strong)]",
              isBroken && "border-[var(--sage-500)] bg-[var(--sage-tint)]/20"
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenInWorkbench(item.id)}
                  className="text-[14px] font-bold text-[var(--ink-primary)] hover:text-[var(--clay-600)] cursor-pointer"
                >
                  {item.companyName}
                </button>
                <span className="text-[12px] text-[var(--ink-muted)]">
                  {item.contactName} · <MaskedText value={item.contactEmail} kind="email" mono />
                </span>
                <PillBadge tone={item.scenario === "radar_pursuit" ? "fig" : "cobalt"}>
                  {SCENARIO_META[item.scenario].shortLabel}
                </PillBadge>
                <ConfidenceGateBadge score={item.emailConfidence} compact />
              </div>

              <div className="flex items-center gap-2 text-[11.5px] font-mono-code text-[var(--ink-muted)]">
                <span>
                  {tz.timezone} {tz.localTimeLabel}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenInWorkbench(item.id)}
                  className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-0.5 font-sans text-[11.5px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-stone)] cursor-pointer"
                >
                  <Sparkles className="h-3 w-3 text-[var(--clay-500)]" />
                  进入审核台
                </button>
              </div>
            </div>

            {/* Horizontal D0 -> D3 -> D7 -> D14 Pulse Track */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {item.steps.map((step) => {
                const isSent = step.status === "sent";
                const isScheduled = step.status === "scheduled";
                const isCancelled = step.status === "cancelled_by_reply";

                return (
                  <div
                    key={step.stepKey}
                    className={cn(
                      "rounded-[8px] border p-3 space-y-1.5 relative",
                      isSent
                        ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/55"
                        : isScheduled
                        ? "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45"
                        : isCancelled
                        ? "border-[var(--border-hairline)] bg-[var(--surface-stone)]/70 opacity-75"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1.5 font-mono-code text-[11.5px] font-bold text-[var(--ink-primary)]">
                        {isSent ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--sage-600)]" />
                        ) : isScheduled ? (
                          <span className="h-2.5 w-2.5 rounded-full bg-[var(--cobalt-500)] animate-live-dot" />
                        ) : isCancelled ? (
                          <ShieldAlert className="h-3.5 w-3.5 text-[var(--sage-600)]" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-[var(--border-focus)]" />
                        )}
                        {step.stepKey}
                      </span>
                      <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                        {isSent
                          ? "已发"
                          : isScheduled
                          ? `排队 +${step.jitterSec ?? 240}s`
                          : isCancelled
                          ? "已熔断"
                          : step.status === "draft"
                          ? "待审"
                          : `+${step.dayOffset}d`}
                      </span>
                    </div>

                    <div
                      className={cn(
                        "text-[11.5px] leading-snug",
                        isCancelled
                          ? "line-through text-[var(--ink-muted)]"
                          : "text-[var(--ink-secondary)]"
                      )}
                    >
                      {step.angleLabel}
                    </div>

                    {step.rfcMessageId && (
                      <div className="truncate font-mono-code text-[9.5px] text-[var(--ink-subtle)]">
                        {step.rfcMessageId}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </EditorialCard>
        );
      })}
    </div>
  );
}
