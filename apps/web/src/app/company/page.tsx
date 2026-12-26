"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BookOpen,
  Building2,
  CheckCircle2,
  Cpu,
  Eye,
  FileCheck2,
  FileText,
  FileUp,
  Globe,
  Layers,
  Loader2,
  Mail,
  Package,
  Save,
  Sparkles,
  Star,
  Trash2,
  UploadCloud,
  UserCheck,
  X,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { useDemoMask } from "@/contexts/demo-mask-context";
import { runCatalogExtraction, uploadPdfAsset } from "@/lib/ui/api-client";
import type { PdfAsset, SupplierProfile } from "@/lib/ui/types";
import {
  ActionButton,
  cn,
  EditorialCard,
  MaskedText,
  PillBadge,
  ScoreRing,
  TagEditor,
} from "@/components/ui/primitives";

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const INCOTERM_OPTIONS = ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"];

export default function CompanyProfilePage() {
  const { supplier, updateSupplier, supplierDiagnostics, saving } = useWorkspace();
  const { masked } = useDemoMask();

  const [draft, setDraft] = useState<SupplierProfile>(supplier);
  const [syncedAt, setSyncedAt] = useState(supplier.updatedAt);

  // Sync draft when hydration finishes
  React.useEffect(() => {
    if (supplier.updatedAt !== syncedAt) {
      setDraft(supplier);
      setSyncedAt(supplier.updatedAt);
    }
  }, [supplier, syncedAt]);

  // Drag & Drop + Extraction state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const shelfInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [websiteInput, setWebsiteInput] = useState(draft.websiteUrl || "https://huafa-valves.com");
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState(0);
  const [extractStage, setExtractStage] = useState("");
  const [flashedField, setFlashedField] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<PdfAsset | null>(null);
  const [newAssetLang, setNewAssetLang] = useState<PdfAsset["language"]>("EN");

  const patchDraft = (partial: Partial<SupplierProfile>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  };

  const handleSave = async () => {
    await updateSupplier(draft, true);
  };

  const triggerExtraction = async (input: { file?: File; websiteUrl?: string }) => {
    setExtracting(true);
    setExtractProgress(8);
    setExtractStage("正在启动 Pi Agent 文档建档子循环…");
    try {
      let uploadedAsset: PdfAsset | null = null;
      if (input.file) {
        const up = await uploadPdfAsset(input.file, {
          language: newAssetLang,
          assetType: "catalog",
          skuTags: draft.coreCategories.slice(0, 2),
        });
        uploadedAsset = up.asset;
      }
      const { patch } = await runCatalogExtraction(input, (stage, pct, fieldKey) => {
        setExtractStage(stage);
        setExtractProgress(pct);
        if (fieldKey) {
          setFlashedField(fieldKey);
          setTimeout(() => setFlashedField((cur) => (cur === fieldKey ? null : cur)), 1400);
        }
      });

      const merged: SupplierProfile = {
        ...draft,
        ...patch,
        assets: uploadedAsset ? [uploadedAsset, ...draft.assets] : draft.assets,
        fieldProvenance: {
          ...(draft.fieldProvenance || {}),
          ...(patch.fieldProvenance || {}),
        },
      };
      setDraft(merged);
      await updateSupplier(merged, true);
    } finally {
      setTimeout(() => {
        setExtracting(false);
      }, 450);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void triggerExtraction({ file });
    }
  };

  const handleShelfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const { asset } = await uploadPdfAsset(file, {
      language: newAssetLang,
      assetType: "catalog",
      skuTags: ["New Upload", "PDF Catalog"],
    });
    const next = { ...draft, assets: [asset, ...draft.assets] };
    setDraft(next);
    await updateSupplier(next, true);
    e.target.value = "";
  };

  const toggleCert = (id: string) => {
    const nextCerts = draft.certifications.map((c) =>
      c.id === id ? { ...c, verified: !c.verified } : c
    );
    patchDraft({ certifications: nextCerts });
  };

  const setDefaultAsset = (id: string) => {
    const nextAssets = draft.assets.map((a) => ({ ...a, isDefaultPitch: a.id === id }));
    patchDraft({ assets: nextAssets });
  };

  const removeAsset = (id: string) => {
    patchDraft({ assets: draft.assets.filter((a) => a.id !== id) });
  };

  return (
    <div className="space-y-5 animate-reveal">
      {/* ================= TOP HERO: GLASSMORPHIC CATALOG DRAG-AND-DROP ZONE ================= */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={cn(
          "relative overflow-hidden rounded-[12px] border transition-all p-5",
          dragging
            ? "border-[var(--clay-500)] bg-[var(--clay-tint)]"
            : "border-[var(--border-strong)] bg-[var(--surface-card)]"
        )}
      >
        {/* Scanning light beam while extracting */}
        {extracting && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-[var(--clay-500)]/20 via-[var(--clay-500)]/8 to-transparent animate-scan-beam" />
        )}

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div
              className={cn(
                "flex h-12 w-12 shrink-0 items-center justify-center rounded-[10px] border transition-colors",
                extracting
                  ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-600)]"
                  : "border-[var(--border-strong)] bg-[var(--surface-stone)] text-[var(--ink-primary)]"
              )}
            >
              {extracting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <UploadCloud className="h-5 w-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15.5px] font-bold tracking-[-0.015em] text-[var(--ink-primary)]">
                  拖入工厂英文画册 PDF / 报价单 Excel，30 秒流式回填我方画像
                </h2>
                <PillBadge tone="clay">Pi Agent 建档循环</PillBadge>
                <PillBadge tone="neutral" className="font-mono-code">
                  → data/company/
                </PillBadge>
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--ink-muted)]">
                自动抽取产能、316L/CNC 工艺参数、HS 编码与 CE/ISO 认证编号（每项标注原文页码溯源），原件自动入架 PDF 武器书架。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xlsx,.xls,.csv,.docx"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void triggerExtraction({ file });
                e.target.value = "";
              }}
            />
            <div className="flex items-center rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] pl-2.5 pr-1 py-1">
              <Globe className="h-3.5 w-3.5 text-[var(--ink-muted)] mr-1.5" />
              <input
                type="url"
                value={websiteInput}
                onChange={(e) => setWebsiteInput(e.target.value)}
                placeholder="或粘贴我方官网 URL"
                className="w-44 bg-transparent font-mono-code text-[12px] text-[var(--ink-primary)] focus:outline-none"
              />
              <ActionButton
                variant="secondary"
                size="sm"
                disabled={extracting || !websiteInput.trim()}
                onClick={() => void triggerExtraction({ websiteUrl: websiteInput })}
              >
                抓取官网建档
              </ActionButton>
            </div>
            <ActionButton
              variant="primary"
              size="md"
              disabled={extracting}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp className="h-3.5 w-3.5" />
              {extracting ? "AI 正在解析文档…" : "选择画册 PDF 一键建档"}
            </ActionButton>
          </div>
        </div>

        {/* Live streaming progress bar */}
        {(extracting || extractProgress === 100) && (
          <div className="mt-4 rounded-[8px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/65 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--clay-700)]">
                <Sparkles className="h-3.5 w-3.5" />
                {extractStage}
              </span>
              <span className="font-mono-code font-bold text-[var(--clay-600)]">
                {extractProgress}%
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/80">
              <div
                className="h-full rounded-full bg-[var(--clay-500)] transition-all duration-300"
                style={{ width: `${extractProgress}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* ================= MAIN 12-COL SPLIT: LEFT BENTO GRID + RIGHT AI DIAGNOSTIC ================= */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left 8.5 -> 8 cols on xl, 9 cols on 2xl */}
        <div className="xl:col-span-8 2xl:col-span-9 space-y-4">
          {/* Row 1: Card 1 (Factory & Capacity) + Card 2 (Categories & Craft) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 1. 工厂与产能 */}
            <EditorialCard
              id="sec-factory"
              highlight={flashedField === "monthlyCapacity"}
              className="p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--clay-tint)] text-[var(--clay-600)]">
                    <Building2 className="h-3.5 w-3.5" />
                  </span>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    1. 工厂与产能硬实力
                  </h3>
                </div>
                {draft.fieldProvenance?.monthlyCapacity && (
                  <PillBadge tone="clay" className="font-mono-code text-[10.5px]">
                    p.{draft.fieldProvenance.monthlyCapacity.page} 溯源
                  </PillBadge>
                )}
              </div>

              {/* Entity Type Segmented Selector */}
              <div className="grid grid-cols-3 gap-1.5 rounded-[7px] bg-[var(--surface-stone)] p-1">
                {[
                  { id: "oem_factory", label: "源头实力工厂" },
                  { id: "industry_trade", label: "工贸一体" },
                  { id: "brand_manufacturer", label: "自主品牌厂" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      patchDraft({ entityType: opt.id as SupplierProfile["entityType"] })
                    }
                    className={cn(
                      "rounded-[5px] py-1.5 text-[12px] font-medium transition-all cursor-pointer",
                      draft.entityType === opt.id
                        ? "bg-[var(--surface-card)] text-[var(--ink-primary)] font-semibold border border-[var(--border-strong)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="col-span-2">
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    企业全称（中文 / 英文抬头）
                  </label>
                  <input
                    type="text"
                    value={draft.companyName}
                    onChange={(e) => patchDraft({ companyName: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draft.companyNameEn}
                    onChange={(e) => patchDraft({ companyNameEn: e.target.value })}
                    className="mt-1.5 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12px] text-[var(--ink-secondary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    成立年份 / 产线数
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      value={draft.foundedYear}
                      onChange={(e) => patchDraft({ foundedYear: Number(e.target.value) })}
                      className="w-1/2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                    />
                    <input
                      type="number"
                      value={draft.productionLines}
                      onChange={(e) => patchDraft({ productionLines: Number(e.target.value) })}
                      className="w-1/2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    厂房面积 (㎡)
                  </label>
                  <input
                    type="number"
                    value={draft.factoryAreaSqm}
                    onChange={(e) => patchDraft({ factoryAreaSqm: Number(e.target.value) })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    月产能背书 &amp; 产业带
                  </label>
                  <input
                    type="text"
                    value={draft.monthlyCapacity}
                    onChange={(e) => patchDraft({ monthlyCapacity: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draft.industryBelt}
                    onChange={(e) => patchDraft({ industryBelt: e.target.value })}
                    className="mt-1.5 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            </EditorialCard>

            {/* 2. 品类与工艺 */}
            <EditorialCard
              id="sec-specs"
              highlight={flashedField === "materialsAndSpecs"}
              className="p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--cobalt-tint)] text-[var(--cobalt-600)]">
                    <Cpu className="h-3.5 w-3.5" />
                  </span>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    2. 核心品类、材质工况与 HS 码
                  </h3>
                </div>
                {draft.fieldProvenance?.materialsAndSpecs && (
                  <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                    p.{draft.fieldProvenance.materialsAndSpecs.page} 溯源
                  </PillBadge>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    核心出口品类（供 A2 对照买家官网找可替代 SKU）
                  </label>
                  <TagEditor
                    tags={draft.coreCategories}
                    onChange={(coreCategories) => patchDraft({ coreCategories })}
                    placeholder="添加品类，回车确认…"
                    tone="clay"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    材质 / 公差 / 防护工况参数
                  </label>
                  <TagEditor
                    tags={draft.materialsAndSpecs}
                    onChange={(materialsAndSpecs) => patchDraft({ materialsAndSpecs })}
                    placeholder="如 AISI 316L、CNC ±0.01mm、IP68…"
                    tone="neutral"
                    mono
                  />
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                      6–8 位 HS 编码
                    </label>
                    <TagEditor
                      tags={draft.hsCodes}
                      onChange={(hsCodes) => patchDraft({ hsCodes })}
                      placeholder="如 8481.80"
                      tone="cobalt"
                      mono
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                      优势主推型号（展会 55s PDF 直引）
                    </label>
                    <TagEditor
                      tags={draft.flagshipModels}
                      onChange={(flagshipModels) => patchDraft({ flagshipModels })}
                      placeholder="型号编号…"
                      tone="neutral"
                      mono
                    />
                  </div>
                </div>
              </div>
            </EditorialCard>
          </div>

          {/* Row 2: Card 3 (Trade Flexibility) + Card 6 (Sender Persona) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 3. 贸易与柔性 */}
            <EditorialCard id="sec-trade" className="p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--sage-tint)] text-[var(--sage-600)]">
                    <Package className="h-3.5 w-3.5" />
                  </span>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    3. 贸易模式、起订量与交期柔性
                  </h3>
                </div>
                <div className="flex gap-1">
                  {(["OEM", "ODM", "OBM"] as const).map((mode) => {
                    const active = draft.tradeModes.includes(mode);
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() =>
                          patchDraft({
                            tradeModes: active
                              ? draft.tradeModes.filter((m) => m !== mode)
                              : [...draft.tradeModes, mode],
                          })
                        }
                        className={cn(
                          "rounded-[5px] border px-2 py-0.5 font-mono-code text-[11px] font-semibold cursor-pointer",
                          active
                            ? "border-[var(--sage-500)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)]"
                        )}
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    最小起订量（MOQ）
                  </label>
                  <input
                    type="text"
                    value={draft.moq}
                    onChange={(e) => patchDraft({ moq: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    最小订单额（MOV）
                  </label>
                  <input
                    type="text"
                    value={draft.mov}
                    onChange={(e) => patchDraft({ mov: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    打样周期（天）
                  </label>
                  <input
                    type="number"
                    value={draft.sampleLeadTimeDays}
                    onChange={(e) => patchDraft({ sampleLeadTimeDays: Number(e.target.value) })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    大货交期（天）
                  </label>
                  <input
                    type="number"
                    value={draft.bulkLeadTimeDays}
                    onChange={(e) => patchDraft({ bulkLeadTimeDays: Number(e.target.value) })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1.5">
                  支持贸易条款（Incoterms 2020 — 自动与 S0-B 买家条款校验兼容）
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {INCOTERM_OPTIONS.map((term) => {
                    const selected = draft.supportedIncoterms.includes(term);
                    return (
                      <button
                        key={term}
                        type="button"
                        onClick={() =>
                          patchDraft({
                            supportedIncoterms: selected
                              ? draft.supportedIncoterms.filter((t) => t !== term)
                              : [...draft.supportedIncoterms, term],
                          })
                        }
                        className={cn(
                          "rounded-[5px] border px-2.5 py-1 font-mono-code text-[11.5px] font-semibold cursor-pointer transition-colors",
                          selected
                            ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:bg-[var(--surface-stone)]"
                        )}
                      >
                        {term}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                  海外仓 / 本地备货优势
                </label>
                <input
                  type="text"
                  value={draft.overseasWarehouse}
                  onChange={(e) => patchDraft({ overseasWarehouse: e.target.value })}
                  className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                />
              </div>
            </EditorialCard>

            {/* 6. 外发人设与名片 */}
            <EditorialCard id="sec-persona" className="p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--surface-stone)] text-[var(--ink-primary)]">
                    <UserCheck className="h-3.5 w-3.5" />
                  </span>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    6. 外发人设与 PDF 尾页名片
                  </h3>
                </div>
                <PillBadge tone={masked ? "amber" : "neutral"}>
                  {masked ? "已脱敏遮罩" : "自动注入邮件/WA"}
                </PillBadge>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    发件人英文名
                  </label>
                  <input
                    type="text"
                    value={draft.senderNameEn}
                    onChange={(e) => patchDraft({ senderNameEn: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    英文头衔
                  </label>
                  <input
                    type="text"
                    value={draft.senderTitleEn}
                    onChange={(e) => patchDraft({ senderTitleEn: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    发件企业邮箱
                  </label>
                  {masked ? (
                    <div className="flex h-[34px] items-center rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-tint)] px-2.5 text-[12.5px]">
                      <MaskedText value={draft.senderEmail} kind="email" mono />
                    </div>
                  ) : (
                    <input
                      type="email"
                      value={draft.senderEmail}
                      onChange={(e) => patchDraft({ senderEmail: e.target.value })}
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                    />
                  )}
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                    业务员 WhatsApp
                  </label>
                  {masked ? (
                    <div className="flex h-[34px] items-center rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-tint)] px-2.5 text-[12.5px]">
                      <MaskedText value={draft.senderWhatsapp} kind="phone" mono />
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={draft.senderWhatsapp}
                      onChange={(e) => patchDraft({ senderWhatsapp: e.target.value })}
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1.5">
                  开发信沟通人设风格（消除 AI 模板腔）
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: "engineering_consultant", label: "工程技术顾问", sub: "谈公差/材质/工况" },
                    { id: "founder_direct", label: "工厂老板直谈", sub: "谈交期/产能/合作" },
                    { id: "supply_chain_partner", label: "供应链专家", sub: "谈双源/DDP/成本" },
                  ].map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() =>
                        patchDraft({
                          communicationStyle: style.id as SupplierProfile["communicationStyle"],
                        })
                      }
                      className={cn(
                        "rounded-[7px] border p-2 text-left transition-all cursor-pointer",
                        draft.communicationStyle === style.id
                          ? "border-[var(--clay-500)] bg-[var(--clay-tint)]"
                          : "border-[var(--border-hairline)] bg-[var(--surface-stage)] hover:bg-[var(--surface-stone)]"
                      )}
                    >
                      <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                        {style.label}
                      </div>
                      <div className="text-[10.5px] text-[var(--ink-muted)]">{style.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/60 px-3 py-2 flex items-center justify-between text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                  <Mail className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                  <span>
                    落款预览：<strong>{draft.senderNameEn}</strong> · {draft.senderTitleEn}
                  </span>
                </span>
                <MaskedText value={draft.senderEmail} kind="email" mono className="text-[11px]" />
              </div>
            </EditorialCard>
          </div>

          {/* Row 3: Card 4 (Certification & Factory Audit Badge Wall) */}
          <EditorialCard
            id="sec-certs"
            highlight={flashedField === "certifications"}
            className="p-4 space-y-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--sage-tint)] text-[var(--sage-600)]">
                  <Award className="h-3.5 w-3.5" />
                </span>
                <div>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    4. 出口认证与验厂实体徽章墙
                  </h3>
                </div>
              </div>
              <span className="text-[12px] text-[var(--ink-muted)]">
                点击点亮已持证徽章（已点亮{" "}
                <strong className="font-mono-code text-[var(--sage-600)]">
                  {draft.certifications.filter((c) => c.verified).length}
                </strong>{" "}
                / {draft.certifications.length}）
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {draft.certifications.map((cert) => (
                <button
                  key={cert.id}
                  type="button"
                  onClick={() => toggleCert(cert.id)}
                  className={cn(
                    "group flex flex-col justify-between rounded-[8px] border p-3 text-left transition-all cursor-pointer",
                    cert.verified
                      ? "border-[var(--sage-500)] bg-[var(--sage-tint)]/55"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] opacity-75 hover:opacity-100 hover:border-[var(--border-focus)]"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono-code text-[12.5px] font-bold text-[var(--ink-primary)]">
                      {cert.code}
                    </span>
                    <span
                      className={cn(
                        "inline-flex h-4.5 w-4.5 items-center justify-center rounded-full border",
                        cert.verified
                          ? "border-[var(--sage-600)] bg-[var(--sage-500)] text-white"
                          : "border-[var(--border-strong)] bg-white text-transparent"
                      )}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px]">
                    <span className="font-mono-code text-[var(--ink-muted)] truncate">
                      {cert.verified
                        ? cert.certNumber || "已验证持证"
                        : "点击点亮该认证"}
                    </span>
                    {cert.provenance?.page && (
                      <span className="font-mono-code text-[10px] text-[var(--clay-600)] shrink-0">
                        p.{cert.provenance.page}
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>

            <div className="pt-1">
              <label className="block text-[11.5px] font-medium text-[var(--ink-muted)] mb-1">
                标杆大客背书案例（脱敏写入破冰信与定制 PDF）
              </label>
              <TagEditor
                tags={draft.benchmarkCases}
                onChange={(benchmarkCases) => patchDraft({ benchmarkCases })}
                placeholder="输入海外行业合作背书，回车添加…"
                tone="sage"
              />
            </div>
          </EditorialCard>

          {/* Row 4: Card 5 (PDF Weaponry Shelf) */}
          <EditorialCard id="sec-assets" className="p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--clay-tint)] text-[var(--clay-600)]">
                  <BookOpen className="h-3.5 w-3.5" />
                </span>
                <div>
                  <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                    5. 可视化 PDF 武器书架
                  </h3>
                </div>
                <PillBadge tone="neutral" className="font-mono-code text-[10.5px]">
                  data/company/assets/
                </PillBadge>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={newAssetLang}
                  onChange={(e) => setNewAssetLang(e.target.value as PdfAsset["language"])}
                  aria-label="新上传 PDF 语种"
                  className="h-7 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 font-mono-code text-[11.5px] text-[var(--ink-secondary)]"
                >
                  <option value="EN">EN 英文</option>
                  <option value="DE">DE 德语</option>
                  <option value="FR">FR 法语</option>
                  <option value="ES">ES 西语</option>
                  <option value="MULTI">MULTI 多语</option>
                </select>
                <input
                  ref={shelfInputRef}
                  type="file"
                  accept=".pdf"
                  className="hidden"
                  onChange={handleShelfUpload}
                />
                <ActionButton
                  variant="secondary"
                  size="sm"
                  onClick={() => shelfInputRef.current?.click()}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  上传目录 PDF
                </ActionButton>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {draft.assets.map((asset) => (
                <div
                  key={asset.id}
                  className={cn(
                    "flex flex-col justify-between rounded-[9px] border p-3.5 transition-all",
                    asset.isDefaultPitch
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/35"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] hover:border-[var(--border-strong)]"
                  )}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] bg-white border border-[var(--border-strong)] text-[var(--clay-600)]">
                          <FileText className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div
                            className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]"
                            title={asset.filename}
                          >
                            {asset.filename}
                          </div>
                          <div className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                            {asset.pageCount} 页 · {formatBytes(asset.sizeBytes)}
                          </div>
                        </div>
                      </div>
                      <PillBadge tone="cobalt" className="font-mono-code text-[10px] shrink-0">
                        {asset.language}
                      </PillBadge>
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1">
                      {asset.skuTags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-white border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--ink-secondary)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border-hairline)] pt-2.5">
                    <button
                      type="button"
                      onClick={() => setDefaultAsset(asset.id)}
                      className={cn(
                        "inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer",
                        asset.isDefaultPitch
                          ? "text-[var(--clay-600)] font-semibold"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      )}
                    >
                      <Star
                        className={cn(
                          "h-3 w-3",
                          asset.isDefaultPitch && "fill-[var(--clay-500)] text-[var(--clay-500)]"
                        )}
                      />
                      {asset.isDefaultPitch ? "默认 Pitch 附件" : "设为默认"}
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPreviewAsset(asset)}
                        className="rounded p-1 text-[var(--ink-muted)] hover:bg-white hover:text-[var(--ink-primary)] cursor-pointer"
                        title="在线预览 PDF 摘要与挂载路径"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeAsset(asset.id)}
                        className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--crimson-tint)] hover:text-[var(--crimson-600)] cursor-pointer"
                        title="从书架移除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </EditorialCard>
        </div>

        {/* ================= RIGHT STICKY PANEL: AI HEALTH CHECK & COMPLETENESS GAUGE ================= */}
        <aside className="xl:col-span-4 2xl:col-span-3 space-y-4 xl:sticky xl:top-[72px]">
          <EditorialCard className="p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
                  S0-A 武器库就绪度
                </div>
                <h3 className="text-[15px] font-bold text-[var(--ink-primary)]">
                  AI 体检与完整度仪表盘
                </h3>
              </div>
              <ScoreRing score={supplierDiagnostics.score} accent="clay" size={84} />
            </div>

            <div className="space-y-2">
              {supplierDiagnostics.items.map((item) => (
                <a
                  key={item.id}
                  href={`#${item.anchorId}`}
                  className={cn(
                    "block rounded-[8px] border p-2.5 transition-colors",
                    item.severity === "good"
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/45 hover:bg-[var(--sage-tint)]"
                      : "border-[var(--amber-border)] bg-[var(--amber-tint)]/55 hover:bg-[var(--amber-tint)]"
                  )}
                >
                  <div className="flex items-start gap-2">
                    {item.severity === "good" ? (
                      <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sage-600)]" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--amber-600)]" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                        {item.title}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                        {item.impact}
                      </div>
                    </div>
                  </div>
                </a>
              ))}
            </div>

            <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
              <ActionButton
                variant="primary"
                size="lg"
                onClick={() => void handleSave()}
                disabled={saving}
                className="w-full"
              >
                <Save className="h-4 w-4" />
                {saving ? "正在写入 data/company/…" : "保存并落盘我方企业画像"}
              </ActionButton>
              <Link
                href="/icp"
                className="flex h-9 w-full items-center justify-center gap-1.5 rounded-[7px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)] text-[12.5px] font-semibold text-[var(--cobalt-700)] hover:bg-[var(--cobalt-500)] hover:text-white transition-colors"
              >
                下一步：配置 03 · 目标客群与 DMU
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </EditorialCard>

          {/* Downstream Agent fs_read Consumption Card */}
          <EditorialCard className="p-4 bg-[var(--surface-stone)]/60 space-y-2.5">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink-primary)]">
              <Layers className="h-3.5 w-3.5 text-[var(--clay-600)]" />
              下游 Pi Agent 自动消费链路
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              本页保存为纯 JSON + PDF 原件写入{" "}
              <code className="font-mono-code text-[11px] text-[var(--ink-primary)]">
                data/company/
              </code>
              ，以下子 Agent 将通过 <code className="font-mono-code">fs_read</code> 实时调用：
            </p>
            <ul className="space-y-1.5 text-[11.5px] text-[var(--ink-secondary)]">
              <li className="flex items-center justify-between rounded bg-white/80 px-2.5 py-1.5 border border-[var(--border-hairline)]">
                <span>A4 · 展会扫码 Agent</span>
                <span className="font-mono-code text-[10.5px] text-[var(--clay-600)]">55s 定制 PDF</span>
              </li>
              <li className="flex items-center justify-between rounded bg-white/80 px-2.5 py-1.5 border border-[var(--border-hairline)]">
                <span>A6 · 触达写信 Agent</span>
                <span className="font-mono-code text-[10.5px] text-[var(--cobalt-600)]">自动挂目录附件</span>
              </li>
              <li className="flex items-center justify-between rounded bg-white/80 px-2.5 py-1.5 border border-[var(--border-hairline)]">
                <span>A2 · 深潜甄别 Agent</span>
                <span className="font-mono-code text-[10.5px] text-[var(--sage-600)]">对撞 HS 与认证</span>
              </li>
            </ul>
          </EditorialCard>
        </aside>
      </div>

      {/* ================= PDF ASSET PREVIEW MODAL ================= */}
      {previewAsset && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]"
          onClick={() => setPreviewAsset(null)}
        >
          <div
            className="w-full max-w-2xl rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-5 space-y-4 animate-reveal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-[var(--clay-600)]" />
                  <h4 className="text-[14.5px] font-bold text-[var(--ink-primary)]">
                    {previewAsset.filename}
                  </h4>
                  <PillBadge tone="cobalt" className="font-mono-code">
                    {previewAsset.language}
                  </PillBadge>
                </div>
                <div className="mt-1 font-mono-code text-[11px] text-[var(--ink-muted)]">
                  存储路径：{previewAsset.storagePath} · {previewAsset.pageCount} 页 ·{" "}
                  {formatBytes(previewAsset.sizeBytes)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewAsset(null)}
                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] cursor-pointer"
                aria-label="关闭预览"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {previewAsset.previewUrl ? (
              <iframe
                src={previewAsset.previewUrl}
                title={previewAsset.filename}
                className="h-[420px] w-full rounded-[8px] border border-[var(--border-hairline)]"
              />
            ) : (
              <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/50 p-6 space-y-3">
                <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                  PDF 武器资产元数据与 Agent 挂载预览
                </div>
                <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                  该文件位于本地文件库{" "}
                  <code className="font-mono-code">{previewAsset.storagePath}</code>
                  （单份严格限制 ≤ 10MB 防止邮件拒收）。上传本地真实 PDF 文件后，此处将直接渲染浏览器原生 PDF 预览器。
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {previewAsset.skuTags.map((t) => (
                    <PillBadge key={t} tone="clay" className="font-mono-code">
                      {t}
                    </PillBadge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
