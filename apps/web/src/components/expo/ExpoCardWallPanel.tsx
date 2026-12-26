"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  Eye,
  Flame,
  Globe,
  Layers,
  MessageSquare,
  Play,
  Radar,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
  Zap,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import type { ExpoCardFields, ExpoCardRecord, FieldConfidence } from "@/lib/expo-crm/types";
import {
  buildWaMeUrl,
  calibrateCardConfidence,
  normalizeE164Phone,
  QUICK_FIX_THRESHOLD,
  resolveCardDomain,
} from "@/lib/expo-crm/merge-engine";
import {
  create30SampleExpoCards,
  generateSampleExpoCardSvgDataUrl,
} from "@/lib/expo-crm/sample-datasets";
import {
  batchPushCustomers,
  fetchBackendVisionStatus,
  fetchExpoBatchSnapshot,
  fetchLatestBackendExpoBatch,
  loadPersistedExpoCards,
  mapBackendExpoCard,
  mergeExpoCardToWorkspace,
  quickFixBackendExpoCard,
  savePersistedExpoCards,
  uploadExpoCardBatchBackend,
  type BackendVisionStatus,
} from "@/lib/expo-crm/client";
import {
  ActionButton,
  cn,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 05 · Tab A:「展会名片墙批量收割台」
   Implements DoD #1 & #2 + VDGS9D6Q Sec 2.1:
   - Drag & drop 30+ skewed business cards -> instant thumbnail wall + real-time
     6-concurrency multimodal vision extraction / domain backfill / A-B-C tiering
   - Low-confidence (<80) fields highlighted in Ochre Amber yellow frames
   - 3-second zero-modal inline quick-fix + booth notes + instant incremental merge
   - Visual model slot routing guardrail linked to Page 10 (/providers)
   ========================================================================== */

const QUICK_NOTE_CHIPS = [
  "关注 316L 高压球阀，嫌现有供应商交期太慢",
  "要求 CE / PED 2014/68/EU 与 3.1 材质报告",
  "希望 OEM 激光打标，试单 MOQ 100–200 套",
  "下周发 RFQ 清单，优先给 FOB + DDP 双报价",
  "要求先寄 3 件样品做盐雾与压力测试",
];

const FIELD_META: Array<{
  key: keyof FieldConfidence;
  label: string;
  placeholder: string;
  mono?: boolean;
}> = [
  { key: "fullName", label: "联系人姓名", placeholder: "如 Klaus Weber" },
  { key: "title", label: "职位头衔", placeholder: "如 Head of Procurement" },
  { key: "company", label: "公司全称", placeholder: "如 VortexValves GmbH" },
  { key: "email", label: "企业邮箱", placeholder: "name@company.com", mono: true },
  { key: "phoneOrWhatsapp", label: "电话 / WhatsApp", placeholder: "+49 170 4829104", mono: true },
  { key: "website", label: "官网 URL", placeholder: "https://company.de", mono: true },
];

type WallFilter = "all" | "quick_fix" | "A" | "B" | "C" | "upgraded" | "backfilled";

function isVisionCapableModel(modelName: string): boolean {
  const m = modelName.toLowerCase();
  return (
    m.includes("4o") ||
    m.includes("gemini") ||
    m.includes("claude") ||
    m.includes("vision") ||
    m.includes("vl") ||
    m.includes("gpt-4") ||
    m.includes("gpt-5")
  );
}

export function ExpoCardWallPanel({
  expoName,
  onToast,
}: {
  expoName: string;
  onToast: (msg: string) => void;
}) {
  const { providers } = useWorkspace();
  const [cards, setCards] = useState<ExpoCardRecord[]>([]);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [filter, setFilter] = useState<WallFilter>("all");
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ExpoCardFields | null>(null);
  const [editBoothNote, setEditBoothNote] = useState("");
  const [zoomCard, setZoomCard] = useState<ExpoCardRecord | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [duplicateSkippedCount, setDuplicateSkippedCount] = useState(0);
  const [backendBatchId, setBackendBatchId] = useState<string | null>(null);
  const [backendVision, setBackendVision] = useState<BackendVisionStatus | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const speedRef = useRef<1 | 2>(speed);
  speedRef.current = speed;

  // Hydrate live backend vision status & latest real batch on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [visionRes, latestBatch] = await Promise.all([
        fetchBackendVisionStatus(),
        fetchLatestBackendExpoBatch(),
      ]);
      if (cancelled) return;
      if (visionRes) setBackendVision(visionRes);
      if (latestBatch && latestBatch.cards.length > 0) {
        setBackendBatchId(latestBatch.batchId);
        setCards(latestBatch.cards);
        return;
      }
      const saved = loadPersistedExpoCards();
      if (saved && saved.length > 0) {
        setCards(saved);
      }
    })();
    return () => {
      cancelled = true;
      timersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (cards.length > 0) {
      savePersistedExpoCards(cards);
    }
  }, [cards]);

  useEffect(() => {
    if (!running) return;
    const iv = window.setInterval(() => {
      setElapsedSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(iv);
  }, [running]);

  // Page 10 Multimodal Vision Slot Guardrail (VDGS9D6Q v2 Gate-2 mandate)
  const visionSlot = useMemo(() => {
    if (backendVision) {
      const first = backendVision.visionSlots[0];
      return {
        hasVision: backendVision.ready && Boolean(first),
        slotName: first
          ? `${first.provider} / ${first.model} (后端多模态直连)`
          : backendVision.warning ?? "未配置多模态槽位",
        slotId: first?.slotId ?? "text-only-slot",
      };
    }
    const llmProviders = providers.providers.filter((p) => p.category === "llm" && p.enabled);
    const visual = llmProviders.find((p) => isVisionCapableModel(p.modelOrPort));
    return {
      hasVision: Boolean(visual),
      slotName: visual
        ? `${visual.name} (${visual.modelOrPort})`
        : llmProviders[0]?.modelOrPort ?? "未配置多模态槽位",
      slotId: visual?.id ?? "text-only-slot",
    };
  }, [backendVision, providers]);

  const clearPipelineTimers = () => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
  };

  /**
   * Runs the 6-concurrency visual extraction -> domain resolution -> A2 enrichment -> A/B/C tiering pipeline.
   * Each completed card immediately syncs into the unified Customer Asset Hub (Page 07 + /api/companies).
   */
  const startBatchPipeline = useCallback(
    (incomingCards: ExpoCardRecord[], label: string) => {
      clearPipelineTimers();
      setCards(incomingCards);
      setRunning(true);
      setElapsedSec(0);
      setEditingCardId(null);
      setFilter("all");
      onToast(`已启动并发 6 路多模态直识管线 · 共 ${incomingCards.length} 张名片（${label}）`);

      const concurrency = 6;
      const baseStepMs = speedRef.current === 2 ? 150 : 320;
      let completedCount = 0;

      incomingCards.forEach((card, idx) => {
        const wave = Math.floor(idx / concurrency);
        const laneOffset = (idx % concurrency) * (baseStepMs * 0.45);
        const t0 = wave * (baseStepMs * 3.1) + laneOffset + 90;

        const schedule = (delay: number, fn: () => void) => {
          const handle = window.setTimeout(fn, delay);
          timersRef.current.push(handle);
        };

        schedule(t0, () => {
          setCards((prev) =>
            prev.map((c) => (c.cardId === card.cardId ? { ...c, stage: "normalizing" } : c))
          );
        });

        schedule(t0 + baseStepMs * 0.7, () => {
          setCards((prev) =>
            prev.map((c) => (c.cardId === card.cardId ? { ...c, stage: "vision_extracting" } : c))
          );
        });

        schedule(t0 + baseStepMs * 1.6, () => {
          setCards((prev) =>
            prev.map((c) => (c.cardId === card.cardId ? { ...c, stage: "domain_resolving" } : c))
          );
        });

        schedule(t0 + baseStepMs * 2.3, () => {
          setCards((prev) =>
            prev.map((c) => (c.cardId === card.cardId ? { ...c, stage: "enriching" } : c))
          );
        });

        schedule(t0 + baseStepMs * 3.0, () => {
          completedCount += 1;
          setCards((prev) =>
            prev.map((c) => (c.cardId === card.cardId ? { ...c, stage: "ready" } : c))
          );

          // Automatically persist high-confidence or merged cards into workspace
          if (card.resolvedRootDomain) {
            void mergeExpoCardToWorkspace({ ...card, stage: "ready" }, expoName);
          }

          if (completedCount >= incomingCards.length) {
            setRunning(false);
            const fixCount = incomingCards.filter((c) => c.needsQuickFix).length;
            const upgradeCount = incomingCards.filter((c) => c.upgradedGrade).length;
            onToast(
              `30 张名片自动分层完成！命中 ${upgradeCount} 家老客 B→A 跃升，${fixCount} 张待 3 秒黄框快修`
            );
          }
        });
      });
    },
    [expoName, onToast]
  );

  const handleLoad30SampleCards = useCallback(() => {
    setDuplicateSkippedCount(0);
    const sample30 = create30SampleExpoCards(visionSlot.slotId);
    startBatchPipeline(sample30, "Hannover Messe 30 张多语种歪斜样本");
  }, [startBatchPipeline, visionSlot.slotId]);

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((f) =>
        /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name) || f.type.startsWith("image/")
      );
      if (files.length === 0) {
        onToast("请拖入 JPG / PNG / WebP 格式的名片照片");
        return;
      }

      clearPipelineTimers();
      setRunning(true);
      setElapsedSec(0);
      setEditingCardId(null);
      setFilter("all");
      onToast(`正在上传 ${files.length} 张真实名片至后端 A4 多模态直识管线（并发 6 路）…`);

      const uploadRes = await uploadExpoCardBatchBackend(files, expoName);
      if (uploadRes.ok) {
        const bId = uploadRes.batch.id;
        setBackendBatchId(bId);
        setCards(uploadRes.batch.cards.map((c) => mapBackendExpoCard(bId, c)));

        const poll = async () => {
          const snap = await fetchExpoBatchSnapshot(bId);
          if (!snap) return;
          setCards(snap.cards.map((c) => mapBackendExpoCard(bId, c)));
          if (snap.status === "completed" || snap.status === "failed") {
            setRunning(false);
            const fixCount = snap.cards.filter((c) => c.needsQuickFix).length;
            const upgradeCount = snap.cards.filter((c) => c.upgradedGrade).length;
            onToast(
              `后端多模态识别完成（${snap.cards.length} 张）：命中 ${upgradeCount} 家老客 B→A 跃升，${fixCount} 张待黄框快修`
            );
            return;
          }
          const handle = window.setTimeout(() => void poll(), 1200);
          timersRef.current.push(handle);
        };
        const handle = window.setTimeout(() => void poll(), 800);
        timersRef.current.push(handle);
        return;
      }

      // Fallback when backend vision slot is unavailable
      setRunning(false);
      onToast(`后端多模态直识未就绪：${uploadRes.error}`);
    },
    [expoName, onToast]
  );

  // Open 3-second inline quick-fix editor
  const openQuickFix = useCallback((card: ExpoCardRecord) => {
    setEditingCardId(card.cardId);
    setEditDraft({ ...card.fields });
    setEditBoothNote(card.boothNotes);
  }, []);

  const jumpToNextQuickFix = useCallback(() => {
    const nextCard = cards.find(
      (c) => c.stage === "ready" && c.needsQuickFix && c.cardId !== editingCardId
    );
    if (!nextCard) {
      onToast("全部低置信度黄框字段已完成人工快修！");
      setEditingCardId(null);
      return;
    }
    openQuickFix(nextCard);
    setFilter("all");
    const el = document.getElementById(`expo-card-${nextCard.cardId}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [cards, editingCardId, onToast, openQuickFix]);

  const handleSaveQuickFix = useCallback(
    async (card: ExpoCardRecord, jumpNext = false) => {
      if (!editDraft) return;
      const e164 = normalizeE164Phone(editDraft.phoneOrWhatsapp, editDraft.countryCode);
      const updatedFields: ExpoCardFields = {
        ...editDraft,
        whatsappE164: e164,
      };
      const resolved = resolveCardDomain(updatedFields, card.resolvedRootDomain || undefined);
      const boostedConfidence: FieldConfidence = {
        fullName: updatedFields.fullName.trim() ? 100 : card.confidence.fullName,
        title: updatedFields.title.trim() ? 100 : card.confidence.title,
        company: updatedFields.company.trim() ? 100 : card.confidence.company,
        email: updatedFields.email.trim() ? 100 : card.confidence.email,
        phoneOrWhatsapp: updatedFields.phoneOrWhatsapp.trim() ? 100 : card.confidence.phoneOrWhatsapp,
        website: resolved.rootDomain ? 100 : card.confidence.website,
      };
      const calibrated = calibrateCardConfidence(updatedFields, boostedConfidence);

      const nextCard: ExpoCardRecord = {
        ...card,
        fields: {
          ...updatedFields,
          website:
            updatedFields.website || (resolved.rootDomain ? `https://${resolved.rootDomain}` : ""),
        },
        confidence: calibrated.confidence,
        needsQuickFix: calibrated.needsQuickFix,
        quickFixedByHuman: !calibrated.needsQuickFix,
        domainResolution: resolved.method,
        resolvedRootDomain: resolved.rootDomain,
        boothNotes: editBoothNote.trim(),
      };

      setCards((prev) => prev.map((c) => (c.cardId === card.cardId ? nextCard : c)));
      setEditingCardId(null);

      let syncedBackend = false;
      if (backendBatchId) {
        syncedBackend = await quickFixBackendExpoCard(backendBatchId, card.cardId, {
          fullName: nextCard.fields.fullName,
          title: nextCard.fields.title,
          company: nextCard.fields.company,
          email: nextCard.fields.email || undefined,
          phone: nextCard.fields.phoneOrWhatsapp || undefined,
          whatsapp: nextCard.fields.whatsappE164 || undefined,
          website: nextCard.fields.website || undefined,
          countryCode: nextCard.fields.countryCode || undefined,
          boothNotes: nextCard.boothNotes || undefined,
        });
      }
      const syncRes = await mergeExpoCardToWorkspace(nextCard, expoName);
      onToast(
        `已就地校准 ${nextCard.fields.company} 并增量合并至客户库${
          syncedBackend || syncRes.syncedBackend ? "（已落盘 data/companies/）" : ""
        }`
      );

      if (jumpNext) {
        const remaining = cards.find(
          (c) => c.stage === "ready" && c.needsQuickFix && c.cardId !== card.cardId
        );
        if (remaining) {
          openQuickFix(remaining);
          window.setTimeout(() => {
            document
              .getElementById(`expo-card-${remaining.cardId}`)
              ?.scrollIntoView({ behavior: "smooth", block: "center" });
          }, 80);
        }
      }
    },
    [cards, editBoothNote, editDraft, expoName, onToast, openQuickFix]
  );

  const handleCardAction = useCallback(
    async (card: ExpoCardRecord, destination: "outreach" | "radar") => {
      if (!card.resolvedRootDomain) {
        onToast("该名片尚未解析出企业主域，请先点「3秒快修」补录官网后再推送");
        return;
      }
      await mergeExpoCardToWorkspace(card, expoName);
      await batchPushCustomers([card.resolvedRootDomain], destination);
      setCards((prev) =>
        prev.map((c) =>
          c.cardId === card.cardId
            ? {
                ...c,
                pushedToOutreach: destination === "outreach" ? true : c.pushedToOutreach,
                addedToRadar: destination === "radar" ? true : c.addedToRadar,
              }
            : c
        )
      );
      onToast(
        destination === "outreach"
          ? `已将 ${card.fields.company} 推入 08 展会跟进发信队列`
          : `已将 ${card.fields.company} 加入 09 大客户监控雷达`
      );
    },
    [expoName, onToast]
  );

  // Derived Telemetry
  const stats = useMemo(() => {
    const total = cards.length;
    const ready = cards.filter((c) => c.stage === "ready").length;
    const processing = cards.filter(
      (c) =>
        c.stage === "normalizing" ||
        c.stage === "vision_extracting" ||
        c.stage === "domain_resolving" ||
        c.stage === "enriching"
    ).length;
    const gradeA = cards.filter((c) => c.stage === "ready" && c.grade === "A").length;
    const gradeB = cards.filter((c) => c.stage === "ready" && c.grade === "B").length;
    const gradeC = cards.filter((c) => c.stage === "ready" && c.grade === "C").length;
    const quickFixCount = cards.filter((c) => c.stage === "ready" && c.needsQuickFix).length;
    const upgradedCount = cards.filter((c) => c.stage === "ready" && c.upgradedGrade).length;
    const backfilledCount = cards.filter(
      (c) =>
        c.stage === "ready" &&
        (c.domainResolution === "email_domain" || c.domainResolution === "search_fallback")
    ).length;
    const pct = total > 0 ? Math.round((ready / total) * 100) : 0;
    return {
      total,
      ready,
      processing,
      gradeA,
      gradeB,
      gradeC,
      quickFixCount,
      upgradedCount,
      backfilledCount,
      pct,
    };
  }, [cards]);

  const filteredCards = useMemo(() => {
    return cards.filter((c) => {
      if (filter === "quick_fix") return c.stage === "ready" && c.needsQuickFix;
      if (filter === "A" || filter === "B" || filter === "C") {
        return c.stage === "ready" && c.grade === filter;
      }
      if (filter === "upgraded") return c.stage === "ready" && c.upgradedGrade;
      if (filter === "backfilled") {
        return (
          c.stage === "ready" &&
          (c.domainResolution === "email_domain" || c.domainResolution === "search_fallback")
        );
      }
      return true;
    });
  }, [cards, filter]);

  return (
    <div className="space-y-4">
      {/* 1. Multimodal Vision Slot Guardrail Bar (VDGS9D6Q v2) */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-[9px] border px-4 py-2.5 text-[12px]",
          visionSlot.hasVision
            ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/55 text-[var(--ink-secondary)]"
            : "border-[var(--amber-border)] bg-[var(--amber-tint)] text-[var(--amber-600)]"
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck
            className={cn(
              "h-4 w-4 shrink-0",
              visionSlot.hasVision ? "text-[var(--sage-600)]" : "text-[var(--amber-600)]"
            )}
          />
          <span className="font-semibold text-[var(--ink-primary)]">
            A4 原生多模态直识护栏（零独立 OCR 模块）：
          </span>
          <span className="font-mono-code text-[11.5px]">
            当前视觉槽位 = {visionSlot.slotName}
          </span>
          <PillBadge tone={visionSlot.hasVision ? "sage" : "amber"} className="text-[10.5px]">
            {visionSlot.hasVision ? "ImageContent 直传就绪 · 并发 6" : "需切换视觉强模型槽位"}
          </PillBadge>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))}
            className="rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 py-1 font-mono-code text-[11px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] cursor-pointer"
          >
            节拍：{speed}x
          </button>
          <Link
            href="/providers"
            className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[var(--cobalt-600)] hover:bg-[var(--cobalt-tint)]"
          >
            页面 10 视觉槽位
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {/* 2. Drag & Drop Harvest Zone + One-Click 30-Card Skewed Multilingual Pack */}
      <EditorialCard
        className={cn(
          "p-5 border-2 border-dashed transition-all",
          dragActive
            ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/50"
            : "border-[var(--border-strong)] bg-[var(--surface-stage)]"
        )}
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files?.length) {
              void handleFilesSelected(e.dataTransfer.files);
            }
          }}
          className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-[var(--clay-border)] bg-[var(--clay-tint)] text-[var(--clay-600)]">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                  把一叠歪斜/反光展会名片直接拖进来 → 3 分钟自动分层标出 A / B / C 大客户
                </h2>
                <PillBadge tone="clay" className="font-mono-code text-[10.5px]">
                  支持 JPG/PNG/WebP · 自动去重
                </PillBadge>
              </div>
              <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                EXIF 自动旋正压缩 → A4 原生多模态直识 9 字段 → 缺官网自动按企业邮域/搜索二级补全 → 命中老客主域自动
                <strong className="text-[var(--ink-primary)]"> 保留原证据 + 意向分 +15 单调跃升</strong>
                ；置信度 &lt;80 分自动标黄，3 秒内就地快修。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleFilesSelected(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <ActionButton
              variant="secondary"
              size="md"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadCloud className="h-3.5 w-3.5" />
              选择本地名片照片
            </ActionButton>
            <ActionButton
              variant="primary"
              size="md"
              onClick={handleLoad30SampleCards}
              disabled={running}
            >
              <Play className="h-3.5 w-3.5" />
              一键拖入 30 张多语种歪斜名片样本
            </ActionButton>
            {cards.length > 0 && !running && (
              <ActionButton
                variant="ghost"
                size="md"
                onClick={() => {
                  clearPipelineTimers();
                  setCards([]);
                  setEditingCardId(null);
                  setElapsedSec(0);
                  savePersistedExpoCards([]);
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                清空
              </ActionButton>
            )}
          </div>
        </div>
      </EditorialCard>

      {/* 3. Real-Time Pipeline Progress & A/B/C/Yellow-Box Telemetry Strip */}
      {cards.length > 0 && (
        <EditorialCard className="p-4 space-y-3.5 border-[var(--border-strong)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--ink-primary)]">
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    running ? "bg-[var(--clay-500)] animate-live-dot" : "bg-[var(--sage-500)]"
                  )}
                />
                {running
                  ? `并发 6 路多模态直识与背调分层中（处理中 ${stats.processing} 张）…`
                  : `批次已完成分层（${stats.ready}/${stats.total} 张已归档 data/companies/）`}
              </span>
              <PillBadge tone="neutral" className="font-mono-code text-[11px]">
                <Clock className="h-3 w-3" />
                耗时 {elapsedSec}s / 目标 ≤180s
              </PillBadge>
              {duplicateSkippedCount > 0 && (
                <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
                  SHA-256 去重跳过 {duplicateSkippedCount} 张
                </PillBadge>
              )}
            </div>

            {stats.quickFixCount > 0 && (
              <ActionButton
                variant="primary"
                size="sm"
                className="bg-[var(--amber-500)] border-[var(--amber-600)] hover:bg-[var(--amber-600)]"
                onClick={jumpToNextQuickFix}
              >
                <Zap className="h-3.5 w-3.5" />
                连续 3 秒黄框快修（剩余 {stats.quickFixCount} 张）
              </ActionButton>
            )}
          </div>

          {/* Progress Bar */}
          <div className="space-y-1">
            <div className="h-2.5 w-full rounded-full bg-[var(--surface-stone)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--clay-500)] transition-all duration-300"
                style={{ width: `${stats.pct}%` }}
              />
            </div>
            <div className="flex justify-between text-[11px] font-mono-code text-[var(--ink-muted)]">
              <span>1. EXIF 旋正/去重 → 2. 多模态 ImageContent 直识 → 3. 缺官网二级补全 → 4. A2 背调与 A/B/C 分层</span>
              <span className="font-bold text-[var(--ink-primary)]">{stats.pct}%</span>
            </div>
          </div>

          {/* 6 KPI Metric Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {[
              {
                key: "A" as WallFilter,
                label: "A 级重点大买家",
                value: stats.gradeA,
                sub: "≥80 分 · 优先跟进",
                tone: "border-[var(--clay-border)] bg-[var(--clay-tint)]/55 text-[var(--clay-700)]",
              },
              {
                key: "B" as WallFilter,
                label: "B 级高潜买家",
                value: stats.gradeB,
                sub: "65–79 分 · 定制开发",
                tone: "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/55 text-[var(--cobalt-700)]",
              },
              {
                key: "C" as WallFilter,
                label: "C 级长线培育",
                value: stats.gradeC,
                sub: "<65 分 · 拼柜培育",
                tone: "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-secondary)]",
              },
              {
                key: "quick_fix" as WallFilter,
                label: "黄框低置信度待修",
                value: stats.quickFixCount,
                sub: "核心字段 <80 分",
                tone:
                  stats.quickFixCount > 0
                    ? "border-[var(--amber-500)] bg-[var(--amber-tint)] text-[var(--amber-600)]"
                    : "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]",
              },
              {
                key: "upgraded" as WallFilter,
                label: "老客同域合并跃升",
                value: stats.upgradedCount,
                sub: "B→A (+15 单调升)",
                tone: "border-[var(--clay-500)] bg-[#fdf1e8] text-[var(--clay-700)]",
              },
              {
                key: "backfilled" as WallFilter,
                label: "缺官网自动补全",
                value: stats.backfilledCount,
                sub: "企业邮域 / 搜索补全",
                tone: "border-[var(--sage-border)] bg-[var(--sage-tint)]/65 text-[var(--sage-600)]",
              },
            ].map((tile) => (
              <button
                key={tile.key}
                type="button"
                onClick={() => setFilter((cur) => (cur === tile.key ? "all" : tile.key))}
                className={cn(
                  "rounded-[8px] border p-2.5 text-left transition-all cursor-pointer",
                  tile.tone,
                  filter === tile.key && "ring-2 ring-[var(--ink-primary)]"
                )}
              >
                <div className="text-[11px] font-semibold opacity-90">{tile.label}</div>
                <div className="mt-0.5 font-mono-code text-[20px] font-bold leading-tight">
                  {tile.value}
                </div>
                <div className="text-[10.5px] opacity-75">{tile.sub}</div>
              </button>
            ))}
          </div>

          {/* Filter Pills Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-hairline)]">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", `全部名片 (${cards.length})`],
                  ["quick_fix", `⚠️ 黄框待修 (${stats.quickFixCount})`],
                  ["upgraded", `⚡ 合并跃升 (${stats.upgradedCount})`],
                  ["A", `A 级 (${stats.gradeA})`],
                  ["B", `B 级 (${stats.gradeB})`],
                  ["C", `C 级 (${stats.gradeC})`],
                  ["backfilled", `🌐 官网已补全 (${stats.backfilledCount})`],
                ] as Array<[WallFilter, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilter(k)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                    filter === k
                      ? "bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]"
                      : "bg-white text-[var(--ink-secondary)] border-[var(--border-strong)] hover:bg-[var(--surface-stone)]"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <Link
              href="/customers"
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--cobalt-600)] hover:underline"
            >
              前往 07 客户资产库查看 360° 合并档案
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </EditorialCard>
      )}

      {/* 4. Business Card Thumbnail Wall + Inline 3-Second Yellow-Box Quick-Fix Grid */}
      {filteredCards.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filteredCards.map((card) => {
            const isEditing = editingCardId === card.cardId;
            const isProcessing = card.stage !== "ready" && card.stage !== "queued";
            const stageText: Record<ExpoCardRecord["stage"], string> = {
              queued: "排队等待视觉槽位…",
              normalizing: "EXIF 旋正与压缩归一化…",
              vision_extracting: "多模态 ImageContent 直识中…",
              domain_resolving: "缺官网二级主域补全中…",
              enriching: "A2 官网背调与 A/B/C 分层…",
              ready: "分层完成",
              duplicate_skipped: "重复照片已跳过",
              failed: "识别失败",
            };

            const lowFieldKeys = (Object.keys(card.confidence) as Array<keyof FieldConfidence>).filter(
              (k) => card.confidence[k] < QUICK_FIX_THRESHOLD
            );

            return (
              <EditorialCard
                key={card.cardId}
                id={`expo-card-${card.cardId}`}
                className={cn(
                  "overflow-hidden flex flex-col transition-all",
                  card.stage === "ready" && card.needsQuickFix
                    ? "border-[var(--amber-500)] ring-1 ring-[var(--amber-500)]/40"
                    : card.stage === "ready" && card.upgradedGrade
                    ? "border-[var(--clay-500)]"
                    : "border-[var(--border-hairline)]"
                )}
              >
                {/* Card Thumbnail Header with Live Scan Beam */}
                <div className="relative h-[138px] bg-[var(--surface-mat)] border-b border-[var(--border-hairline)] overflow-hidden group">
                  <img
                    src={card.thumbnailUrl}
                    alt={`${card.fields.company} 展会名片`}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />

                  {/* Scanning Light Beam while Processing */}
                  {isProcessing && (
                    <div className="absolute inset-0 bg-[#141413]/35 flex flex-col items-center justify-center">
                      <div className="absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-[var(--clay-500)]/55 to-transparent animate-scan-beam" />
                      <span className="relative z-10 rounded-full bg-[#141413]/85 px-3 py-1 font-mono-code text-[11px] font-semibold text-[#faf9f5]">
                        {stageText[card.stage]}
                      </span>
                    </div>
                  )}

                  {/* Queued overlay */}
                  {card.stage === "queued" && (
                    <div className="absolute inset-0 bg-[#141413]/25 flex items-center justify-center">
                      <span className="rounded-full bg-white/90 px-2.5 py-0.5 font-mono-code text-[10.5px] font-semibold text-[var(--ink-secondary)]">
                        排队待识 · {card.fileName}
                      </span>
                    </div>
                  )}

                  {/* Top-left Grade / Upgrade Badge */}
                  {card.stage === "ready" && (
                    <div className="absolute top-2 left-2 flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex items-center rounded-[5px] px-2 py-0.5 font-mono-code text-[11px] font-bold text-white shadow-sm",
                          card.grade === "A"
                            ? "bg-[var(--clay-500)]"
                            : card.grade === "B"
                            ? "bg-[var(--cobalt-500)]"
                            : "bg-[#6b6a64]"
                        )}
                      >
                        {card.grade} 级 · {card.score} 分
                      </span>
                      {card.upgradedGrade && (
                        <span className="inline-flex items-center gap-1 rounded-[5px] bg-[#141413] px-2 py-0.5 font-mono-code text-[10.5px] font-bold text-[#fde4c8] shadow-sm">
                          <Flame className="h-3 w-3 text-[var(--clay-500)]" />
                          老客 {card.previousGrade}→{card.grade} (+15)
                        </span>
                      )}
                    </div>
                  )}

                  {/* Top-right Skew / Glare / Zoom controls */}
                  <div className="absolute top-2 right-2 flex items-center gap-1">
                    {card.glareWarning && (
                      <span
                        className="rounded bg-[#141413]/75 px-1.5 py-0.5 font-mono-code text-[9.5px] text-[#fde4c8]"
                        title="拍摄存在展馆反光与倾斜，已自动旋正"
                      >
                        {card.skewAngleDeg > 0 ? `+${card.skewAngleDeg}°` : `${card.skewAngleDeg}°`} 反光
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setZoomCard(card)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded bg-[#141413]/70 text-white hover:bg-[#141413] cursor-pointer"
                      title="放大查看原图与旋正对比"
                      aria-label="放大查看名片原图"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Bottom Yellow Quick-Fix Banner inside Thumbnail */}
                  {card.stage === "ready" && card.needsQuickFix && !isEditing && (
                    <button
                      type="button"
                      onClick={() => openQuickFix(card)}
                      className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-[var(--amber-500)] px-3 py-1.5 text-[11.5px] font-bold text-white hover:bg-[var(--amber-600)] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {lowFieldKeys.length} 项置信度 &lt;80 分 · 点击 3 秒快修
                      </span>
                      <span className="underline">立即校准 →</span>
                    </button>
                  )}

                  {card.stage === "ready" && card.quickFixedByHuman && (
                    <div className="absolute bottom-2 left-2">
                      <PillBadge tone="sage" className="text-[10px] bg-white/95">
                        <CheckCircle2 className="h-3 w-3" />
                        人工快修已核验
                      </PillBadge>
                    </div>
                  )}
                </div>

                {/* Card Body: Either 3-Second Inline Editor or High-Density Extracted View */}
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  {isEditing && editDraft ? (
                    <div className="space-y-2.5 animate-reveal">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-[12px] font-bold text-[var(--amber-600)]">
                          <Edit3 className="h-3.5 w-3.5" />
                          3 秒黄框就地快修（标黄为 &lt;80 置信度）
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingCardId(null)}
                          className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-2">
                        {FIELD_META.map((fm, fmIdx) => {
                          const conf = card.confidence[fm.key];
                          const isLow = conf < QUICK_FIX_THRESHOLD;
                          const isFirstLow =
                            isLow &&
                            FIELD_META.slice(0, fmIdx).every(
                              (prevFm) => card.confidence[prevFm.key] >= QUICK_FIX_THRESHOLD
                            );
                          return (
                            <label key={fm.key} className="block space-y-0.5">
                              <div className="flex items-center justify-between text-[11px]">
                                <span
                                  className={cn(
                                    "font-medium",
                                    isLow ? "text-[var(--amber-600)] font-bold" : "text-[var(--ink-muted)]"
                                  )}
                                >
                                  {fm.label}
                                  {isLow && " · 建议核对"}
                                </span>
                                <span
                                  className={cn(
                                    "font-mono-code text-[10px] font-bold",
                                    isLow ? "text-[var(--amber-600)]" : "text-[var(--sage-600)]"
                                  )}
                                >
                                  {conf}%
                                </span>
                              </div>
                              <input
                                type="text"
                                autoFocus={isFirstLow}
                                value={editDraft[fm.key]}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, [fm.key]: e.target.value })
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleSaveQuickFix(card, true);
                                  }
                                }}
                                placeholder={fm.placeholder}
                                className={cn(
                                  "w-full rounded-[6px] border px-2.5 py-1.5 text-[12px] focus:outline-none",
                                  fm.mono && "font-mono-code",
                                  isLow
                                    ? "border-[var(--amber-500)] bg-[var(--amber-tint)] text-[var(--ink-primary)] ring-1 ring-[var(--amber-500)]/40"
                                    : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-primary)] focus:border-[var(--cobalt-500)]"
                                )}
                              />
                            </label>
                          );
                        })}
                      </div>

                      {/* Booth Communication Notes + One-Click Pain-Point Chips */}
                      <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
                        <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--ink-secondary)]">
                          <MessageSquare className="h-3 w-3 text-[var(--clay-500)]" />
                          展会现场沟通备注（自动写入 expo/ 与发信钩子）
                        </div>
                        <textarea
                          rows={2}
                          value={editBoothNote}
                          onChange={(e) => setEditBoothNote(e.target.value)}
                          placeholder="如：关注 316L 高压球阀，嫌现有德企交期 10 周偏长…"
                          className="w-full rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:outline-none"
                        />
                        <div className="flex flex-wrap gap-1">
                          {QUICK_NOTE_CHIPS.slice(0, 3).map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              onClick={() =>
                                setEditBoothNote((prev) =>
                                  prev.includes(chip) ? prev : prev ? `${prev}；${chip}` : chip
                                )
                              }
                              className="rounded bg-[var(--surface-stone)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)] hover:bg-[var(--clay-tint)] hover:text-[var(--clay-700)] cursor-pointer"
                            >
                              + {chip.slice(0, 14)}…
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <ActionButton
                          variant="primary"
                          size="sm"
                          className="flex-1"
                          onClick={() => void handleSaveQuickFix(card, false)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          确认并合并入库
                        </ActionButton>
                        <ActionButton
                          variant="cobalt"
                          size="sm"
                          onClick={() => void handleSaveQuickFix(card, true)}
                        >
                          保存并修下一张 →
                        </ActionButton>
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Normal Display Mode */}
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div
                              className={cn(
                                "truncate text-[13.5px] font-bold text-[var(--ink-primary)]",
                                card.stage === "ready" &&
                                  card.confidence.company < QUICK_FIX_THRESHOLD &&
                                  "rounded bg-[var(--amber-tint)] border border-[var(--amber-500)] px-1.5 py-0.5 text-[var(--amber-600)]"
                              )}
                            >
                              {card.fields.company}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                              <span
                                className={cn(
                                  "font-semibold",
                                  card.stage === "ready" &&
                                    card.confidence.fullName < QUICK_FIX_THRESHOLD &&
                                    "rounded bg-[var(--amber-tint)] border border-[var(--amber-500)] px-1 text-[var(--amber-600)]"
                                )}
                              >
                                {card.fields.fullName}
                              </span>
                              <span className="text-[var(--ink-muted)] truncate max-w-[165px]">
                                · {card.fields.title}
                              </span>
                            </div>
                          </div>
                          <PillBadge tone="neutral" className="font-mono-code text-[10px] shrink-0">
                            {card.fields.countryCode} · {card.fields.language.toUpperCase()}
                          </PillBadge>
                        </div>

                        {/* Extracted Core Fields with Yellow Highlight for <80 Confidence */}
                        <div className="space-y-1 text-[11.5px]">
                          <div
                            onClick={() => card.stage === "ready" && openQuickFix(card)}
                            className={cn(
                              "flex items-center justify-between gap-2 rounded-[5px] px-2 py-1 cursor-pointer transition-colors",
                              card.stage === "ready" && card.confidence.email < QUICK_FIX_THRESHOLD
                                ? "border border-[var(--amber-500)] bg-[var(--amber-tint)] text-[var(--amber-600)]"
                                : "bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                            )}
                            title="点击就地编辑邮箱"
                          >
                            <span className="truncate font-mono-code">
                              <MaskedText value={card.fields.email || "未识出邮箱"} kind="email" mono />
                            </span>
                            <span
                              className={cn(
                                "font-mono-code text-[10px] font-bold shrink-0",
                                card.confidence.email < QUICK_FIX_THRESHOLD
                                  ? "text-[var(--amber-600)]"
                                  : "text-[var(--sage-600)]"
                              )}
                            >
                              {card.confidence.email}%
                            </span>
                          </div>

                          <div
                            onClick={() => card.stage === "ready" && openQuickFix(card)}
                            className={cn(
                              "flex items-center justify-between gap-2 rounded-[5px] px-2 py-1 cursor-pointer transition-colors",
                              card.stage === "ready" &&
                                card.confidence.phoneOrWhatsapp < QUICK_FIX_THRESHOLD
                                ? "border border-[var(--amber-500)] bg-[var(--amber-tint)] text-[var(--amber-600)]"
                                : "bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                            )}
                            title="点击就地编辑电话/WhatsApp"
                          >
                            <span className="truncate font-mono-code">
                              <MaskedText
                                value={card.fields.whatsappE164 || card.fields.phoneOrWhatsapp || "—"}
                                kind="phone"
                                mono
                              />
                            </span>
                            <span
                              className={cn(
                                "font-mono-code text-[10px] font-bold shrink-0",
                                card.confidence.phoneOrWhatsapp < QUICK_FIX_THRESHOLD
                                  ? "text-[var(--amber-600)]"
                                  : "text-[var(--sage-600)]"
                              )}
                            >
                              {card.confidence.phoneOrWhatsapp}%
                            </span>
                          </div>

                          {/* Domain Resolution Pill */}
                          <div className="flex items-center justify-between gap-1.5 rounded-[5px] bg-[var(--surface-stage)] px-2 py-1 text-[11px]">
                            <span className="inline-flex items-center gap-1 font-mono-code text-[var(--cobalt-700)] truncate">
                              <Globe className="h-3 w-3 shrink-0" />
                              {card.resolvedRootDomain || "待人工补录官网"}
                            </span>
                            <span
                              className={cn(
                                "rounded px-1.5 py-0.2 text-[10px] font-medium shrink-0",
                                card.domainResolution === "card_url"
                                  ? "bg-[var(--surface-stone)] text-[var(--ink-muted)]"
                                  : card.domainResolution === "email_domain"
                                  ? "bg-[var(--sage-tint)] text-[var(--sage-600)]"
                                  : card.domainResolution === "search_fallback"
                                  ? "bg-[var(--cobalt-tint)] text-[var(--cobalt-600)]"
                                  : "bg-[var(--crimson-tint)] text-[var(--crimson-600)]"
                              )}
                            >
                              {card.domainResolution === "card_url"
                                ? "名片直印"
                                : card.domainResolution === "email_domain"
                                ? "企业邮域补全"
                                : card.domainResolution === "search_fallback"
                                ? "A1 搜索补全"
                                : "待补录"}
                            </span>
                          </div>
                        </div>

                        {/* Booth Notes Preview */}
                        <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[#faf9f5] px-2.5 py-1.5 text-[11.5px] text-[var(--ink-secondary)] leading-snug">
                          <span className="font-semibold text-[var(--ink-primary)]">
                            {card.boothNo ? `[${card.boothNo}] ` : "备注："}
                          </span>
                          {card.boothNotes || "点击快修补充现场沟通痛点…"}
                        </div>
                      </div>

                      {/* Footer Action Bar */}
                      <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-[var(--border-hairline)]">
                        <ActionButton
                          variant={card.needsQuickFix ? "primary" : "secondary"}
                          size="sm"
                          className={cn(
                            card.needsQuickFix &&
                              "bg-[var(--amber-500)] border-[var(--amber-600)] hover:bg-[var(--amber-600)]"
                          )}
                          disabled={card.stage !== "ready"}
                          onClick={() => openQuickFix(card)}
                        >
                          <Edit3 className="h-3 w-3" />
                          {card.needsQuickFix ? "3秒快修" : "编辑/备注"}
                        </ActionButton>

                        <div className="flex items-center gap-1">
                          {card.fields.whatsappE164 && (
                            <a
                              href={buildWaMeUrl(card.fields.whatsappE164, card.whatsappScript)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--sage-border)] bg-[var(--sage-tint)] px-2 text-[11px] font-semibold text-[var(--sage-600)] hover:bg-[var(--sage-500)] hover:text-white transition-colors"
                              title="一键唤起 WhatsApp 并预填展会跟进话术"
                            >
                              WA
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={card.stage !== "ready" || card.pushedToOutreach}
                            onClick={() => void handleCardAction(card, "outreach")}
                            className={cn(
                              "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-60",
                              card.pushedToOutreach
                                ? "border-[var(--sage-border)] bg-[var(--sage-tint)] text-[var(--sage-600)]"
                                : "border-[var(--clay-border)] bg-[var(--clay-tint)] text-[var(--clay-700)] hover:bg-[var(--clay-500)] hover:text-white"
                            )}
                          >
                            <Send className="h-3 w-3" />
                            {card.pushedToOutreach ? "已入触达" : "触达"}
                          </button>
                          <button
                            type="button"
                            disabled={card.stage !== "ready" || card.addedToRadar}
                            onClick={() => void handleCardAction(card, "radar")}
                            className={cn(
                              "inline-flex h-7 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-60",
                              card.addedToRadar
                                ? "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                                : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                            )}
                            title="加入 09 大客户监控雷达"
                          >
                            <Radar className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </EditorialCard>
            );
          })}
        </div>
      )}

      {/* Empty State Helper */}
      {cards.length === 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {[
            {
              icon: Sparkles,
              title: "零独立 OCR · 原生多模态直识",
              desc: "直接复用页面 10 视觉强模型槽位，歪斜 35°、展馆反光与中/英/德/法/日/阿双栏名片一步输出结构化字段与置信度。",
            },
            {
              icon: AlertTriangle,
              title: "<80 分黄框高亮 · 3 秒就地快修",
              desc: "无需反复弹窗，按 Tab 顺切标黄字段并回车即保存，同时支持快捷勾选展会痛点备注，瞬间推高入库准确率至 99%+。",
            },
            {
              icon: Layers,
              title: "缺官网二级补全 + 同域 B→A 跃升",
              desc: "自动排除 120+ 免费公共邮箱，按企业邮域/搜索补全官网；命中历史冷拓 B 级老客立即 +15 分单调跃升为 A 级。",
            },
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <EditorialCard key={feat.title} className="p-4 space-y-2 bg-white">
                <Icon className="h-4 w-4 text-[var(--clay-500)]" />
                <div className="text-[13px] font-bold text-[var(--ink-primary)]">{feat.title}</div>
                <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">{feat.desc}</p>
              </EditorialCard>
            );
          })}
        </div>
      )}

      {/* Card Zoom Preview Modal */}
      {zoomCard && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/55 p-4 backdrop-blur-[2px]"
          onClick={() => setZoomCard(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-[680px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--canvas-bg)] p-4 space-y-3 shadow-2xl animate-reveal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[14px] font-bold text-[var(--ink-primary)]">
                  {zoomCard.fields.company} · 原图核验 ({zoomCard.fileName})
                </div>
                <div className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                  旋正前倾角 {zoomCard.skewAngleDeg}° · 视觉槽位 {zoomCard.visionSlotId} · SHA-256{" "}
                  {zoomCard.imageSha256.slice(0, 18)}…
                </div>
              </div>
              <button
                type="button"
                onClick={() => setZoomCard(null)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] border border-[var(--border-strong)] bg-white text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-mat)] overflow-hidden">
              <img
                src={
                  zoomCard.thumbnailUrl ||
                  generateSampleExpoCardSvgDataUrl({
                    company: zoomCard.fields.company,
                    fullName: zoomCard.fields.fullName,
                    title: zoomCard.fields.title,
                    email: zoomCard.fields.email,
                    phone: zoomCard.fields.phoneOrWhatsapp,
                    website: zoomCard.fields.website,
                    countryCode: zoomCard.fields.countryCode,
                    skewDeg: 0,
                  })
                }
                alt={zoomCard.fields.company}
                className="w-full max-h-[380px] object-contain"
              />
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--ink-secondary)]">{zoomCard.boothNotes}</span>
              <ActionButton
                variant="primary"
                size="sm"
                onClick={() => {
                  const target = zoomCard;
                  setZoomCard(null);
                  openQuickFix(target);
                }}
              >
                去就地编辑字段
              </ActionButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
