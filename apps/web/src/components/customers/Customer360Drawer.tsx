"use client";

import React, { useEffect, useState } from "react";
import type { AccountGrade } from "@fta/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Flame,
  FolderOpen,
  MessageSquare,
  Quote,
  Radar,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import type { CustomerAssetRecord } from "@/lib/expo-crm/types";
import { buildWaMeUrl } from "@/lib/expo-crm/merge-engine";
import {
  fetchCustomer360Detail,
  getSourceLabelZh,
  updateCustomerGradeOrNote,
} from "@/lib/expo-crm/client";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 07 · Slide-Over Single-Customer 360° Detail Drawer
   Implements VDGS9D6Q Sec 2.3 + F4TMC8FR Page 07 + DoD #3:
   - Live hydration via GET /api/companies/:domain
   - Multi-source merge upgrade badge + upgrade lineage
   - 6 focused tabs: Overview/4D Score, DMU Cards, Evidence & Booth Notes,
     Radar/Outreach Timeline, Local Folder Explorer, Manual Grade/ICP Feedback
   ========================================================================== */

type DrawerTab = "overview" | "dmu" | "evidence" | "timeline" | "files" | "feedback";

interface Props {
  customer: CustomerAssetRecord | null;
  onClose: () => void;
  onUpdated: (next: CustomerAssetRecord) => void;
  onPushOutreach: (domain: string) => void;
  onAddRadar: (domain: string) => void;
  onToast: (msg: string) => void;
}

export function Customer360Drawer({
  customer,
  onClose,
  onUpdated,
  onPushOutreach,
  onAddRadar,
  onToast,
}: Props) {
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [detail, setDetail] = useState<CustomerAssetRecord | null>(customer);
  const [backendLive, setBackendLive] = useState(false);
  const [boothNoteDraft, setBoothNoteDraft] = useState("");
  const [selectedFile, setSelectedFile] = useState("profile.json");
  const [gradeDraft, setGradeDraft] = useState<AccountGrade>("A");
  const [feedbackReason, setFeedbackReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDetail(customer);
    if (!customer) return;
    setTab("overview");
    setBoothNoteDraft(customer.boothNotes ?? "");
    setGradeDraft(customer.grade);
    setSelectedFile(customer.files[0] ?? "profile.json");
    setFeedbackReason("");

    let active = true;
    void (async () => {
      const res = await fetchCustomer360Detail(customer.rootDomain, customer);
      if (active && res.record) {
        setDetail(res.record);
        setBackendLive(res.backendSynced);
      }
    })();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      active = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [customer, onClose]);

  if (!detail) return null;

  const scoreBars = [
    { label: "品类规格契合 (35%)", value: detail.score.categoryFit, color: "bg-[var(--clay-500)]" },
    { label: "贴牌 / OEM 潜力 (25%)", value: detail.score.oemPotential, color: "bg-[var(--cobalt-500)]" },
    { label: "体量 / 柜量信号 (20%)", value: detail.score.volumeFit, color: "bg-[var(--amber-500)]" },
    { label: "DMU 决策人可达性 (20%)", value: detail.score.dmuReachability, color: "bg-[var(--sage-500)]" },
  ];

  const handleSaveBoothNotes = async () => {
    setSaving(true);
    try {
      const res = await updateCustomerGradeOrNote(detail.rootDomain, {
        boothNotes: boothNoteDraft.trim(),
      });
      if (res.updated) {
        setDetail(res.updated);
        onUpdated(res.updated);
        onToast(`已更新 ${detail.companyName} 展会沟通备注并落盘`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleApplyGradeOrFeedback = async (markFalsePositive = false) => {
    setSaving(true);
    try {
      const res = await updateCustomerGradeOrNote(detail.rootDomain, {
        grade: markFalsePositive ? "D" : gradeDraft,
        feedbackReason:
          feedbackReason.trim() ||
          (markFalsePositive
            ? `人工标记 ${detail.companyName} (${detail.rootDomain}) 为误放非目标买家`
            : `人工调整 ${detail.companyName} 评级为 ${gradeDraft} 级`),
        markFalsePositive,
      });
      if (res.updated) {
        setDetail(res.updated);
        onUpdated(res.updated);
        onToast(
          markFalsePositive
            ? `已标记误放并反哺至 data/icp/feedback-rules.json${res.feedbackPersisted ? "（后端已落盘）" : ""}`
            : `已将 ${detail.companyName} 改级为 ${gradeDraft} 级并记录纠偏规则`
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(detail, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${detail.rootDomain}-360.json`;
    a.click();
    URL.revokeObjectURL(url);
    onToast(`已导出 ${detail.rootDomain} 360° 全景档案 JSON`);
  };

  const previewFileContent = (fileName: string): string => {
    if (fileName === "profile.json") {
      return JSON.stringify(
        {
          rootDomain: detail.rootDomain,
          companyName: detail.companyName,
          grade: detail.grade,
          mergedUpgraded: detail.mergedUpgraded,
          score: detail.score,
          sources: detail.sources,
          certifications: detail.certifications,
          hsCodes: detail.hsCodes,
        },
        null,
        2
      );
    }
    if (fileName === "dmu-contacts.json") {
      return JSON.stringify(
        { rootDomain: detail.rootDomain, contacts: detail.dmuContacts },
        null,
        2
      );
    }
    if (fileName === "evidence.json") {
      return JSON.stringify({ rootDomain: detail.rootDomain, items: detail.evidence }, null, 2);
    }
    if (fileName.includes("booth-notes")) {
      return JSON.stringify(
        {
          expoName: detail.expoName ?? "Hannover Messe 2026",
          boothNotes: detail.boothNotes ?? "",
          updatedAt: detail.updatedAt,
        },
        null,
        2
      );
    }
    return `# ${fileName}\nPath: data/companies/${detail.rootDomain}/${fileName}\nCompany: ${detail.companyName}\nGrade: ${detail.grade} (${detail.score.total}/100)\nSources: ${detail.sources.join(", ")}\n\nSummary:\n${detail.summary}`;
  };

  const tabs: Array<{ id: DrawerTab; label: string; count?: number }> = [
    { id: "overview", label: "全景 & 4维分" },
    { id: "dmu", label: "DMU 验活卡", count: detail.dmuContacts.length },
    { id: "evidence", label: "证据 & 展会备注", count: detail.evidence.length },
    {
      id: "timeline",
      label: "雷达 & 发信轴",
      count: detail.radarSnapshots.length + detail.outreachMessages.length,
    },
    { id: "files", label: "一企一夹", count: detail.files.length },
    { id: "feedback", label: "改级 & 纠偏" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#141413]/42 backdrop-blur-[1.5px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${detail.companyName} 360° 客户全景抽屉`}
    >
      <div
        className="w-full max-w-[720px] h-full flex flex-col bg-[var(--canvas-bg)] border-l border-[var(--border-strong)] shadow-2xl animate-reveal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="border-b border-[var(--border-hairline)] bg-white px-5 py-4 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    "inline-flex items-center rounded-[5px] px-2 py-0.5 font-mono-code text-[11px] font-bold text-white",
                    detail.grade === "A"
                      ? "bg-[var(--clay-500)]"
                      : detail.grade === "B"
                      ? "bg-[var(--cobalt-500)]"
                      : detail.grade === "C"
                      ? "bg-[#6b6a64]"
                      : "bg-[var(--crimson-500)]"
                  )}
                >
                  {detail.grade} 级 · {detail.score.total} 分
                </span>

                {detail.mergedUpgraded && (
                  <span className="inline-flex items-center gap-1 rounded-[5px] bg-[#141413] px-2 py-0.5 text-[10.5px] font-bold text-[#fde4c8]">
                    <Flame className="h-3 w-3 text-[var(--clay-500)]" />
                    多来源合并跃升
                    {detail.previousGrade && detail.previousGrade !== detail.grade
                      ? ` (${detail.previousGrade}→${detail.grade})`
                      : ""}
                  </span>
                )}

                {detail.registryBadge && (
                  <PillBadge tone="sage" className="font-mono-code text-[10px]">
                    <CheckCircle2 className="h-3 w-3" />
                    {detail.registryBadge}
                  </PillBadge>
                )}

                <PillBadge tone="neutral" className="font-mono-code text-[10px]">
                  {backendLive ? "后端 360° 实时直读" : "本地一企一夹视图"}
                </PillBadge>
              </div>

              <h3 className="text-[17px] font-bold text-[var(--ink-primary)] truncate">
                {detail.companyName}
              </h3>

              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-muted)]">
                <a
                  href={detail.websiteUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono-code text-[var(--cobalt-600)] hover:underline"
                >
                  {detail.websiteUrl}
                  <ExternalLink className="h-3 w-3" />
                </a>
                <span>·</span>
                <span>
                  {detail.countryLabel} ({detail.tradeBloc})
                </span>
                <span>·</span>
                <span>{detail.channelTierLabel}</span>
                <span>·</span>
                <span className="font-mono-code text-[11px]">
                  data/companies/{detail.rootDomain}/
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer"
              aria-label="关闭 360° 详情抽屉"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Upgrade Banner if Multi-Source */}
          {detail.mergedUpgraded && detail.upgradeNote && (
            <div className="flex items-start gap-2 rounded-[7px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/60 px-3 py-2 text-[12px] text-[var(--clay-700)]">
              <Sparkles className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--clay-600)]" />
              <div>
                <span className="font-bold">合流跃升轨迹：</span>
                {detail.upgradeNote}
              </div>
            </div>
          )}

          {/* Drawer Tabs */}
          <div className="flex flex-wrap items-center gap-1 pt-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-semibold transition-colors cursor-pointer",
                  tab === t.id
                    ? "bg-[var(--ink-primary)] text-white"
                    : "bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                )}
              >
                <span>{t.label}</span>
                {t.count !== undefined && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 font-mono-code text-[10px]",
                      tab === t.id ? "bg-white/20 text-white" : "bg-[var(--surface-mat)] text-[var(--ink-muted)]"
                    )}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* TAB 1: Overview & 4D Scoring */}
          {tab === "overview" && (
            <div className="space-y-4">
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">
                    四维透明打分拆解（单调不降级）
                  </h4>
                  <div className="flex flex-wrap gap-1">
                    {detail.sources.map((s) => (
                      <PillBadge key={s} tone="cobalt" className="text-[10px]">
                        {getSourceLabelZh(s)}
                      </PillBadge>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {scoreBars.map((bar) => (
                    <div key={bar.label} className="space-y-1">
                      <div className="flex justify-between text-[11.5px]">
                        <span className="text-[var(--ink-secondary)]">{bar.label}</span>
                        <span className="font-mono-code font-bold">{bar.value}</span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--surface-stone)] overflow-hidden">
                        <div className={cn("h-full rounded-full", bar.color)} style={{ width: `${bar.value}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="pt-2 border-t border-[var(--border-hairline)] flex items-start gap-2 text-[12px]">
                  <Quote className="h-3.5 w-3.5 text-[var(--clay-600)] mt-0.5 shrink-0" />
                  <div>
                    <span className="font-bold text-[var(--clay-700)]">破冰锚点：</span>
                    {detail.icebreakerReason}
                  </div>
                </div>
              </div>

              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
                <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">企业画像与贸易特征</h4>
                <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                  {detail.summary}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[12px]">
                  <div className="rounded-[7px] bg-[var(--surface-stage)] p-2.5">
                    <div className="text-[10.5px] text-[var(--ink-muted)]">预估体量 / 柜量</div>
                    <div className="mt-0.5 font-mono-code font-bold text-[var(--ink-primary)]">
                      {detail.estimatedAnnualVolumeUsd || detail.shippingMode}
                    </div>
                  </div>
                  <div className="rounded-[7px] bg-[var(--surface-stage)] p-2.5">
                    <div className="text-[10.5px] text-[var(--ink-muted)]">目标语种 / 时区</div>
                    <div className="mt-0.5 font-mono-code font-bold text-[var(--ink-primary)]">
                      {detail.preferredLanguage.toUpperCase()} · {detail.timezone}
                    </div>
                  </div>
                  <div className="rounded-[7px] bg-[var(--surface-stage)] p-2.5">
                    <div className="text-[10.5px] text-[var(--ink-muted)]">偏好贸易条款</div>
                    <div className="mt-0.5 font-mono-code font-bold text-[var(--ink-primary)]">
                      {detail.incotermsPreference.join(" / ") || "FOB / CIF"}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {detail.certifications.map((cert) => (
                    <PillBadge key={cert} tone="sage" className="text-[10.5px]">
                      {cert}
                    </PillBadge>
                  ))}
                  {detail.hsCodes.map((hs) => (
                    <PillBadge key={hs} tone="neutral" className="font-mono-code text-[10.5px]">
                      HS {hs}
                    </PillBadge>
                  ))}
                  {detail.tags.map((tg) => (
                    <PillBadge key={tg} tone="clay" className="text-[10.5px]">
                      #{tg}
                    </PillBadge>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: DMU Contacts */}
          {tab === "dmu" && (
            <div className="space-y-3">
              {detail.dmuContacts.length === 0 ? (
                <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-6 text-center text-[12.5px] text-[var(--ink-muted)]">
                  暂未归档决策人，可在 04 关键词拓客或 05 展会名片补齐 DMU 联系人。
                </div>
              ) : (
                detail.dmuContacts.map((dmu) => (
                  <div
                    key={dmu.id}
                    className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <UserCheck className="h-4 w-4 text-[var(--cobalt-600)]" />
                          <span className="text-[14px] font-bold text-[var(--ink-primary)]">
                            {dmu.fullName}
                          </span>
                          <PillBadge tone="cobalt" className="text-[10px]">
                            {dmu.discoveryLevel === "expo_card"
                              ? "展会名片直拨 · 信任 94+"
                              : dmu.discoveryLevel}
                          </PillBadge>
                        </div>
                        <div className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
                          {dmu.title} {dmu.department ? `· ${dmu.department}` : ""}
                        </div>
                      </div>
                      <ConfidenceGateBadge score={dmu.confidenceScore} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] bg-[var(--surface-stage)] px-3 py-2 text-[12px]">
                      <div className="flex flex-wrap items-center gap-3">
                        {dmu.email && (
                          <MaskedText value={dmu.email} kind="email" mono className="font-semibold" />
                        )}
                        {dmu.whatsapp && (
                          <MaskedText value={dmu.whatsapp} kind="phone" mono />
                        )}
                      </div>
                      {dmu.whatsapp && (
                        <a
                          href={buildWaMeUrl(
                            dmu.whatsapp,
                            `Hi ${dmu.fullName.split(" ")[0]}, following up from our previous discussion on 316L industrial valves...`
                          )}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded bg-[var(--sage-500)] px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-[var(--sage-600)]"
                        >
                          唤起 WhatsApp
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    {dmu.notes && (
                      <div className="text-[11.5px] text-[var(--ink-muted)]">备注：{dmu.notes}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 3: Evidence & Editable Booth Notes */}
          {tab === "evidence" && (
            <div className="space-y-4">
              {/* Editable Expo Booth Notes */}
              <div className="rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/35 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--clay-700)]">
                    <MessageSquare className="h-3.5 w-3.5" />
                    展会沟通备注与现场痛点（自动注入 A6 跟进信首段）
                  </span>
                  {detail.customProposalPdf && (
                    <PillBadge tone="sage" className="font-mono-code text-[10px]">
                      含 55s 定制 PDF
                    </PillBadge>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={boothNoteDraft}
                  onChange={(e) => setBoothNoteDraft(e.target.value)}
                  placeholder="补充展会面谈细节、交期痛点、认证要求或目标价区间…"
                  className="w-full rounded-[7px] border border-[var(--border-strong)] bg-white px-3 py-2 text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:outline-none"
                />
                <div className="flex justify-end">
                  <ActionButton
                    variant="primary"
                    size="sm"
                    disabled={saving}
                    onClick={() => void handleSaveBoothNotes()}
                  >
                    保存沟通备注至 expo/
                  </ActionButton>
                </div>
              </div>

              {/* Verbatim Evidence Cards */}
              <div className="space-y-2.5">
                <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">
                  多来源原文证据链（{detail.evidence.length} 条）
                </h4>
                {detail.evidence.length === 0 ? (
                  <div className="rounded-[8px] border border-[var(--border-hairline)] bg-white p-4 text-[12px] text-[var(--ink-muted)]">
                    当前档案尚无附加网页摘录，可在下次 A2/A4 运行时自动追加。
                  </div>
                ) : (
                  detail.evidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <PillBadge tone="cobalt" className="font-mono-code text-[10px]">
                            {ev.capturedByAgent}
                          </PillBadge>
                          <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                            {ev.title}
                          </span>
                        </div>
                        {ev.verifiedInCache && (
                          <PillBadge tone="sage" className="text-[10px]">
                            <ShieldCheck className="h-3 w-3" />
                            实证已核验
                          </PillBadge>
                        )}
                      </div>
                      <p className="rounded bg-[var(--surface-stage)] p-2.5 text-[12px] text-[var(--ink-secondary)] leading-relaxed">
                        “{ev.excerpt}”
                      </p>
                      {ev.sourceUrl && (
                        <a
                          href={ev.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--cobalt-600)] hover:underline"
                        >
                          {ev.sourceUrl}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 4: Radar Snapshots & Outreach Timeline */}
          {tab === "timeline" && (
            <div className="space-y-4">
              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">
                    A5 大客户雷达异动快照
                  </h4>
                  <PillBadge tone={detail.inRadarWatchlist ? "fig" : "neutral"}>
                    {detail.inRadarWatchlist ? "已在 Watchlist 巡检" : "未加入监控雷达"}
                  </PillBadge>
                </div>
                {detail.radarSnapshots.length === 0 ? (
                  <p className="text-[12px] text-[var(--ink-muted)]">
                    暂无异动快照。点击底部「加入监控雷达」后，A5 将每 24 小时无噪巡检其 /news 与 /products 动态。
                  </p>
                ) : (
                  detail.radarSnapshots.map((rs) => (
                    <div
                      key={rs.id}
                      className="rounded-[7px] border border-[var(--fig-border)] bg-[var(--fig-tint)]/45 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                          {rs.summary}
                        </span>
                        <PillBadge tone="crimson" className="text-[10px]">
                          红标商机
                        </PillBadge>
                      </div>
                      <pre className="whitespace-pre-wrap rounded bg-white/80 p-2 font-mono-code text-[11px] text-[var(--ink-secondary)]">
                        {rs.diffExcerpt}
                      </pre>
                    </div>
                  ))
                )}
              </div>

              <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[13px] font-bold text-[var(--ink-primary)]">
                    A6 触达发信与回信时间轴
                  </h4>
                  <PillBadge tone={detail.pushedToOutreach ? "clay" : "neutral"}>
                    {detail.outreachStatus === "replied_circuit_broken"
                      ? "已回信熔断"
                      : detail.pushedToOutreach
                      ? "已进入 08 触达队列"
                      : "尚未触达"}
                  </PillBadge>
                </div>
                {detail.outreachMessages.length === 0 ? (
                  <p className="text-[12px] text-[var(--ink-muted)]">
                    暂无历史外发记录。点击底部「推入 08 触达」将由 A6 全夹读取并起草去 AI 腔首信。
                  </p>
                ) : (
                  detail.outreachMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="font-bold text-[var(--ink-primary)]">{msg.stepLabel}</span>
                        <PillBadge tone="sage" className="text-[10px]">
                          {msg.status}
                        </PillBadge>
                      </div>
                      <div className="text-[12px] font-semibold text-[var(--cobalt-700)]">
                        {msg.subject}
                      </div>
                      <p className="text-[11.5px] text-[var(--ink-secondary)]">{msg.preview}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 5: Local Folder Explorer */}
          {tab === "files" && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-5 rounded-[9px] border border-[var(--border-hairline)] bg-white p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink-primary)] pb-1 border-b border-[var(--border-hairline)]">
                  <FolderOpen className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                  data/companies/{detail.rootDomain}/
                </div>
                <ul className="space-y-1">
                  {detail.files.map((f) => (
                    <li key={f}>
                      <button
                        type="button"
                        onClick={() => setSelectedFile(f)}
                        className={cn(
                          "w-full flex items-center gap-1.5 rounded-[5px] px-2 py-1.5 text-left font-mono-code text-[11px] transition-colors cursor-pointer",
                          selectedFile === f
                            ? "bg-[var(--cobalt-tint)] text-[var(--cobalt-700)] font-bold"
                            : "text-[var(--ink-secondary)] hover:bg-[var(--surface-stage)]"
                        )}
                      >
                        <FileText className="h-3 w-3 shrink-0" />
                        <span className="truncate">{f}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="sm:col-span-7 rounded-[9px] border border-[var(--border-hairline)] bg-[#1c1b1a] p-3.5 text-[#f2f0e8]">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10 font-mono-code text-[11px] text-[#b8b3a4]">
                  <span>{selectedFile}</span>
                  <span>fs_read 实时直读</span>
                </div>
                <pre className="whitespace-pre-wrap break-all font-mono-code text-[11px] leading-relaxed max-h-[340px] overflow-y-auto">
                  {previewFileContent(selectedFile)}
                </pre>
              </div>
            </div>
          )}

          {/* TAB 6: Manual Grade Override & ICP Feedback Loop */}
          {tab === "feedback" && (
            <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white p-4 space-y-4">
              <div className="space-y-1">
                <h4 className="text-[13.5px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 text-[var(--amber-600)]" />
                  人工改级与纠偏反哺 ICP（写入 data/icp/feedback-rules.json）
                </h4>
                <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
                  按 VDGS9D6Q 第 2.3 节规范：业务员在 360° 抽屉中手动改级或标记误放后，系统立即沉淀结构化规则反哺后续 A2 甄别与 CSV 清洗，越用越准。
                </p>
              </div>

              <div className="space-y-2">
                <span className="text-[12px] font-semibold text-[var(--ink-secondary)]">
                  手动调整客户评级
                </span>
                <div className="grid grid-cols-4 gap-2">
                  {(["A", "B", "C", "D"] as AccountGrade[]).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGradeDraft(g)}
                      className={cn(
                        "rounded-[7px] border py-2 font-mono-code text-[13px] font-bold cursor-pointer",
                        gradeDraft === g
                          ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white"
                          : "border-[var(--border-strong)] bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                      )}
                    >
                      {g} 级
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[12px] font-semibold text-[var(--ink-secondary)]">
                  纠偏理由（将归纳为后续 A2 过滤/加权补丁）
                </span>
                <textarea
                  rows={3}
                  value={feedbackReason}
                  onChange={(e) => setFeedbackReason(e.target.value)}
                  placeholder="例如：该客户虽有工厂页但核心为欧洲高端贴牌品牌商，应保留为 A 级；或：实际为纯贸易中介应标为误放…"
                  className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-2 text-[12.5px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <ActionButton
                  variant="danger"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleApplyGradeOrFeedback(true)}
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  标记误放（非目标买家）并反哺 ICP
                </ActionButton>
                <ActionButton
                  variant="cobalt"
                  size="md"
                  disabled={saving}
                  onClick={() => void handleApplyGradeOrFeedback(false)}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  保存改级并沉淀规则
                </ActionButton>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-white px-5 py-3">
          <ActionButton variant="secondary" size="sm" onClick={handleExportJson}>
            <Download className="h-3.5 w-3.5" />
            导出 360° JSON
          </ActionButton>
          <div className="flex items-center gap-2">
            <ActionButton
              variant={detail.inRadarWatchlist ? "secondary" : "cobalt"}
              size="sm"
              onClick={() => {
                onAddRadar(detail.rootDomain);
                setDetail({ ...detail, inRadarWatchlist: true });
              }}
            >
              <Radar className="h-3.5 w-3.5" />
              {detail.inRadarWatchlist ? "已在 09 监控雷达" : "加入 09 监控雷达"}
            </ActionButton>
            <ActionButton
              variant="primary"
              size="sm"
              onClick={() => {
                onPushOutreach(detail.rootDomain);
                setDetail({ ...detail, pushedToOutreach: true });
              }}
            >
              <Send className="h-3.5 w-3.5" />
              {detail.pushedToOutreach ? "已入 08 触达队列" : "推入 08 触达审核台"}
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}
