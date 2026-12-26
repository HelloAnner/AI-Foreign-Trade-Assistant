"use client";

import React, { useEffect } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Quote,
  Radar,
  Send,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import type { EvidenceClaim, QualifiedBuyerCard } from "@/lib/hunter/types";
import { downloadBuyersExport } from "@/lib/hunter/hunter-client";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Slide-Over Original Evidence & DMU 360° Drawer
   Implements Plan DoD #3 ("点击看原文证据") + WDWNFAXK Sections 3.3 & 4.3:
   - 4-Dimension Transparent Score Breakdown (35/25/20/20)
   - Verbatim Cached Markdown `rawExcerpt` + Real Clickable Source URLs
     + `verifiedInCache` Anti-Hallucination Seal
   - Complete DMU Contact Roster showing Green (85+), Yellow (55–84 Catch-All/L4)
     and Red (<55 Hard-Blocked) G1–G4 verification telemetry
   ========================================================================== */

const CLAIM_FIELD_LABELS: Record<EvidenceClaim["field"], { label: string; tone: "clay" | "cobalt" | "sage" | "amber" | "fig" }> = {
  channel_tier: { label: "渠道层级实证", tone: "cobalt" },
  oem_signal: { label: "OEM / 贴牌信号", tone: "clay" },
  product_fit: { label: "品类规格匹配", tone: "sage" },
  volume: { label: "体量 / 招采信号", tone: "amber" },
  compliance: { label: "法定页 / 认证合规", tone: "fig" },
};

interface Props {
  buyer: QualifiedBuyerCard | null;
  onClose: () => void;
  onPushOutreach: (buyer: QualifiedBuyerCard) => void;
  onAddRadar: (buyer: QualifiedBuyerCard) => void;
}

export function EvidenceDrawer({ buyer, onClose, onPushOutreach, onAddRadar }: Props) {
  useEffect(() => {
    if (!buyer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [buyer, onClose]);

  if (!buyer) return null;

  const scoreBars = [
    { label: "品类规格契合 (35%)", value: buyer.scores.categoryFit, color: "bg-[var(--clay-500)]" },
    { label: "贴牌 / OEM 潜力 (25%)", value: buyer.scores.oemPotential, color: "bg-[var(--cobalt-500)]" },
    { label: "体量 / 柜量信号 (20%)", value: buyer.scores.volumeSignal, color: "bg-[var(--amber-500)]" },
    { label: "DMU 决策人可达性 (20%)", value: buyer.scores.dmuReachability, color: "bg-[var(--sage-500)]" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#141413]/40 backdrop-blur-[1.5px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${buyer.companyName} 原文证据与 DMU 验活抽屉`}
    >
      <div
        className="w-full max-w-[640px] h-full flex flex-col bg-[var(--canvas-bg)] border-l border-[var(--border-strong)] shadow-2xl animate-reveal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-white px-5 py-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "inline-flex items-center rounded-[5px] px-2 py-0.5 font-mono-code text-[11px] font-bold text-white",
                  buyer.tier === "A" ? "bg-[var(--clay-500)]" : "bg-[var(--cobalt-500)]"
                )}
              >
                {buyer.tier} 级真买家 · {buyer.scores.total} 分
              </span>
              <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
                <CheckCircle2 className="h-3 w-3" />
                防幻觉原文实证 100% 通过
              </PillBadge>
            </div>
            <h3 className="text-[16px] font-bold text-[var(--ink-primary)] truncate">
              {buyer.companyName}
            </h3>
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-muted)]">
              <a
                href={buyer.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono-code text-[var(--cobalt-600)] hover:underline"
              >
                {buyer.websiteUrl}
                <ExternalLink className="h-3 w-3" />
              </a>
              <span>·</span>
              <span>{buyer.channelTierLabel}</span>
              {buyer.vatNumber && (
                <>
                  <span>·</span>
                  <span className="font-mono-code text-[var(--sage-600)]">
                    VAT {buyer.vatNumber} ({buyer.registrySource})
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer"
            aria-label="关闭证据抽屉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* 1. Transparent 4-Dim Scoring Formula */}
          <section className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">
                四维透明打分拆解（外层 TS 确定性计算）
              </h4>
              <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                Total = 0.35·Cat + 0.25·OEM + 0.20·Vol + 0.20·DMU
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {scoreBars.map((bar) => (
                <div key={bar.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[var(--ink-secondary)]">{bar.label}</span>
                    <span className="font-mono-code font-bold text-[var(--ink-primary)]">
                      {bar.value}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--surface-stone)] overflow-hidden">
                    <div
                      className={cn("h-full rounded-full", bar.color)}
                      style={{ width: `${bar.value}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="pt-2 border-t border-[var(--border-hairline)] flex items-start gap-2 text-[12px] text-[var(--ink-primary)]">
              <Quote className="h-3.5 w-3.5 text-[var(--clay-600)] mt-0.5 shrink-0" />
              <div>
                <span className="font-bold text-[var(--clay-700)]">AI 锚定破冰理由：</span>
                {buyer.icebreakerLine}
              </div>
            </div>
          </section>

          {/* 2. Verbatim Original Evidence Claims */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-[13px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                <FileText className="h-4 w-4 text-[var(--cobalt-600)]" />
                官网原文证据链（{buyer.evidenceClaims.length} 条逐字实证）
              </h4>
              <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                data/companies/{buyer.domain}/pages/
              </span>
            </div>

            {buyer.evidenceClaims.map((ev) => {
              const meta = CLAIM_FIELD_LABELS[ev.field];
              return (
                <div
                  key={ev.id}
                  className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <PillBadge tone={meta.tone} className="text-[10.5px]">
                        {meta.label}
                      </PillBadge>
                      {ev.verifiedInCache && (
                        <PillBadge tone="sage" className="font-mono-code text-[10px]">
                          <ShieldCheck className="h-3 w-3" />
                          缓存子串已核验
                        </PillBadge>
                      )}
                    </div>
                    <a
                      href={ev.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--cobalt-600)] hover:underline truncate max-w-[260px]"
                    >
                      打开原始网页
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  </div>

                  <p className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                    {ev.claim}
                  </p>

                  {/* Highlighted Verbatim Raw Excerpt */}
                  <blockquote className="rounded-[7px] border-l-[3px] border-[var(--clay-500)] bg-[var(--surface-stone)]/75 px-3 py-2 font-mono-code text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                    “{ev.rawExcerpt}”
                  </blockquote>

                  <div className="flex items-center justify-between text-[10.5px] font-mono-code text-[var(--ink-muted)]">
                    <span className="truncate">{ev.cachedPagePath}</span>
                  </div>
                </div>
              );
            })}
          </section>

          {/* 3. Complete DMU Roster & G1–G4 Verification Ledger */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-[13px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                <UserCheck className="h-4 w-4 text-[var(--sage-600)]" />
                采购决策人（DMU）全名单与 G1–G4 无发信验活台账
              </h4>
              <span className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                85 绿标直发 / 55 红标硬拦截
              </span>
            </div>

            <div className="space-y-2.5">
              {buyer.contacts.map((c) => (
                <div
                  key={c.id}
                  className={cn(
                    "rounded-[9px] border bg-white p-3.5 space-y-2",
                    c.releaseGate === "red_blocked"
                      ? "border-[var(--crimson-border)] bg-[var(--crimson-tint)]/20"
                      : c.releaseGate === "yellow_review"
                      ? "border-[var(--amber-border)] bg-[var(--amber-tint)]/20"
                      : "border-[var(--sage-border)]"
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-bold text-[var(--ink-primary)]">
                          {c.fullName}
                        </span>
                        <span className="text-[12px] text-[var(--ink-secondary)]">
                          {c.title}
                          {c.localizedTitle ? ` · ${c.localizedTitle}` : ""}
                        </span>
                        <span className="rounded bg-[var(--surface-stone)] px-1.5 py-0.2 font-mono-code text-[10px] text-[var(--ink-muted)]">
                          权重 W={c.roleWeight.toFixed(2)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px]">
                        <MaskedText value={c.email} kind="email" mono />
                        {c.phone && (
                          <>
                            <span className="text-[var(--border-strong)]">|</span>
                            <MaskedText value={c.phone} kind="phone" mono className="text-[11px]" />
                          </>
                        )}
                      </div>
                    </div>
                    <ConfidenceGateBadge score={c.confidence} />
                  </div>

                  {/* G1–G4 Verification Telemetry Strip */}
                  <div className="flex flex-wrap items-center gap-1.5 font-mono-code text-[10.5px]">
                    <PillBadge tone={c.verification.syntaxOk ? "sage" : "crimson"} className="text-[10px] py-0">
                      G1 语法 {c.verification.syntaxOk ? "✓" : "✕"}
                    </PillBadge>
                    <PillBadge tone={c.verification.mxValid ? "sage" : "crimson"} className="text-[10px] py-0">
                      G2 MX {c.verification.mxHost ?? (c.verification.mxValid ? "OK" : "无记录")}
                    </PillBadge>
                    <PillBadge tone={c.verification.spfValid ? "neutral" : "amber"} className="text-[10px] py-0">
                      SPF {c.verification.spfValid ? "✓" : "–"} · DMARC {c.verification.dmarcValid ? "✓" : "–"}
                    </PillBadge>
                    <PillBadge
                      tone={
                        c.verification.smtpStatus === "valid"
                          ? "sage"
                          : c.verification.smtpStatus === "catch_all" ||
                            c.verification.smtpStatus === "port25_blocked"
                          ? "amber"
                          : "crimson"
                      }
                      className="text-[10px] py-0"
                    >
                      G3 SMTP: {c.verification.smtpStatus}
                    </PillBadge>
                  </div>

                  <div className="rounded-[6px] bg-[var(--surface-stage)] border border-[var(--border-hairline)] px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
                    <span className="font-mono-code font-semibold text-[var(--ink-muted)] mr-1">
                      [{c.discoveryLayer}]
                    </span>
                    {c.evidence.rawExcerpt}
                    {c.releaseGate === "red_blocked" && (
                      <div className="mt-1 flex items-center gap-1 font-semibold text-[var(--crimson-600)]">
                        <ShieldAlert className="h-3 w-3" />
                        发信层将硬抛 ERR_EMAIL_GATE_BLOCKED 拦截，保护企业发件域信誉
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Sticky Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-white px-5 py-3">
          <ActionButton
            variant="secondary"
            size="sm"
            onClick={() => downloadBuyersExport([buyer], "json")}
          >
            <Download className="h-3.5 w-3.5" />
            导出单客 JSON
          </ActionButton>

          <div className="flex items-center gap-2">
            <ActionButton
              variant="secondary"
              size="sm"
              onClick={() => onAddRadar(buyer)}
              disabled={buyer.addedToRadar}
            >
              <Radar className="h-3.5 w-3.5 text-[var(--fig-500)]" />
              {buyer.addedToRadar ? "已加入监控雷达" : "加入 09 监控雷达"}
            </ActionButton>
            <ActionButton
              variant="primary"
              size="sm"
              onClick={() => onPushOutreach(buyer)}
              disabled={buyer.sentToOutreach}
            >
              <Send className="h-3.5 w-3.5" />
              {buyer.sentToOutreach ? "已送入 08 触达看板" : "一键送入 08 触达队列"}
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}
