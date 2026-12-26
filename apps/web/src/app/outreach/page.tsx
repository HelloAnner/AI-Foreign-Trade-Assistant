"use client";

import React from "react";
import { Clock, MailCheck, PauseCircle, Send, ShieldCheck } from "lucide-react";
import { EditorialCard, MaskedText, PillBadge } from "@/components/ui/primitives";

const COLUMNS = [
  {
    id: "draft",
    title: "待审草稿",
    count: 6,
    tone: "neutral" as const,
    cards: [
      {
        company: "NordicPump SE",
        email: "m.holm@nordicpump.se",
        meta: "英文信 + CE 目录 PDF",
        badge: "92 分验活 · 待批准",
        badgeTone: "clay" as const,
      },
      {
        company: "AlpenFlow AT",
        email: "m.gruber@alpenflow.at",
        meta: "德语破冰 + WhatsApp",
        badge: "Catch-All 标黄待核",
        badgeTone: "amber" as const,
      },
    ],
  },
  {
    id: "queued",
    title: "节流排队 / D0 已发",
    count: 8,
    tone: "cobalt" as const,
    cards: [
      {
        company: "RheinValve DE",
        email: "h.krause@rheinvalve.de",
        meta: "D0 已发 · 当地 10:15",
        badge: "D3 倒计时 42h",
        badgeTone: "cobalt" as const,
      },
      {
        company: "Kestrel UK",
        email: "j.thornton@kestrel-fluid.co.uk",
        meta: "排队抖动 +240s 发送",
        badge: "窗内排队",
        badgeTone: "neutral" as const,
      },
    ],
  },
  {
    id: "followup",
    title: "D3/D7 多轮跟进中",
    count: 9,
    tone: "clay" as const,
    cards: [
      {
        company: "BavariaHyd DE",
        email: "s.meier@bavariahyd.de",
        meta: "D0/D3✓ → D7 待发",
        badge: "换角度附欧盟案例书",
        badgeTone: "clay" as const,
      },
      {
        company: "EuroFluid NL",
        email: "p.devries@eurofluid.nl",
        meta: "D3 已发 · WA 已触达",
        badge: "多渠道协同",
        badgeTone: "neutral" as const,
      },
    ],
  },
  {
    id: "replied",
    title: "已回信硬熔断",
    count: 3,
    tone: "sage" as const,
    cards: [
      {
        company: "VortexValves DE",
        email: "k.weber@vortex-valves.de",
        meta: "高意向询价 · 要 316L 样品",
        badge: "✓ D3/D7 已硬熔断",
        badgeTone: "sage" as const,
      },
    ],
  },
];

export default function OutreachBoardPage() {
  return (
    <div className="space-y-4 animate-reveal">
      {/* Quota & Bounce Health Strip */}
      <EditorialCard className="p-4 flex flex-wrap items-center justify-between gap-4 border-[var(--clay-border)] bg-[var(--clay-tint)]/30">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Send className="h-4 w-4 text-[var(--clay-600)]" />
            <span className="text-[14px] font-bold text-[var(--ink-primary)]">
              今日发信配额：24 / 40 封
            </span>
          </div>
          <div className="h-2 w-40 rounded-full bg-white border border-[var(--clay-border)] overflow-hidden">
            <div className="h-full w-[60%] bg-[var(--clay-500)] rounded-full" />
          </div>
          <PillBadge tone="sage">
            <ShieldCheck className="h-3 w-3" />
            硬退信 1.4%（红线 &lt;2.5%）
          </PillBadge>
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
          <Clock className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
          <span>IMAP 90s 回信熔断监听在线 · D4/D5 联调实发引擎</span>
        </div>
      </EditorialCard>

      {/* 4-Column Swimlane Board */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {COLUMNS.map((col) => (
          <EditorialCard key={col.id} className="p-3 bg-[var(--surface-stone)]/55 space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">{col.title}</span>
              <PillBadge tone={col.tone} className="font-mono-code">
                {col.count}
              </PillBadge>
            </div>
            <div className="space-y-2.5">
              {col.cards.map((card) => (
                <div
                  key={card.company}
                  className={
                    col.id === "replied"
                      ? "rounded-[8px] border border-[var(--cobalt-500)] bg-[var(--cobalt-500)] p-3 text-white space-y-1.5"
                      : "rounded-[8px] border border-[var(--border-hairline)] bg-white p-3 space-y-1.5"
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-bold">{card.company}</span>
                    {col.id === "replied" ? (
                      <MailCheck className="h-4 w-4 text-white" />
                    ) : (
                      <PauseCircle className="h-3.5 w-3.5 text-[var(--ink-subtle)]" />
                    )}
                  </div>
                  <div className={col.id === "replied" ? "text-[11px] text-white/85" : "text-[11px] text-[var(--ink-muted)]"}>
                    <MaskedText value={card.email} kind="email" mono />
                  </div>
                  <div className={col.id === "replied" ? "text-[11.5px] text-white/95" : "text-[11.5px] text-[var(--ink-secondary)]"}>
                    {card.meta}
                  </div>
                  <div className="pt-1">
                    {col.id === "replied" ? (
                      <span className="inline-flex items-center rounded bg-white/20 px-2 py-0.5 text-[11px] font-semibold">
                        {card.badge}
                      </span>
                    ) : (
                      <PillBadge tone={card.badgeTone}>{card.badge}</PillBadge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </EditorialCard>
        ))}
      </div>
    </div>
  );
}
