"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  BellRing,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  MailCheck,
  MessageCircle,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import type {
  EmailGateTier,
  OutreachDraftAttachment,
  OutreachLanguage,
  OutreachPersona,
  OutreachReviewItem,
  OutreachScenario,
  SenderMailboxQuota,
} from "@/lib/radar-outreach/types";
import {
  autoPolishAntiAiCopy,
  buildWhatsAppLaunchUrl,
  computeTimezoneWindow,
  evaluatePreSendHardGate,
  LANGUAGE_META,
  lintOutreachCopy,
  localizeOutreachDraft,
  MAX_PDF_ATTACHMENT_BYTES,
  PERSONA_META,
  SCENARIO_META,
  validateWhatsAppScript,
} from "@/lib/radar-outreach/engine";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";
import { useDemoMask } from "@/contexts/demo-mask-context";

/* ==========================================================================
   Page 08 · View A: 「人机协同批量触达审核台」
   DoD #2: 批量快审、在线编辑正文/语种、可视化勾选 PDF 附件、一键复制/唤起 WhatsApp Web
   ========================================================================== */

interface Props {
  items: OutreachReviewItem[];
  quotas: SenderMailboxQuota[];
  attachments: OutreachDraftAttachment[];
  selectedId: string | null;
  deepLinkSource?: string | null;
  onSelectId: (id: string) => void;
  onUpdateItem: (next: OutreachReviewItem) => void;
  onApproveBatch: (ids: string[]) => Promise<void>;
  onToast: (msg: string) => void;
}

const LANGUAGES: OutreachLanguage[] = ["EN", "DE", "FR", "ES", "AR", "JA"];
const PERSONAS: OutreachPersona[] = [
  "engineering_consultant",
  "founder_direct",
  "supply_chain_partner",
];

export function OutreachWorkbenchPane({
  items,
  quotas,
  attachments,
  selectedId,
  deepLinkSource,
  onSelectId,
  onUpdateItem,
  onApproveBatch,
  onToast,
}: Props) {
  const { maskValue, maskInlineText } = useDemoMask();
  const [scenarioFilter, setScenarioFilter] = useState<OutreachScenario | "all">("all");
  const [gateFilter, setGateFilter] = useState<EmailGateTier | "all">("all");
  const [onlyDrafts, setOnlyDrafts] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [approving, setApproving] = useState(false);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (onlyDrafts && item.boardColumn !== "draft_review") return false;
      if (scenarioFilter !== "all" && item.scenario !== scenarioFilter) return false;
      if (gateFilter !== "all" && item.emailGateTier !== gateFilter) return false;
      if (
        q &&
        !`${item.companyName} ${item.rootDomain} ${item.contactName} ${item.subject}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, onlyDrafts, scenarioFilter, gateFilter, searchQuery]);

  const activeItem = useMemo(() => {
    return (
      items.find((i) => i.id === selectedId) ??
      filteredItems[0] ??
      items[0] ??
      null
    );
  }, [items, selectedId, filteredItems]);

  // Keyboard shortcut: Cmd/Ctrl + Enter to approve current draft
  useEffect(() => {
    if (!activeItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (activeItem.boardColumn === "draft_review") {
          const gate = evaluatePreSendHardGate(activeItem, attachments);
          if (gate.canSend) {
            e.preventDefault();
            void onApproveBatch([activeItem.id]);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeItem, attachments, onApproveBatch]);

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllSafeGreenDrafts = () => {
    const safeIds = filteredItems
      .filter((item) => {
        if (item.boardColumn !== "draft_review") return false;
        return evaluatePreSendHardGate(item, attachments).canSend;
      })
      .map((i) => i.id);
    setCheckedIds(new Set(safeIds));
    onToast(`已选中 ${safeIds.length} 封通过四重硬闸门的可直发草稿`);
  };

  const handleBatchApprove = async () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    setApproving(true);
    try {
      await onApproveBatch(ids);
      setCheckedIds(new Set());
    } finally {
      setApproving(false);
    }
  };

  const handleNextItem = () => {
    if (!activeItem || filteredItems.length <= 1) return;
    const idx = filteredItems.findIndex((x) => x.id === activeItem.id);
    const next = filteredItems[(idx + 1) % filteredItems.length];
    if (next) onSelectId(next.id);
  };

  const activeGate = activeItem ? evaluatePreSendHardGate(activeItem, attachments) : null;
  const activeLint = activeItem
    ? lintOutreachCopy(activeItem.bodyText, activeItem.anchoredFacts)
    : null;
  const activeTz = activeItem
    ? computeTimezoneWindow(activeItem.timezone, activeItem.countryCode)
    : null;
  const activeWaValidation = activeItem
    ? validateWhatsAppScript(activeItem.whatsappScript)
    : null;
  const activeWaUrl = activeItem
    ? buildWhatsAppLaunchUrl(activeItem.contactWhatsapp, activeItem.whatsappScript)
    : "";

  const handleLanguageChange = (lang: OutreachLanguage) => {
    if (!activeItem) return;
    const localized = localizeOutreachDraft(activeItem, lang, activeItem.persona);
    onUpdateItem({
      ...activeItem,
      language: lang,
      subject: localized.subject,
      bodyText: localized.bodyText,
      whatsappScript: localized.whatsappScript,
      updatedAt: new Date().toISOString(),
    });
    onToast(`已将 ${activeItem.companyName} 草稿切换为 ${LANGUAGE_META[lang].label}（保留事实锚点）`);
  };

  const handlePersonaChange = (persona: OutreachPersona) => {
    if (!activeItem) return;
    const localized = localizeOutreachDraft(activeItem, activeItem.language, persona);
    onUpdateItem({
      ...activeItem,
      persona,
      subject: localized.subject,
      bodyText: localized.bodyText,
      whatsappScript: localized.whatsappScript,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleToggleAttachment = (attId: string) => {
    if (!activeItem) return;
    const exists = activeItem.attachmentIds.includes(attId);
    const nextIds = exists
      ? activeItem.attachmentIds.filter((x) => x !== attId)
      : [...activeItem.attachmentIds, attId];
    onUpdateItem({
      ...activeItem,
      attachmentIds: nextIds,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleToggleManualCatchAll = (checked: boolean) => {
    if (!activeItem) return;
    onUpdateItem({
      ...activeItem,
      manualApprovedBy: checked ? "Anner (人工复核)" : undefined,
      manualApprovedAt: checked ? new Date().toISOString() : undefined,
      updatedAt: new Date().toISOString(),
    });
  };

  const handlePolishBody = () => {
    if (!activeItem) return;
    onUpdateItem({
      ...activeItem,
      bodyText: autoPolishAntiAiCopy(activeItem.bodyText),
      updatedAt: new Date().toISOString(),
    });
    onToast("已自动剔除 AI 废话模板词并保持事实锚点");
  };

  const draftCount = items.filter((i) => i.boardColumn === "draft_review").length;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
      {/* LEFT QUEUE PANE (4/12): Scenario Filter + Batch Fast Review List */}
      <EditorialCard className="xl:col-span-4 bg-white overflow-hidden flex flex-col">
        <div className="p-3.5 border-b border-[var(--border-hairline)] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                触达审核队列
              </span>
              <PillBadge tone="clay" className="font-mono-code">
                待审 {draftCount}
              </PillBadge>
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={onlyDrafts}
                onChange={(e) => setOnlyDrafts(e.target.checked)}
                className="accent-[var(--clay-500)]"
              />
              仅看待审
            </label>
          </div>

          {/* Search */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-subtle)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜买家名、域名、联系人或主旨…"
              className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] pl-8 pr-3 py-1 text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
            />
          </div>

          {/* Scenario Filter Chips */}
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: "all", label: "全场景" },
                { id: "radar_pursuit", label: "场景3·雷达" },
                { id: "expo_followup", label: "场景2·展会" },
                { id: "cold_hunter", label: "场景1·冷拓" },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setScenarioFilter(s.id)}
                className={cn(
                  "rounded-[5px] border px-2 py-0.5 text-[11px] font-semibold cursor-pointer",
                  scenarioFilter === s.id
                    ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white"
                    : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                )}
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* Gate Filter Chips */}
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: "all", label: "全闸门" },
                { id: "green_auto", label: "85+绿标" },
                { id: "yellow_catchall", label: "Catch-All黄标" },
                { id: "red_blocked", label: "<55红拦截" },
              ] as const
            ).map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setGateFilter(g.id)}
                className={cn(
                  "rounded-[5px] border px-2 py-0.5 text-[10.5px] font-medium cursor-pointer",
                  gateFilter === g.id
                    ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                    : "border-[var(--border-hairline)] bg-white text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                )}
              >
                {g.label}
              </button>
            ))}
          </div>

          {/* Batch Fast Review Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/45 px-2.5 py-2">
            <button
              type="button"
              onClick={selectAllSafeGreenDrafts}
              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--clay-700)] hover:underline cursor-pointer"
            >
              <CheckSquare className="h-3.5 w-3.5" />
              全选安全可发草稿
            </button>
            <ActionButton
              size="sm"
              variant="primary"
              disabled={checkedIds.size === 0 || approving}
              onClick={handleBatchApprove}
            >
              <Send className="h-3 w-3" />
              {approving ? "入队中…" : `批量快审入队 (${checkedIds.size})`}
            </ActionButton>
          </div>
        </div>

        {/* Queue List */}
        <div className="max-h-[820px] overflow-y-auto divide-y divide-[var(--border-hairline)]">
          {filteredItems.length === 0 ? (
            <div className="p-8 text-center text-[12.5px] text-[var(--ink-muted)]">
              当前筛选条件下暂无触达记录
            </div>
          ) : (
            filteredItems.map((item) => {
              const selected = activeItem?.id === item.id;
              const checked = checkedIds.has(item.id);
              const isDraft = item.boardColumn === "draft_review";
              const isReplied = item.boardColumn === "replied_broken";

              return (
                <div
                  key={item.id}
                  onClick={() => onSelectId(item.id)}
                  className={cn(
                    "px-3.5 py-3 flex items-start gap-2.5 cursor-pointer transition-colors",
                    selected
                      ? "bg-[var(--clay-tint)]/50 border-l-[3px] border-l-[var(--clay-500)]"
                      : "hover:bg-[var(--surface-stage)] border-l-[3px] border-l-transparent"
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!isDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleChecked(item.id)}
                    aria-label={`勾选 ${item.companyName}`}
                    className="mt-1 h-3.5 w-3.5 accent-[var(--clay-500)] cursor-pointer disabled:opacity-30"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[12.5px] font-bold text-[var(--ink-primary)]">
                        {item.companyName}
                      </span>
                      <span className="font-mono-code text-[10px] font-bold rounded px-1.5 py-0.2 bg-[var(--surface-stone)] text-[var(--ink-secondary)] shrink-0">
                        {item.language}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <PillBadge
                        tone={
                          item.scenario === "radar_pursuit"
                            ? "fig"
                            : item.scenario === "expo_followup"
                            ? "clay"
                            : "cobalt"
                        }
                        className="px-1.5 py-0 text-[10px]"
                      >
                        {SCENARIO_META[item.scenario].shortLabel}
                      </PillBadge>
                      <ConfidenceGateBadge score={item.emailConfidence} compact />
                      {item.attachmentIds.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[var(--surface-stone)] px-1.5 py-0 font-mono-code text-[10px] text-[var(--ink-secondary)]">
                          <FileText className="h-2.5 w-2.5" />
                          {item.attachmentIds.length} PDF
                        </span>
                      )}
                      {isReplied && (
                        <PillBadge tone="sage" className="px-1.5 py-0 text-[10px]">
                          已回信熔断
                        </PillBadge>
                      )}
                      {item.boardColumn === "queued_d0" && (
                        <PillBadge tone="cobalt" className="px-1.5 py-0 text-[10px]">
                          已入节流队
                        </PillBadge>
                      )}
                    </div>

                    <div className="truncate text-[11.5px] text-[var(--ink-secondary)]">
                      {item.subject}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </EditorialCard>

      {/* RIGHT REVIEW CONSOLE (8/12): Editor, 4-Layer Gate, Visual PDF Picker & WhatsApp Launcher */}
      {activeItem && activeGate && activeLint && activeTz && activeWaValidation ? (
        <EditorialCard className="xl:col-span-8 bg-white overflow-hidden">
          {/* Deep-Link Origin Banner (from Feishu / Radar) */}
          {deepLinkSource === "radar" && activeItem.scenario === "radar_pursuit" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fig-border)] bg-[var(--fig-tint)] px-5 py-2 text-[12px] text-[var(--ink-primary)]">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <BellRing className="h-3.5 w-3.5 text-[var(--fig-500)]" />
                已通过飞书 / 雷达直链自动定位至「{activeItem.companyName}」今日切入信草稿
              </span>
              <Link
                href="/radar"
                className="font-semibold text-[var(--cobalt-600)] hover:underline"
              >
                返回雷达告警中心 →
              </Link>
            </div>
          )}

          {/* Header Bar */}
          <div className="border-b border-[var(--border-hairline)] px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded px-1.5 py-0.5 font-mono-code text-[11px] font-bold bg-[var(--ink-primary)] text-white">
                    {activeItem.grade} 级
                  </span>
                  <PillBadge
                    tone={
                      activeItem.scenario === "radar_pursuit"
                        ? "fig"
                        : activeItem.scenario === "expo_followup"
                        ? "clay"
                        : "cobalt"
                    }
                  >
                    {activeItem.scenarioSourceLabel}
                  </PillBadge>
                  <span className="text-[11.5px] text-[var(--ink-muted)]">
                    {activeItem.countryLabel} ·{" "}
                    <span className="font-mono-code">{activeItem.rootDomain}</span>
                  </span>
                </div>
                <h2 className="text-[16px] font-bold text-[var(--ink-primary)]">
                  {activeItem.companyName}
                  <span className="ml-2 text-[13px] font-normal text-[var(--ink-secondary)]">
                    → {activeItem.contactName} ({activeItem.contactTitle})
                  </span>
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ConfidenceGateBadge score={activeItem.emailConfidence} />
                <PillBadge tone={activeTz.inWorkingWindow ? "sage" : "amber"} className="font-mono-code">
                  <Clock className="h-3 w-3" />
                  {activeTz.timezone} {activeTz.localTimeLabel} · {activeTz.nextSlotLabel}
                </PillBadge>
              </div>
            </div>

            {/* Recipient + Sender Mailbox Row */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[12px]">
              <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-[var(--ink-muted)]">收件邮箱：</span>
                <MaskedText value={activeItem.contactEmail} kind="email" mono className="font-semibold" />
              </div>
              <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-1.5 flex items-center justify-between gap-2">
                <span className="text-[var(--ink-muted)] shrink-0">轮询发件箱：</span>
                <select
                  value={activeItem.senderAccountId}
                  onChange={(e) => {
                    const box = quotas.find((q) => q.id === e.target.value);
                    if (!box) return;
                    onUpdateItem({
                      ...activeItem,
                      senderAccountId: box.id,
                      senderEmail: box.email,
                    });
                  }}
                  className="bg-transparent font-mono-code text-[11.5px] font-semibold text-[var(--ink-primary)] focus:outline-none truncate"
                >
                  {quotas.map((q) => (
                    <option key={q.id} value={q.id}>
                      {maskValue(q.email, "email")} ({q.sentToday}/{q.dailyLimit})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 4-Layer Pre-Send Hard Gate Matrix */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {activeGate.checks.map((chk) => (
                <div
                  key={chk.id}
                  className={cn(
                    "rounded-[7px] border px-2.5 py-2 text-[11px] space-y-0.5",
                    chk.passed
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/55"
                      : chk.code === "NEEDS_CATCHALL_CONFIRM"
                      ? "border-[var(--amber-border)] bg-[var(--amber-tint)]/65"
                      : "border-[var(--crimson-border)] bg-[var(--crimson-tint)]/75"
                  )}
                >
                  <div className="flex items-center gap-1 font-bold">
                    {chk.passed ? (
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
                    ) : chk.code === "NEEDS_CATCHALL_CONFIRM" ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-[var(--amber-600)] shrink-0" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5 text-[var(--crimson-600)] shrink-0" />
                    )}
                    <span className="truncate text-[var(--ink-primary)]">{chk.label}</span>
                  </div>
                  <div className="text-[10.5px] text-[var(--ink-secondary)] leading-snug">
                    {chk.detail}
                  </div>
                </div>
              ))}
            </div>

            {/* Explicit Catch-All Manual Approval Box (55-84) */}
            {activeItem.emailGateTier === "yellow_catchall" &&
              activeItem.boardColumn === "draft_review" && (
                <label className="flex items-center gap-2.5 rounded-[7px] border border-[var(--amber-500)] bg-[var(--amber-tint)]/75 px-3 py-2 text-[12px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(activeItem.manualApprovedBy)}
                    onChange={(e) => handleToggleManualCatchAll(e.target.checked)}
                    className="h-4 w-4 accent-[var(--amber-600)]"
                  />
                  <span className="text-[var(--ink-primary)]">
                    <strong className="text-[var(--amber-600)]">Catch-All 人工复核放行：</strong>
                    我已确认该收件人为目标采购决策人，同意记录{" "}
                    <code className="font-mono-code text-[11px]">manualApprovedBy</code> 并放行发信
                  </span>
                </label>
              )}

            {/* Hard Blocked Banner (<55) */}
            {activeItem.emailGateTier === "red_blocked" && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[var(--crimson-500)] bg-[var(--crimson-tint)] px-3.5 py-2.5 text-[12px] text-[var(--crimson-600)]">
                <div className="flex items-center gap-2">
                  <Ban className="h-4 w-4 shrink-0" />
                  <span>
                    <strong>ERR_EMAIL_GATE_BLOCKED：</strong>
                    邮箱验活分 {activeItem.emailConfidence} (&lt;55) 已触发代码级硬拦截禁发。建议直接使用下方 WhatsApp Web 直聊触达！
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Main Console Body */}
          <div className="p-5 space-y-5">
            {/* If Replied & Circuit-Broken: Show Conversation Thread + AI Reply Suggestion */}
            {activeItem.boardColumn === "replied_broken" && activeItem.replyThread && (
              <div className="rounded-[9px] border border-[var(--sage-500)] bg-[var(--sage-tint)]/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MailCheck className="h-4.5 w-4.5 text-[var(--sage-600)]" />
                    <span className="text-[13.5px] font-bold text-[var(--sage-600)]">
                      IMAP 90s 监听捕获买家真实回信 · 后续 D3/D7/D14 已原子硬熔断
                    </span>
                  </div>
                  <PillBadge tone="sage" className="font-mono-code">
                    熔断时间：
                    {activeItem.circuitBrokenAt
                      ? new Date(activeItem.circuitBrokenAt).toLocaleTimeString("zh-CN")
                      : "刚刚"}
                  </PillBadge>
                </div>

                <div className="space-y-2">
                  {activeItem.replyThread.map((msg) => (
                    <div
                      key={msg.id}
                      className={cn(
                        "rounded-[8px] border p-3 text-[12.5px] space-y-1",
                        msg.direction === "inbound"
                          ? "border-[var(--cobalt-500)] bg-white"
                          : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span className="font-bold text-[var(--ink-primary)]">
                          {msg.direction === "inbound" ? "📥 买家回信" : "📤 我方 D0 发出"} ·{" "}
                          <MaskedText value={msg.from} kind="email" mono />
                        </span>
                        <div className="flex items-center gap-1.5">
                          {msg.intentTag && (
                            <PillBadge tone="cobalt" className="text-[10px] px-1.5 py-0">
                              意图：{msg.intentTag}
                            </PillBadge>
                          )}
                          <span className="font-mono-code">
                            {new Date(msg.timestamp).toLocaleString("zh-CN", {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                      </div>
                      <p className="whitespace-pre-line text-[var(--ink-secondary)] leading-relaxed">
                        {maskInlineText(msg.bodyText)}
                      </p>
                    </div>
                  ))}
                </div>

                {activeItem.aiReplySuggestion && (
                  <div className="rounded-[8px] border border-[var(--clay-border)] bg-white p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--clay-700)]">
                        <Sparkles className="h-3.5 w-3.5" />
                        A6 起草的高转化回复建议（可直接复制回复）
                      </span>
                      <ActionButton
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          navigator.clipboard?.writeText(activeItem.aiReplySuggestion || "");
                          onToast("已复制 AI 回复建议至剪贴板");
                        }}
                      >
                        <Copy className="h-3 w-3" />
                        复制回复草稿
                      </ActionButton>
                    </div>
                    <p className="whitespace-pre-line text-[12px] text-[var(--ink-secondary)] leading-relaxed">
                      {activeItem.aiReplySuggestion}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Fact Anchor Strip */}
            <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3.5 py-2.5 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <span className="font-bold text-[var(--ink-primary)]">
                  强制锚定事实源（{SCENARIO_META[activeItem.scenario].label}）
                </span>
                <span className="text-[var(--ink-muted)]">
                  建议字数：{SCENARIO_META[activeItem.scenario].wordRange}
                </span>
              </div>
              <ul className="space-y-1 text-[12px] text-[var(--ink-secondary)]">
                {activeItem.anchoredFacts.map((fact, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[var(--clay-500)] shrink-0" />
                    <span>{fact}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Online Subject & Body Editor + 6-Language & Persona Bar */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Globe className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                  <span className="text-[12px] font-bold text-[var(--ink-primary)]">
                    六语种母语直切：
                  </span>
                  {LANGUAGES.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => handleLanguageChange(lang)}
                      title={LANGUAGE_META[lang].greetingHint}
                      className={cn(
                        "rounded-[5px] border px-2 py-0.5 font-mono-code text-[11px] font-semibold cursor-pointer transition-colors",
                        activeItem.language === lang
                          ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                          : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      )}
                    >
                      {lang} · {LANGUAGE_META[lang].label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {PERSONAS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handlePersonaChange(p)}
                      title={PERSONA_META[p].desc}
                      className={cn(
                        "rounded-[5px] border px-2 py-0.5 text-[11px] font-medium cursor-pointer",
                        activeItem.persona === p
                          ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                          : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                      )}
                    >
                      {PERSONA_META[p].label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Subject */}
              <div className="space-y-1">
                <label className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                  邮件主旨（Subject）
                </label>
                <input
                  type="text"
                  value={activeItem.subject}
                  onChange={(e) =>
                    onUpdateItem({
                      ...activeItem,
                      subject: e.target.value,
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-1.5 text-[13px] font-semibold text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Body + Anti-AI Linter Bar */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                    开发信正文（实时检测 18 条去 AI 腔禁词 + 事实锚定）
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "font-mono-code text-[11px] font-semibold",
                        activeLint.wordCount > activeLint.maxWords
                          ? "text-[var(--crimson-600)]"
                          : "text-[var(--sage-600)]"
                      )}
                    >
                      {activeLint.wordCount} / {activeLint.maxWords} 词
                    </span>
                    {activeLint.passed ? (
                      <PillBadge tone="sage">
                        <ShieldCheck className="h-3 w-3" />
                        Anti-AI 门禁通过
                      </PillBadge>
                    ) : (
                      <button
                        type="button"
                        onClick={handlePolishBody}
                        className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--amber-500)] bg-[var(--amber-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--amber-600)] hover:bg-[var(--amber-500)] hover:text-white cursor-pointer"
                      >
                        <Wand2 className="h-3 w-3" />
                        一键去 AI 腔精修（命中 {activeLint.issues.length} 项）
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  rows={7}
                  value={activeItem.bodyText}
                  onChange={(e) =>
                    onUpdateItem({
                      ...activeItem,
                      bodyText: e.target.value,
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                />

                {/* Inline Anti-AI Linter Warnings */}
                {activeLint.issues.length > 0 && (
                  <div className="rounded-[7px] border border-[var(--amber-border)] bg-[var(--amber-tint)]/55 p-2.5 space-y-1">
                    {activeLint.issues.map((issue, idx) => (
                      <div
                        key={idx}
                        className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]"
                      >
                        <AlertTriangle className="h-3 w-3 text-[var(--amber-600)] shrink-0" />
                        <code className="rounded bg-white px-1.5 py-0.2 font-mono-code text-[10.5px] font-semibold text-[var(--crimson-600)]">
                          {issue.phrase}
                        </code>
                        <span>→ {issue.suggestion}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Visual PDF Weaponry Attachment Picker */}
            <div className="rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                    可视化勾选 PDF 武器书架附件（联动页面 02 S0-A）
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    策略提示：{SCENARIO_META[activeItem.scenario].attachmentPolicy}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-28 h-2 rounded-full bg-white border border-[var(--border-strong)] overflow-hidden">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        activeGate.totalAttachmentBytes > MAX_PDF_ATTACHMENT_BYTES
                          ? "bg-[var(--crimson-500)]"
                          : "bg-[var(--clay-500)]"
                      )}
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((activeGate.totalAttachmentBytes / MAX_PDF_ATTACHMENT_BYTES) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                  <span
                    className={cn(
                      "font-mono-code text-[11px] font-semibold",
                      activeGate.totalAttachmentBytes > MAX_PDF_ATTACHMENT_BYTES
                        ? "text-[var(--crimson-600)]"
                        : "text-[var(--ink-secondary)]"
                    )}
                  >
                    {(activeGate.totalAttachmentBytes / (1024 * 1024)).toFixed(2)} / 10 MB
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {attachments.map((att) => {
                  const checked = activeItem.attachmentIds.includes(att.id);
                  return (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => handleToggleAttachment(att.id)}
                      className={cn(
                        "flex items-start gap-2.5 rounded-[7px] border p-2.5 text-left transition-all cursor-pointer",
                        checked
                          ? "border-[var(--clay-500)] bg-white shadow-xs"
                          : "border-[var(--border-hairline)] bg-white/60 hover:bg-white hover:border-[var(--border-strong)]"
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
                          <span className="truncate text-[12px] font-bold text-[var(--ink-primary)]">
                            {att.filename}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--ink-muted)]">
                          <PillBadge tone="neutral" className="px-1 py-0 text-[9.5px] font-mono-code">
                            {att.language}
                          </PillBadge>
                          <span className="font-mono-code">
                            {(att.sizeBytes / (1024 * 1024)).toFixed(1)} MB · {att.pageCount}p
                          </span>
                        </div>
                        {att.recommendedReason && (
                          <div className="mt-1 text-[10.5px] text-[var(--ink-muted)] truncate">
                            {att.recommendedReason}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* WhatsApp Short-Chat & One-Click Web Launch Console */}
            <div className="rounded-[9px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/45 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 text-[var(--sage-600)]" />
                  <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                    WhatsApp 短聊话术与一键唤起（严禁粘贴长邮件，≤260 字符）
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11.5px]">
                  <MaskedText value={activeItem.contactWhatsapp || "未留手机号"} kind="phone" mono />
                  <span
                    className={cn(
                      "font-mono-code font-semibold",
                      activeWaValidation.valid
                        ? "text-[var(--sage-600)]"
                        : "text-[var(--crimson-600)]"
                    )}
                  >
                    {activeWaValidation.charCount} / {activeWaValidation.maxChars}
                  </span>
                </div>
              </div>

              <textarea
                rows={2}
                value={activeItem.whatsappScript}
                onChange={(e) =>
                  onUpdateItem({
                    ...activeItem,
                    whatsappScript: e.target.value,
                    updatedAt: new Date().toISOString(),
                  })
                }
                className="w-full rounded-[7px] border border-[var(--sage-border)] bg-white px-3 py-2 text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--sage-500)] focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 truncate font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                  {activeWaUrl ? `wa.me 预填链接就绪` : "请先在客户库补齐 E.164 WhatsApp 号码"}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <ActionButton
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      navigator.clipboard?.writeText(activeItem.whatsappScript);
                      onToast("已复制 WhatsApp 短聊话术");
                    }}
                  >
                    <Copy className="h-3 w-3" />
                    一键复制话术
                  </ActionButton>
                  {activeWaUrl && (
                    <ActionButton
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeWaUrl);
                        onToast("已复制 wa.me 预填直链");
                      }}
                    >
                      <ExternalLink className="h-3 w-3" />
                      复制 wa.me 链接
                    </ActionButton>
                  )}
                  {activeWaUrl && (
                    <a
                      href={activeWaUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--sage-600)] bg-[var(--sage-500)] px-3 text-[12px] font-semibold text-white hover:bg-[var(--sage-600)] transition-colors"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      唤起 WhatsApp Web 聊天
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* Optional Scenario 1 LinkedIn 300-Char Icebreaker */}
            {activeItem.linkedinIcebreaker && (
              <div className="rounded-[8px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--cobalt-700)]">
                    <Share2 className="h-3.5 w-3.5" />
                    场景 1 附赠 LinkedIn 破冰短句（≤300 字符）
                  </div>
                  <p className="text-[12px] text-[var(--ink-secondary)]">
                    {activeItem.linkedinIcebreaker}
                  </p>
                </div>
                <ActionButton
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    navigator.clipboard?.writeText(activeItem.linkedinIcebreaker || "");
                    onToast("已复制 LinkedIn 破冰短句");
                  }}
                >
                  <Copy className="h-3 w-3" />
                  复制短句
                </ActionButton>
              </div>
            )}
          </div>

          {/* Sticky Bottom Action Bar */}
          <div className="border-t border-[var(--border-hairline)] bg-[var(--surface-stage)] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ActionButton size="sm" variant="secondary" onClick={handleNextItem}>
                下一条待审
                <ArrowRight className="h-3.5 w-3.5" />
              </ActionButton>
              <ActionButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  onUpdateItem({
                    ...activeItem,
                    suppressed: !activeItem.suppressed,
                    updatedAt: new Date().toISOString(),
                  });
                  onToast(
                    activeItem.suppressed
                      ? "已移出本地退订测试标记"
                      : "已标记命中退订黑名单（触发四重墙拦截）"
                  );
                }}
              >
                <Ban className="h-3.5 w-3.5" />
                {activeItem.suppressed ? "取消退订拦截" : "标为退订禁发"}
              </ActionButton>
            </div>

            <div className="flex items-center gap-2">
              <ActionButton
                variant="secondary"
                onClick={() => onToast(`已保存 ${activeItem.companyName} 编辑内容`)}
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--sage-600)]" />
                保存修改
              </ActionButton>
              {activeItem.boardColumn === "draft_review" ? (
                <ActionButton
                  variant="primary"
                  disabled={!activeGate.canSend || approving}
                  onClick={() => onApproveBatch([activeItem.id])}
                >
                  <Send className="h-3.5 w-3.5" />
                  批准并节流入队 (⌘↵)
                </ActionButton>
              ) : (
                <PillBadge tone={activeItem.boardColumn === "replied_broken" ? "sage" : "cobalt"}>
                  {activeItem.boardColumn === "replied_broken"
                    ? "已回信硬熔断"
                    : activeItem.boardColumn === "followup_active"
                    ? "D3/D7 多轮跟进中"
                    : "已入节流队列"}
                </PillBadge>
              )}
            </div>
          </div>
        </EditorialCard>
      ) : (
        <EditorialCard className="xl:col-span-8 p-10 text-center text-[var(--ink-muted)]">
          请从左侧选择一条触达草稿开始审核
        </EditorialCard>
      )}
    </div>
  );
}
