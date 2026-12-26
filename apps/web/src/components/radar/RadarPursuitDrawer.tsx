"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  MessageCircle,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import type {
  OutreachDraftAttachment,
  OutreachLanguage,
  OutreachPersona,
  RadarAlertRecord,
} from "@/lib/radar-outreach/types";
import {
  autoPolishAntiAiCopy,
  buildFeishuInteractiveCard,
  buildWecomMarkdownCard,
  buildWhatsAppLaunchUrl,
  classifyEmailGateTier,
  computeTimezoneWindow,
  getSignalMeta,
  LANGUAGE_META,
  lintOutreachCopy,
  localizeOutreachDraft,
  MAX_PDF_ATTACHMENT_BYTES,
  PERSONA_META,
  validateWhatsAppScript,
} from "@/lib/radar-outreach/engine";
import {
  mergeSupplierPdfAssets,
  queueRadarAlertToOutreach,
  testPushFeishuCard,
} from "@/lib/radar-outreach/client";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 09 · 2-Step Rapid Pursuit Slide-Over Drawer
   DoD #1: 点击告警 2 步完成“今日切入信”审核入队
   - Step 1: 核验前后 Diff 证据 + 在线编辑/换语种/去 AI 腔精修 + 勾选 PDF 附件
   - Step 2: 核验 DMU 85/55 闸门 + 时区发信窗口 → 一键入队触达台
   - Includes live Feishu Interactive Card 2.0 & WeCom Markdown preview + test push
   ========================================================================== */

interface Props {
  alert: RadarAlertRecord | null;
  initialMode?: "pursuit" | "feishu_preview";
  onClose: () => void;
  onQueued: (alertId: string, draftId: string) => void;
  onToast: (msg: string) => void;
}

const LANGUAGES: OutreachLanguage[] = ["EN", "DE", "FR", "ES", "AR", "JA"];
const PERSONAS: OutreachPersona[] = [
  "engineering_consultant",
  "founder_direct",
  "supply_chain_partner",
];

export function RadarPursuitDrawer({
  alert,
  initialMode = "pursuit",
  onClose,
  onQueued,
  onToast,
}: Props) {
  const { supplier } = useWorkspace();
  const [step, setStep] = useState<1 | 2>(1);
  const [drawerMode, setDrawerMode] = useState<"pursuit" | "feishu_preview">(initialMode);
  const [cardChannel, setCardChannel] = useState<"feishu" | "wecom">("feishu");
  const [language, setLanguage] = useState<OutreachLanguage>("EN");
  const [persona, setPersona] = useState<OutreachPersona>("engineering_consultant");
  const [subject, setSubject] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [whatsappScript, setWhatsappScript] = useState("");
  const [selectedAttachmentIds, setSelectedAttachmentIds] = useState<string[]>([]);
  const [manualCatchAllChecked, setManualCatchAllChecked] = useState(false);
  const [approveImmediately, setApproveImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pushingCard, setPushingCard] = useState(false);

  const allAttachments: OutreachDraftAttachment[] = useMemo(
    () => mergeSupplierPdfAssets(supplier.assets),
    [supplier.assets]
  );

  useEffect(() => {
    if (!alert) return;
    setStep(1);
    setDrawerMode(initialMode);
    setLanguage(alert.preferredLanguage);
    setPersona("engineering_consultant");
    setSubject(alert.suggestedSubject);
    setBodyText(alert.suggestedBody);
    setWhatsappScript(alert.suggestedWhatsapp);
    setSelectedAttachmentIds(alert.suggestedAttachmentIds);
    setManualCatchAllChecked(false);
    setApproveImmediately(alert.targetDmu.confidenceScore >= 85);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [alert, initialMode, onClose]);

  if (!alert) return null;

  const signalMeta = getSignalMeta(alert.signalType);
  const gateTier = classifyEmailGateTier(alert.targetDmu.confidenceScore);
  const tzInfo = computeTimezoneWindow(alert.timezone, alert.countryCode);
  const lint = lintOutreachCopy(bodyText, [
    alert.afterSnippet,
    ...(alert.historicalNote ? [alert.historicalNote] : []),
  ]);
  const waValidation = validateWhatsAppScript(whatsappScript);
  const waUrl = buildWhatsAppLaunchUrl(alert.targetDmu.whatsapp || "", whatsappScript);

  const selectedBytes = selectedAttachmentIds.reduce((sum, id) => {
    const found = allAttachments.find((a) => a.id === id);
    return sum + (found?.sizeBytes ?? 0);
  }, 0);
  const overSizeLimit = selectedBytes > MAX_PDF_ATTACHMENT_BYTES;

  const canConfirmQueue =
    !overSizeLimit &&
    subject.trim().length > 0 &&
    bodyText.trim().length > 0 &&
    (gateTier === "green_auto" || (gateTier === "yellow_catchall" && manualCatchAllChecked));

  const handleSwitchLanguage = (nextLang: OutreachLanguage) => {
    setLanguage(nextLang);
    const localized = localizeOutreachDraft(
      {
        companyName: alert.companyName,
        contactName: alert.targetDmu.fullName,
        scenario: "radar_pursuit",
        anchoredFacts: [
          alert.afterSnippet,
          ...(alert.historicalNote ? [alert.historicalNote] : []),
        ],
        grade: alert.grade,
      },
      nextLang,
      persona
    );
    setSubject(localized.subject);
    setBodyText(localized.bodyText);
    setWhatsappScript(localized.whatsappScript);
    onToast(`已切换为 ${LANGUAGE_META[nextLang].label}（保留全部异动事实锚点）`);
  };

  const handleSwitchPersona = (nextPersona: OutreachPersona) => {
    setPersona(nextPersona);
    const localized = localizeOutreachDraft(
      {
        companyName: alert.companyName,
        contactName: alert.targetDmu.fullName,
        scenario: "radar_pursuit",
        anchoredFacts: [
          alert.afterSnippet,
          ...(alert.historicalNote ? [alert.historicalNote] : []),
        ],
        grade: alert.grade,
      },
      language,
      nextPersona
    );
    setSubject(localized.subject);
    setBodyText(localized.bodyText);
    setWhatsappScript(localized.whatsappScript);
  };

  const toggleAttachment = (id: string) => {
    setSelectedAttachmentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handlePolishAntiAi = () => {
    const polished = autoPolishAntiAiCopy(bodyText);
    setBodyText(polished);
    onToast("已完成去 AI 腔精修");
  };

  const handleConfirmStep2 = async () => {
    setSubmitting(true);
    try {
      const res = await queueRadarAlertToOutreach(alert, {
        subject: subject.trim(),
        bodyText: bodyText.trim(),
        whatsappScript: whatsappScript.trim(),
        language,
        persona,
        attachmentIds: selectedAttachmentIds,
        manualApprovedBy:
          gateTier === "yellow_catchall" && manualCatchAllChecked ? "Anner (人工复核)" : undefined,
        approveImmediately,
      });
      onQueued(alert.id, res.item.id);
      onToast(
        approveImmediately
          ? `2 步审核完成！${alert.companyName} 切入信已批准入节流发信队`
          : `已送入页面 08 触达审核台（草稿 ${res.item.id}）`
      );
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePushCard = async (channel: "feishu" | "wecom") => {
    setPushingCard(true);
    try {
      const res = await testPushFeishuCard(alert, channel);
      onToast(res.message);
    } finally {
      setPushingCard(false);
    }
  };

  const feishuPayload = buildFeishuInteractiveCard(
    alert,
    typeof window !== "undefined" ? window.location.origin : "https://tradepilot.app"
  );
  const wecomPayload = buildWecomMarkdownCard(
    alert,
    typeof window !== "undefined" ? window.location.origin : "https://tradepilot.app"
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#141413]/42 backdrop-blur-[1.5px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${alert.companyName} 2步极速追击抽屉`}
    >
      <div
        className="w-full max-w-[780px] h-full flex flex-col bg-[var(--canvas-bg)] border-l border-[var(--border-strong)] shadow-2xl animate-reveal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Drawer Header */}
        <div className="border-b border-[var(--border-hairline)] bg-white px-5 py-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <PillBadge tone={alert.severity === "high" ? "crimson" : "amber"}>
                  {signalMeta.shortTag}
                </PillBadge>
                <span className="font-mono-code text-[11px] font-bold rounded px-1.5 py-0.5 bg-[var(--ink-primary)] text-white">
                  {alert.grade} 级
                </span>
                <span className="text-[11.5px] text-[var(--ink-muted)]">
                  {alert.countryLabel} · {alert.rootDomain}
                </span>
              </div>
              <h2 className="text-[16px] font-bold text-[var(--ink-primary)] truncate">
                {alert.companyName}
              </h2>
              <p className="text-[12.5px] text-[var(--ink-secondary)]">{alert.headline}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[7px] border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer"
              aria-label="关闭抽屉"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Drawer Mode Switcher + 2-Step Progress */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="inline-flex rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stone)] p-0.5">
              <button
                type="button"
                onClick={() => setDrawerMode("pursuit")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
                  drawerMode === "pursuit"
                    ? "bg-white text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                )}
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--clay-500)]" />
                2 步审核切入信
              </button>
              <button
                type="button"
                onClick={() => setDrawerMode("feishu_preview")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
                  drawerMode === "feishu_preview"
                    ? "bg-white text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                )}
              >
                <BellRing className="h-3.5 w-3.5 text-[var(--cobalt-500)]" />
                飞书 / 企微卡片预览
              </button>
            </div>

            {drawerMode === "pursuit" && (
              <div className="flex items-center gap-2 text-[12px]">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold cursor-pointer",
                    step === 1
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                      : "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                  )}
                >
                  <span className="font-mono-code text-[11px]">
                    {step > 1 ? "✓" : "1"}
                  </span>
                  核验 Diff 与精修切入信
                </button>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-subtle)]" />
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold cursor-pointer",
                    step === 2
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                      : "border-[var(--border-strong)] bg-white text-[var(--ink-muted)]"
                  )}
                >
                  <span className="font-mono-code text-[11px]">2</span>
                  闸门确认并一键入队
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {drawerMode === "feishu_preview" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCardChannel("feishu")}
                    className={cn(
                      "rounded-[6px] border px-3 py-1 text-[12px] font-semibold cursor-pointer",
                      cardChannel === "feishu"
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                        : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)]"
                    )}
                  >
                    飞书 Interactive Card 2.0
                  </button>
                  <button
                    type="button"
                    onClick={() => setCardChannel("wecom")}
                    className={cn(
                      "rounded-[6px] border px-3 py-1 text-[12px] font-semibold cursor-pointer",
                      cardChannel === "wecom"
                        ? "border-[var(--sage-500)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                        : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)]"
                    )}
                  >
                    企业微信 Markdown 卡片
                  </button>
                </div>
                <ActionButton
                  variant="cobalt"
                  size="sm"
                  disabled={pushingCard}
                  onClick={() => handlePushCard(cardChannel)}
                >
                  <BellRing className="h-3.5 w-3.5" />
                  {pushingCard
                    ? "推送中…"
                    : cardChannel === "feishu"
                    ? "测试推送飞书群卡片"
                    : "测试推送企微群卡片"}
                </ActionButton>
              </div>

              {/* Visual Mockup of the Feishu / WeCom Card */}
              <div className="rounded-[10px] border border-[var(--border-strong)] bg-white overflow-hidden">
                <div
                  className={cn(
                    "px-4 py-2.5 text-white text-[13px] font-bold flex items-center justify-between",
                    alert.severity === "high" ? "bg-[#d64541]" : "bg-[#d9822b]"
                  )}
                >
                  <span>
                    [{signalMeta.shortTag}] {alert.companyName} ({alert.countryLabel} · {alert.grade}级)
                  </span>
                  <span className="font-mono-code text-[10.5px] opacity-85">
                    {cardChannel === "feishu" ? "Schema 2.0 · HMAC-SHA256" : "WeCom Markdown"}
                  </span>
                </div>
                <div className="p-4 space-y-3 text-[12.5px]">
                  <div className="space-y-1.5">
                    <div className="font-semibold text-[var(--ink-primary)]">变更证据</div>
                    <p className="text-[var(--ink-secondary)] leading-relaxed">{alert.diffSummary}</p>
                    <blockquote className="rounded-[6px] border-l-2 border-[var(--sage-500)] bg-[var(--sage-tint)]/60 px-3 py-2 font-mono-code text-[11.5px] text-[var(--ink-primary)]">
                      + {alert.afterSnippet}
                    </blockquote>
                    {alert.historicalNote && (
                      <div className="rounded-[6px] bg-[var(--surface-stone)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]">
                        <strong className="text-[var(--ink-primary)]">历史关联：</strong>
                        {alert.historicalNote}
                      </div>
                    )}
                  </div>
                  <div className="border-t border-[var(--border-hairline)] pt-2.5 space-y-1">
                    <div className="font-semibold text-[var(--ink-primary)]">
                      今日切入信预览（{language} 草稿已备）
                    </div>
                    <div className="text-[12px] font-medium text-[var(--clay-700)]">
                      Subject: {subject}
                    </div>
                    <p className="text-[12px] text-[var(--ink-muted)] line-clamp-3 whitespace-pre-line">
                      {bodyText}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Link
                      href={`/outreach?draftId=${encodeURIComponent(
                        alert.queuedDraftId || alert.suggestedDraftId
                      )}&source=radar&alertId=${encodeURIComponent(alert.id)}`}
                      className="inline-flex items-center gap-1.5 rounded-[6px] bg-[var(--cobalt-500)] px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-[var(--cobalt-600)]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      2步审核并入队发信（Deep-Link）
                    </Link>
                    <a
                      href={alert.watchUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-strong)] bg-white px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      查看原文变化
                    </a>
                  </div>
                </div>
              </div>

              {/* Raw JSON Contract Payload */}
              <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--ink-primary)] p-3.5 text-[#f2f0e8]">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-mono-code text-[11px] text-[#c5d9ca]">
                    {cardChannel === "feishu"
                      ? "POST Feishu Webhook · Interactive Card 2.0 JSON"
                      : "POST WeCom Webhook · Markdown JSON"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(
                        JSON.stringify(
                          cardChannel === "feishu" ? feishuPayload : wecomPayload,
                          null,
                          2
                        )
                      );
                      onToast("已复制卡片 JSON 报文");
                    }}
                    className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-[11px] text-white hover:bg-white/20 cursor-pointer"
                  >
                    <Copy className="h-3 w-3" />
                    复制 JSON
                  </button>
                </div>
                <pre className="max-h-60 overflow-auto font-mono-code text-[11px] leading-relaxed text-[#e8e6dc]">
                  {JSON.stringify(cardChannel === "feishu" ? feishuPayload : wecomPayload, null, 2)}
                </pre>
              </div>
            </div>
          ) : step === 1 ? (
            /* =================== STEP 1: Diff Evidence + Draft Editor =================== */
            <div className="space-y-4">
              {/* Before / After Diff Evidence Block */}
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                    前后语义 Diff 证据（{alert.sourcePathLabel}）
                  </span>
                  <a
                    href={alert.watchUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--cobalt-600)] hover:underline"
                  >
                    {alert.watchUrl}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="space-y-1.5 font-mono-code text-[11.5px]">
                  {alert.diffChunks.map((chunk, idx) => (
                    <div
                      key={idx}
                      className={cn(
                        "rounded-[6px] px-3 py-2 leading-relaxed border",
                        chunk.kind === "removed"
                          ? "bg-[var(--crimson-tint)]/75 border-[var(--crimson-border)] text-[var(--crimson-600)] line-through decoration-[var(--crimson-500)]/50"
                          : "bg-[var(--sage-tint)]/85 border-[var(--sage-border)] text-[#1f3b28]"
                      )}
                    >
                      <span className="font-bold mr-1.5">
                        {chunk.kind === "removed" ? "− 变更前" : "+ 新增原句"}
                      </span>
                      {chunk.text}
                    </div>
                  ))}
                </div>
                {alert.historicalNote && (
                  <div className="rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-tint)]/60 px-3 py-2 text-[12px] text-[var(--ink-secondary)]">
                    <strong className="text-[var(--amber-600)]">历史互动 / 展会备注：</strong>
                    {alert.historicalNote}
                  </div>
                )}
              </div>

              {/* Language & Persona Toolbar */}
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Globe className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                    <span className="text-[12px] font-bold text-[var(--ink-primary)]">
                      今日切入信（6 语种母语直切 + 去 AI 腔门禁）
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {LANGUAGES.map((lang) => (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => handleSwitchLanguage(lang)}
                        className={cn(
                          "rounded-[5px] border px-2 py-0.5 font-mono-code text-[11px] font-semibold cursor-pointer transition-colors",
                          language === lang
                            ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        )}
                      >
                        {lang}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Persona Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">发件人设：</span>
                  {PERSONAS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handleSwitchPersona(p)}
                      className={cn(
                        "rounded-[5px] border px-2 py-0.5 text-[11.5px] font-medium cursor-pointer",
                        persona === p
                          ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                          : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                      )}
                    >
                      {PERSONA_META[p].label}
                    </button>
                  ))}
                </div>

                {/* Subject Input */}
                <div className="space-y-1">
                  <label className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                    邮件主题（Subject）
                  </label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-1.5 text-[13px] font-semibold text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>

                {/* Body Editor + Real-time Anti-AI Linter */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                      邮件正文（建议 80–120 词极简事件切入）
                    </label>
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "font-mono-code text-[11px] font-semibold",
                          lint.wordCount > lint.maxWords
                            ? "text-[var(--crimson-600)]"
                            : "text-[var(--sage-600)]"
                        )}
                      >
                        {lint.wordCount} / {lint.maxWords} 词
                      </span>
                      {lint.passed ? (
                        <PillBadge tone="sage">
                          <ShieldCheck className="h-3 w-3" />
                          去 AI 腔 & 事实锚定通过
                        </PillBadge>
                      ) : (
                        <button
                          type="button"
                          onClick={handlePolishAntiAi}
                          className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--amber-500)] bg-[var(--amber-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--amber-600)] cursor-pointer hover:bg-[var(--amber-500)] hover:text-white"
                        >
                          <Wand2 className="h-3 w-3" />
                          一键去 AI 腔精修 ({lint.issues.length})
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    rows={7}
                    value={bodyText}
                    onChange={(e) => setBodyText(e.target.value)}
                    className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>

                {/* PDF Weaponry Attachments */}
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
                      可视化挂载 PDF 武器附件（S0-A 书架）
                    </span>
                    <span
                      className={cn(
                        "font-mono-code text-[11px] font-semibold",
                        overSizeLimit ? "text-[var(--crimson-600)]" : "text-[var(--ink-muted)]"
                      )}
                    >
                      {(selectedBytes / (1024 * 1024)).toFixed(2)} MB / 10.00 MB
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {allAttachments.map((att) => {
                      const checked = selectedAttachmentIds.includes(att.id);
                      return (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => toggleAttachment(att.id)}
                          className={cn(
                            "flex items-start gap-2.5 rounded-[7px] border p-2.5 text-left transition-all cursor-pointer",
                            checked
                              ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/55"
                              : "border-[var(--border-hairline)] bg-[var(--surface-stage)] hover:border-[var(--border-strong)]"
                          )}
                        >
                          <span
                            className={cn(
                              "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                              checked
                                ? "border-[var(--clay-500)] bg-[var(--clay-500)] text-white"
                                : "border-[var(--border-strong)] bg-white"
                            )}
                          >
                            {checked && <Check className="h-3 w-3" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--clay-600)]" />
                              <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                                {att.filename}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                              <span>{att.language}</span>
                              <span>·</span>
                              <span>{(att.sizeBytes / (1024 * 1024)).toFixed(1)} MB</span>
                              <span>·</span>
                              <span>{att.pageCount}p</span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* WhatsApp Short Chat Preview */}
                <div className="rounded-[7px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/45 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--sage-600)]">
                      <MessageCircle className="h-3.5 w-3.5" />
                      同步生成的 WhatsApp 短聊（≤260 字符）
                    </span>
                    <span
                      className={cn(
                        "font-mono-code text-[11px]",
                        waValidation.valid ? "text-[var(--sage-600)]" : "text-[var(--crimson-600)]"
                      )}
                    >
                      {waValidation.charCount} / {waValidation.maxChars}
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={whatsappScript}
                    onChange={(e) => setWhatsappScript(e.target.value)}
                    className="w-full rounded-[6px] border border-[var(--sage-border)] bg-white px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] focus:border-[var(--sage-500)] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          ) : (
            /* =================== STEP 2: Gate Confirmation & Instant Queue =================== */
            <div className="space-y-4">
              {/* Target DMU & 85/55 Confidence Gate Card */}
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      Step 2 · 核验决策人（DMU）与四重防垃圾箱硬闸门
                    </div>
                    <div className="mt-1 text-[14.5px] font-bold text-[var(--ink-primary)]">
                      {alert.targetDmu.fullName}{" "}
                      <span className="text-[12.5px] font-normal text-[var(--ink-secondary)]">
                        · {alert.targetDmu.title}
                      </span>
                    </div>
                  </div>
                  <ConfidenceGateBadge score={alert.targetDmu.confidenceScore} />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
                  <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-2">
                    <div className="text-[10.5px] text-[var(--ink-muted)]">目标邮箱（受脱敏保护）</div>
                    <div className="mt-0.5 font-semibold text-[var(--ink-primary)]">
                      <MaskedText value={alert.targetDmu.email} kind="email" mono />
                    </div>
                  </div>
                  <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-2">
                    <div className="text-[10.5px] text-[var(--ink-muted)]">目的国时区发信窗口</div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono-code text-[11.5px] font-semibold text-[var(--ink-primary)]">
                      <Clock className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                      {tzInfo.timezone} ({tzInfo.localTimeLabel}) ·{" "}
                      <span
                        className={
                          tzInfo.inWorkingWindow
                            ? "text-[var(--sage-600)]"
                            : "text-[var(--amber-600)]"
                        }
                      >
                        {tzInfo.nextSlotLabel}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Catch-All Manual Confirmation Checkbox (55–84) */}
                {gateTier === "yellow_catchall" && (
                  <label className="flex items-start gap-2.5 rounded-[8px] border border-[var(--amber-500)] bg-[var(--amber-tint)]/70 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={manualCatchAllChecked}
                      onChange={(e) => setManualCatchAllChecked(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[var(--amber-600)]"
                    />
                    <div className="text-[12px] leading-relaxed">
                      <div className="font-bold text-[var(--amber-600)]">
                        Catch-All 黄标人工放行确认（{alert.targetDmu.confidenceScore} 分）
                      </div>
                      <div className="text-[var(--ink-secondary)]">
                        该域名启用了 Catch-All 泛解析，按发前四重硬拦截墙规定需勾选留痕{" "}
                        <code className="font-mono-code text-[11px]">manualApprovedBy</code>{" "}
                        方可入队；建议同时用 WhatsApp 备份触达。
                      </div>
                    </div>
                  </label>
                )}

                {gateTier === "red_blocked" && (
                  <div className="flex items-start gap-2.5 rounded-[8px] border border-[var(--crimson-500)] bg-[var(--crimson-tint)] p-3 text-[12px] text-[var(--crimson-600)]">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold">ERR_EMAIL_GATE_BLOCKED（&lt;55 分红标硬拦截）</div>
                      <div>为保护发件域信誉，系统禁止自动发信，请直接改用下方 WhatsApp Web 触达或在客户库更换决策人。</div>
                    </div>
                  </div>
                )}

                {/* Queue Dispatch Mode */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setApproveImmediately(true)}
                    className={cn(
                      "rounded-[8px] border p-3 text-left transition-all cursor-pointer",
                      approveImmediately
                        ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/55"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                        批准并立即进入节流发信队
                      </span>
                      {approveImmediately && <CheckCircle2 className="h-4 w-4 text-[var(--clay-600)]" />}
                    </div>
                    <p className="mt-1 text-[11.5px] text-[var(--ink-muted)]">
                      自动对齐当地工作窗 + 插入 180–480s 随机抖动并挂载 D3/D7/D14 序列
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setApproveImmediately(false)}
                    className={cn(
                      "rounded-[8px] border p-3 text-left transition-all cursor-pointer",
                      !approveImmediately
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/55"
                        : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                        暂存至页面 08「待审草稿」
                      </span>
                      {!approveImmediately && (
                        <CheckCircle2 className="h-4 w-4 text-[var(--cobalt-600)]" />
                      )}
                    </div>
                    <p className="mt-1 text-[11.5px] text-[var(--ink-muted)]">
                      汇聚至批量触达审核台，与展会/冷拓线索一起批量快审发出
                    </p>
                  </button>
                </div>
              </div>

              {/* Compact Summary of Draft + WhatsApp Direct Action */}
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[var(--ink-primary)]">
                    发前预览摘要（{LANGUAGE_META[language].label} · {selectedAttachmentIds.length} 份 PDF 附件）
                  </span>
                  <PillBadge tone={lint.passed ? "sage" : "amber"}>
                    {lint.wordCount} 词 · {lint.passed ? "去 AI 腔通过" : "建议检查禁词"}
                  </PillBadge>
                </div>
                <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-1.5 text-[12px]">
                  <div className="font-bold text-[var(--ink-primary)]">{subject}</div>
                  <p className="whitespace-pre-line text-[var(--ink-secondary)] leading-relaxed">
                    {bodyText}
                  </p>
                </div>

                {alert.targetDmu.whatsapp && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/50 px-3 py-2">
                    <div className="text-[11.5px] text-[var(--ink-secondary)]">
                      <span className="font-semibold text-[var(--sage-600)]">WhatsApp 备用直达：</span>
                      <MaskedText value={alert.targetDmu.whatsapp} kind="phone" mono />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <ActionButton
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          navigator.clipboard?.writeText(whatsappScript);
                          onToast("已复制 WhatsApp 短聊话术");
                        }}
                      >
                        <Copy className="h-3 w-3" />
                        复制话术
                      </ActionButton>
                      {waUrl && (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--sage-500)] bg-[var(--sage-500)] px-2.5 text-[12px] font-medium text-white hover:bg-[var(--sage-600)]"
                        >
                          <MessageCircle className="h-3 w-3" />
                          唤起 WhatsApp Web
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="border-t border-[var(--border-hairline)] bg-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          {drawerMode === "feishu_preview" ? (
            <>
              <span className="text-[11.5px] text-[var(--ink-muted)]">
                冷却去重键：<code className="font-mono-code">{alert.dedupKey}</code>
              </span>
              <ActionButton variant="primary" onClick={() => setDrawerMode("pursuit")}>
                进入 2 步审核切入信
                <ArrowRight className="h-3.5 w-3.5" />
              </ActionButton>
            </>
          ) : step === 1 ? (
            <>
              <div className="flex items-center gap-2 text-[11.5px] text-[var(--ink-muted)]">
                {overSizeLimit ? (
                  <span className="inline-flex items-center gap-1 text-[var(--crimson-600)] font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    附件超过 10MB 上限
                  </span>
                ) : (
                  <span>第 1 / 2 步：已挂载 {selectedAttachmentIds.length} 份 PDF 附件</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <ActionButton variant="secondary" onClick={onClose}>
                  取消
                </ActionButton>
                <ActionButton
                  variant="primary"
                  disabled={overSizeLimit || !subject.trim() || !bodyText.trim()}
                  onClick={() => setStep(2)}
                >
                  下一步：闸门核验与入队 (2/2)
                  <ArrowRight className="h-3.5 w-3.5" />
                </ActionButton>
              </div>
            </>
          ) : (
            <>
              <ActionButton variant="secondary" onClick={() => setStep(1)}>
                返回上一步修改文案
              </ActionButton>
              <div className="flex items-center gap-2">
                <Link
                  href={`/outreach?draftId=${encodeURIComponent(
                    alert.queuedDraftId || alert.suggestedDraftId
                  )}&source=radar&alertId=${encodeURIComponent(alert.id)}`}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-white px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                >
                  去页面 08 深编
                </Link>
                <ActionButton
                  variant="primary"
                  disabled={!canConfirmQueue || submitting}
                  onClick={handleConfirmStep2}
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting
                    ? "入队中…"
                    : approveImmediately
                    ? "第 2 步：确认批准并节流入队"
                    : "第 2 步：送入触达审核台"}
                </ActionButton>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
