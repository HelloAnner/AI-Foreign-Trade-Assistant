"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertOctagon,
  ArrowRight,
  Ban,
  Calculator,
  Check,
  CheckCircle2,
  Clock,
  Crosshair,
  Globe2,
  Layers,
  Loader2,
  Plus,
  Save,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Wand2,
  Zap,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { INDUSTRY_TEMPLATES, TRADE_GLOSSARY } from "@/lib/ui/defaults";
import { runReverseIcpFromUrls } from "@/lib/ui/api-client";
import type { IcpProfile, ReverseIcpResult, ReverseIcpStep } from "@/lib/ui/types";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
  TagEditor,
  TermChip,
} from "@/components/ui/primitives";

const POSITIVE_CHANNELS = [
  "Brand Owner 品牌商",
  "Private Label / OEM·ODM 贴牌商",
  "Importer 进口商",
  "Regional Distributor 区域总代",
  "Wholesaler / Stockist 现货批发商",
  "Tier-1/2 配套厂",
  "EPC 工程总包",
  "Buying Office 采购办",
  "Chain Retailer 连锁商超",
  "FBA / DTC 跨境大卖",
];

const BLACKLIST_CHANNELS = [
  "同行 Factory",
  "纯倒手 Trading Co.",
  "货代 Forwarder",
  "B2C 散单小店",
];

const BLOCS = [
  "DACH 德语区",
  "EU-27",
  "UK",
  "USMCA 北美",
  "GCC 中东海湾",
  "LATAM 拉美",
  "ASEAN 东盟",
];

const TECH_SPECS = [
  "CAD / STEP 3D 图",
  "BOM 清单",
  "PPAP",
  "TDS / MSDS",
  "Tooling 客制开模",
];

const INCOTERMS = ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"];
const PAYMENTS = ["T/T 电汇", "L/C at Sight", "D/P", "O/A 30–90 天 / Sinosure", "VMI 寄售"];
const COMPLIANCE_OPTS = [
  "CE / PED 2014/68/EU",
  "ISO 9001:2015",
  "RoHS / REACH",
  "UKCA",
  "UL / ETL",
  "API 6D",
  "FDA / 3-A Sanitary",
  "IATF 16949",
  "BSCI / Sedex SMETA",
];
const ESG_OPTS = ["CBAM 欧盟碳边境税", "EUDR 零毁林法案", "FSC", "GRS"];
const BUYING_SIGNALS = [
  "Dual Sourcing / China+1",
  "公开 RFQ / RFP 招标",
  "提单 Consignee 活跃",
  "扩新 SKU 线",
  "在招 Sourcing 岗",
];

const SIMULATOR_SAMPLES = [
  {
    id: "vortex",
    name: "VortexValves GmbH",
    domain: "vortex-valves.de",
    role: "德国品牌商 · /impressum 已验真",
    dmuContact: "Klaus Weber · Head of Procurement",
    dmuConfidence: 94,
    scores: { categoryFit: 96, oemPotential: 92, volumeScale: 84, dmuReachability: 95 },
  },
  {
    id: "nordic",
    name: "NordicFlow AB",
    domain: "nordic-flow.se",
    role: "北欧区域总代 · 420+ 阀件 SKU",
    dmuContact: "Erik Lindqvist · Category Manager",
    dmuConfidence: 76,
    scores: { categoryFit: 88, oemPotential: 74, volumeScale: 90, dmuReachability: 78 },
  },
  {
    id: "smallshop",
    name: "Berlin Valve Service",
    domain: "valve-repair-berlin.de",
    role: "本地维保商 · 仅 info@ 邮箱",
    dmuContact: "info@valve-repair-berlin.de",
    dmuConfidence: 38,
    scores: { categoryFit: 42, oemPotential: 20, volumeScale: 30, dmuReachability: 18 },
  },
];

export default function TargetIcpPage() {
  const { icp, supplier, updateIcp, saving } = useWorkspace();

  const [draft, setDraft] = useState<IcpProfile>(icp);
  const [syncedAt, setSyncedAt] = useState(icp.updatedAt);

  useEffect(() => {
    if (icp.updatedAt !== syncedAt) {
      setDraft(icp);
      setSyncedAt(icp.updatedAt);
    }
  }, [icp, syncedAt]);

  // Reverse-ICP Workbench state
  const [urlInputs, setUrlInputs] = useState<string[]>(
    draft.benchmarkUrls.length ? draft.benchmarkUrls : ["https://vortex-valves.de", "https://nordic-flow.se"]
  );
  const [reversing, setReversing] = useState(false);
  const [reverseSteps, setReverseSteps] = useState<ReverseIcpStep[]>([]);
  const [reverseResult, setReverseResult] = useState<ReverseIcpResult | null>(null);
  const [simSampleId, setSimSampleId] = useState<string>("vortex");

  const patchDraft = (partial: Partial<IcpProfile>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  };

  const toggleArrayItem = (field: keyof IcpProfile, item: string) => {
    const arr = (draft[field] as string[]) || [];
    const next = arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];
    patchDraft({ [field]: next } as Partial<IcpProfile>);
  };

  const handleApplyTemplate = (templateId: string) => {
    const tpl = INDUSTRY_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    setUrlInputs(tpl.sampleUrls);
    patchDraft({
      templateId: tpl.id,
      targetHsCodes: tpl.hsCodes,
      targetBlocs: tpl.blocs,
      requiredCompliance: tpl.compliance,
      benchmarkUrls: tpl.sampleUrls,
    });
  };

  const handleRunReverseIcp = async () => {
    const valid = urlInputs.map((u) => u.trim()).filter(Boolean);
    if (!valid.length) return;
    setReversing(true);
    setReverseResult(null);
    try {
      const { result } = await runReverseIcpFromUrls(valid, (steps) => {
        setReverseSteps(steps);
      });
      setReverseResult(result);
    } finally {
      setReversing(false);
    }
  };

  const handleAdoptReverseResult = async () => {
    if (!reverseResult) return;
    const merged: IcpProfile = {
      ...draft,
      ...reverseResult.suggestedIcpPatch,
      benchmarkUrls: urlInputs.filter((u) => u.trim()),
    };
    setDraft(merged);
    await updateIcp(merged, true);
  };

  // Auto-balance 4 weights to sum to 100
  const updateWeight = (key: keyof IcpProfile["weights"], rawVal: number) => {
    const clamped = Math.max(5, Math.min(70, rawVal));
    const otherKeys = (Object.keys(draft.weights) as Array<keyof IcpProfile["weights"]>).filter(
      (k) => k !== key
    );
    const remaining = 100 - clamped;
    const currentOthersSum = otherKeys.reduce((acc, k) => acc + draft.weights[k], 0) || 1;
    const nextWeights = { ...draft.weights, [key]: clamped };
    let allocated = clamped;
    otherKeys.forEach((k, idx) => {
      if (idx === otherKeys.length - 1) {
        nextWeights[k] = Math.max(0, 100 - allocated);
      } else {
        const share = Math.round((draft.weights[k] / currentOthersSum) * remaining);
        nextWeights[k] = share;
        allocated += share;
      }
    });
    patchDraft({ weights: nextWeights });
  };

  const toggleDmuRole = (id: string) => {
    patchDraft({
      dmuRoles: draft.dmuRoles.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
    });
  };

  const updatePatchStatus = (id: string, status: "adopted" | "dismissed") => {
    patchDraft({
      feedbackPatches: draft.feedbackPatches.map((p) => (p.id === id ? { ...p, status } : p)),
    });
  };

  // Compatibility checks with S0-A Supplier Profile
  const incotermOverlap = useMemo(() => {
    return draft.buyerIncoterms.filter((t) => supplier.supportedIncoterms.includes(t));
  }, [draft.buyerIncoterms, supplier.supportedIncoterms]);

  const complianceMatch = useMemo(() => {
    const verifiedCodes = supplier.certifications
      .filter((c) => c.verified)
      .map((c) => c.code.toLowerCase());
    const matched = draft.requiredCompliance.filter((req) => {
      const reqHead = (req.split(" ")[0] ?? "").toLowerCase();
      return verifiedCodes.some((v) => {
        const vHead = v.split(" ")[0] ?? "";
        return (reqHead.length > 0 && v.includes(reqHead)) || (vHead.length > 0 && req.toLowerCase().includes(vHead));
      });
    });
    return { matched, total: draft.requiredCompliance.length };
  }, [draft.requiredCompliance, supplier.certifications]);

  // Live Multilingual Search Query Preview
  const generatedQueries = useMemo(() => {
    const excludes = draft.excludeSearchOperators.slice(0, 5).join(" ");
    const hsHint = draft.targetHsCodes[0] || "8481.80";
    const list: Array<{ lang: string; label: string; query: string }> = [];
    if (draft.nativeLanguages.includes("DE") || draft.targetBlocs.includes("DACH 德语区")) {
      list.push({
        lang: "DE",
        label: "德语母语 + /impressum",
        query: `Kugelhahn 316L Großhandel OR Markenhersteller "PED" ${excludes}`,
      });
    }
    list.push({
      lang: "EN",
      label: "英语精准渠道 + HS 标尺",
      query: `"316L ball valve" (distributor OR "private label" OR OEM) HS ${hsHint} ${excludes}`,
    });
    if (draft.nativeLanguages.includes("FR")) {
      list.push({
        lang: "FR",
        label: "法语工业分销检索",
        query: `vanne industrielle inox 316L distributeur OR grossiste ${excludes}`,
      });
    }
    return list;
  }, [draft.excludeSearchOperators, draft.nativeLanguages, draft.targetBlocs, draft.targetHsCodes]);

  // Live Simulator Score
  const activeSim = SIMULATOR_SAMPLES.find((s) => s.id === simSampleId) ?? SIMULATOR_SAMPLES[0]!;
  const simTotal = Math.round(
    (activeSim.scores.categoryFit * draft.weights.categoryFit +
      activeSim.scores.oemPotential * draft.weights.oemPotential +
      activeSim.scores.volumeScale * draft.weights.volumeScale +
      activeSim.scores.dmuReachability * draft.weights.dmuReachability) /
      100
  );
  const simGrade = simTotal >= 85 ? "A" : simTotal >= 70 ? "B" : simTotal >= 50 ? "C" : "D";

  return (
    <div className="space-y-5 animate-reveal">
      {/* ================= TOP HERO: 2–3 老客 URL 30 秒反推 ICP + 行业预设模板 ================= */}
      <EditorialCard className="p-5 space-y-4 border-[var(--cobalt-border)] bg-gradient-to-br from-[var(--surface-card)] via-[var(--surface-card)] to-[var(--cobalt-tint)]/35">
        <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-[var(--cobalt-tint)] text-[var(--cobalt-600)]">
                <Wand2 className="h-4 w-4" />
              </span>
              <h2 className="text-[15.5px] font-bold tracking-[-0.015em] text-[var(--ink-primary)]">
                贴入 2–3 家最赚钱老客网址，30 秒自动反推 8 维 ICP 与采购决策人（DMU）
              </h2>
              <PillBadge tone="cobalt">Pi Agent 反推 ReAct</PillBadge>
              <PillBadge tone="neutral" className="font-mono-code">
                → data/icp/
              </PillBadge>
            </div>
            <p className="text-[12.5px] text-[var(--ink-muted)] pl-9">
              无需从零手填。系统经 TinyFetch 并发读取老客官网、产品册与法定公示页，自动提炼买方渠道层级、合规门槛、DMU 采购头衔与多语种排除词。
            </p>
          </div>

          {/* Industry Preset Pills */}
          <div className="flex flex-wrap items-center gap-1.5 pl-9 xl:pl-0">
            <span className="text-[11px] font-medium text-[var(--ink-muted)] mr-1">外贸模板：</span>
            {INDUSTRY_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => handleApplyTemplate(tpl.id)}
                className={cn(
                  "rounded-[6px] border px-2.5 py-1 text-[11.5px] font-medium transition-all cursor-pointer",
                  draft.templateId === tpl.id
                    ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)] font-semibold"
                    : "border-[var(--border-strong)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                )}
              >
                {tpl.name}
              </button>
            ))}
          </div>
        </div>

        {/* Benchmark Customer URL Inputs */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
          <div className="lg:col-span-9 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
            {urlInputs.map((url, idx) => (
              <div
                key={idx}
                className="flex items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-white px-2.5 py-1.5 focus-within:border-[var(--cobalt-500)]"
              >
                <span className="font-mono-code text-[10.5px] font-bold text-[var(--cobalt-600)]">
                  #{idx + 1}
                </span>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => {
                    const next = [...urlInputs];
                    next[idx] = e.target.value;
                    setUrlInputs(next);
                  }}
                  placeholder="https://benchmark-buyer.de"
                  className="w-full bg-transparent font-mono-code text-[12px] text-[var(--ink-primary)] focus:outline-none"
                />
                {urlInputs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setUrlInputs(urlInputs.filter((_, i) => i !== idx))}
                    className="text-[var(--ink-subtle)] hover:text-[var(--crimson-600)] cursor-pointer"
                    aria-label="删除网址"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
            {urlInputs.length < 4 && (
              <button
                type="button"
                onClick={() => setUrlInputs([...urlInputs, ""])}
                className="flex items-center justify-center gap-1 rounded-[7px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:border-[var(--cobalt-500)] hover:text-[var(--cobalt-600)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                追加老客网址
              </button>
            )}
          </div>

          <div className="lg:col-span-3 flex gap-2">
            <ActionButton
              variant="cobalt"
              size="md"
              disabled={reversing}
              onClick={() => void handleRunReverseIcp()}
              className="w-full"
            >
              {reversing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  反推分析中…
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  30 秒反推 ICP &amp; DMU
                </>
              )}
            </ActionButton>
          </div>
        </div>

        {/* Live Reverse-ICP Streaming Stepper & Result Evidence */}
        {reverseSteps.length > 0 && (
          <div className="rounded-[9px] border border-[var(--cobalt-border)] bg-white/95 p-3.5 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              {reverseSteps.map((step) => (
                <div
                  key={step.id}
                  className={cn(
                    "rounded-[7px] border p-2.5 text-[11.5px] transition-all",
                    step.status === "done"
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/45"
                      : step.status === "running"
                      ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/55"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)] opacity-70"
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono-code text-[10.5px] font-bold text-[var(--ink-secondary)]">
                      {step.stage}
                    </span>
                    {step.status === "running" && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cobalt-600)]" />
                    )}
                    {step.status === "done" && (
                      <span className="inline-flex items-center gap-1 font-mono-code text-[10px] text-[var(--sage-600)]">
                        <CheckCircle2 className="h-3 w-3" />
                        {step.durationMs ? `${step.durationMs}ms` : "OK"}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-semibold text-[var(--ink-primary)] leading-snug">
                    {step.label}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-[var(--ink-muted)] leading-snug">
                    {step.detail}
                  </div>
                </div>
              ))}
            </div>

            {reverseResult && (
              <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2.5 animate-reveal">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[12.5px] font-bold text-[var(--ink-primary)]">
                    <CheckCircle2 className="h-4 w-4 text-[var(--sage-600)]" />
                    老客反推完成（耗时{" "}
                    <span className="font-mono-code text-[var(--cobalt-600)]">
                      {(reverseResult.elapsedMs / 1000).toFixed(1)}s
                    </span>
                    ）· 提炼出 {reverseResult.analyzedUrls.length} 家标杆买方证据
                  </div>
                  <ActionButton
                    variant="primary"
                    size="sm"
                    onClick={() => void handleAdoptReverseResult()}
                  >
                    <Check className="h-3.5 w-3.5" />
                    一键采纳并落盘 8 维策略台
                  </ActionButton>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {reverseResult.analyzedUrls.map((item) => (
                    <div
                      key={item.domain}
                      className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-code text-[12px] font-bold text-[var(--cobalt-700)]">
                          {item.domain}
                        </span>
                        <div className="flex items-center gap-1">
                          <PillBadge tone="neutral">{item.detectedCountry}</PillBadge>
                          <PillBadge tone="cobalt">{item.detectedRole}</PillBadge>
                        </div>
                      </div>
                      <p className="text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                        {item.evidenceSnippet}
                      </p>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {item.dmuSignalsFound.map((sig) => (
                          <PillBadge key={sig} tone="sage" className="text-[10px]">
                            DMU: {sig}
                          </PillBadge>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </EditorialCard>

      {/* ================= MAIN 3-COLUMN STRATEGY DESK (LEFT+CENTER 8-DIM + RIGHT SIMULATOR) ================= */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 2xl:col-span-9 space-y-4">
          {/* ================ HIGHLIGHTED PRIORITY MODULE: DIM 7 采购决策人（DMU）与换供信号 ================ */}
          <EditorialCard className="p-4 border-[var(--cobalt-500)] bg-gradient-to-r from-[var(--surface-card)] to-[var(--cobalt-tint)]/25 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--cobalt-500)] text-white">
                  <UserCheck className="h-4 w-4" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14.5px] font-bold text-[var(--ink-primary)]">
                      维度 7 · 采购决策人（DMU）优先级梯队与换供信号
                    </h3>
                    <PillBadge tone="cobalt">核心壁垒 · 拒绝盲打 info@</PillBadge>
                    <PillBadge tone="sage">硬退信锁死 &lt; 2.5%</PillBadge>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                    直接驱动 A3 DMU &amp; 验活 Agent 的多语种头衔检索与职位打分优先级（找到 Category Manager / Einkaufsleiter 远高于前台客服邮箱）。
                  </p>
                </div>
              </div>

              {/* 85 / 55 Confidence Gate Summary */}
              <div className="flex flex-wrap items-center gap-1.5">
                <ConfidenceGateBadge score={92} />
                <ConfidenceGateBadge score={72} />
                <ConfidenceGateBadge score={40} />
              </div>
            </div>

            {/* DMU Priority Ladder Table */}
            <div className="overflow-hidden rounded-[8px] border border-[var(--border-strong)] bg-white">
              <div className="grid grid-cols-12 border-b border-[var(--border-hairline)] bg-[var(--surface-stone)] px-3 py-1.5 text-[11px] font-semibold text-[var(--ink-muted)]">
                <div className="col-span-5">决策角色（英文 / 中文职能）</div>
                <div className="col-span-3">德 / 法母语检索别名</div>
                <div className="col-span-2">梯队定位</div>
                <div className="col-span-2 text-right">打分权重 / 启用</div>
              </div>
              <div className="divide-y divide-[var(--border-hairline)]">
                {draft.dmuRoles.map((role) => {
                  const isAvoid = role.priority === "AVOID_GATEKEEPER";
                  return (
                    <div
                      key={role.id}
                      className={cn(
                        "grid grid-cols-12 items-center px-3 py-2 text-[12px] transition-colors",
                        isAvoid
                          ? "bg-[var(--crimson-tint)]/35"
                          : role.enabled
                          ? "bg-white hover:bg-[var(--surface-stage)]"
                          : "bg-[var(--surface-stage)] opacity-60"
                      )}
                    >
                      <div className="col-span-5 pr-2">
                        <div className="font-semibold text-[var(--ink-primary)]">
                          {role.titleEn}
                        </div>
                        <div className="text-[11px] text-[var(--ink-muted)]">{role.titleZh}</div>
                      </div>
                      <div className="col-span-3 flex flex-wrap gap-1 pr-2">
                        {role.localizedAliases.map((alias) => (
                          <span
                            key={alias}
                            className="rounded bg-[var(--surface-stone)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--ink-secondary)]"
                          >
                            {alias}
                          </span>
                        ))}
                      </div>
                      <div className="col-span-2">
                        {role.priority === "P0_PRIMARY" && (
                          <PillBadge tone="cobalt">P0 核心采购</PillBadge>
                        )}
                        {role.priority === "P1_TECHNICAL" && (
                          <PillBadge tone="sage">P1 技术定标</PillBadge>
                        )}
                        {role.priority === "P2_EXEC" && (
                          <PillBadge tone="neutral">P2 法定高管</PillBadge>
                        )}
                        {isAvoid && <PillBadge tone="crimson">降权避坑</PillBadge>}
                      </div>
                      <div className="col-span-2 flex items-center justify-end gap-2">
                        <span
                          className={cn(
                            "font-mono-code text-[12px] font-bold",
                            isAvoid ? "text-[var(--crimson-600)]" : "text-[var(--cobalt-700)]"
                          )}
                        >
                          {role.weightScore}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleDmuRole(role.id)}
                          className={cn(
                            "h-5 w-9 rounded-full p-0.5 transition-colors cursor-pointer",
                            role.enabled ? "bg-[var(--cobalt-500)]" : "bg-[var(--border-strong)]"
                          )}
                          aria-label={`切换 ${role.titleZh}`}
                        >
                          <span
                            className={cn(
                              "block h-4 w-4 rounded-full bg-white transition-transform",
                              role.enabled ? "translate-x-4" : "translate-x-0"
                            )}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* High-value Buying Signals */}
            <div>
              <div className="text-[11.5px] font-semibold text-[var(--ink-secondary)] mb-1.5 flex items-center gap-1.5">
                <Zap className="h-3.5 w-3.5 text-[var(--clay-500)]" />
                高价值换供应商信号（触发大客户雷达与破冰切入点，悬浮可看外贸术语释义）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {BUYING_SIGNALS.map((sig) => (
                  <TermChip
                    key={sig}
                    label={sig}
                    tone="clay"
                    tooltip={TRADE_GLOSSARY[sig]}
                    selected={draft.buyingSignals.includes(sig)}
                    onClick={() => toggleArrayItem("buyingSignals", sig)}
                  />
                ))}
              </div>
            </div>
          </EditorialCard>

          {/* ================ ROW: DIM 1 (Channel Tier) + DIM 2 (Geo & Bloc) ================ */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Dim 1 */}
            <EditorialCard className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                  维度 1 · 买方渠道层级（红绿黑白名单）
                </h3>
                <PillBadge tone="sage">正向 {draft.targetChannelTiers.length}</PillBadge>
              </div>
              <div>
                <div className="text-[11px] font-semibold text-[var(--sage-600)] mb-1.5">
                  正向目标买家（命中加分并自动切换开发信切入角度）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {POSITIVE_CHANNELS.map((ch) => (
                    <TermChip
                      key={ch}
                      label={ch}
                      tone="sage"
                      tooltip={TRADE_GLOSSARY[ch]}
                      selected={draft.targetChannelTiers.includes(ch)}
                      onClick={() => toggleArrayItem("targetChannelTiers", ch)}
                    />
                  ))}
                </div>
              </div>
              <div className="border-t border-[var(--border-hairline)] pt-2.5">
                <div className="text-[11px] font-semibold text-[var(--crimson-600)] mb-1.5 flex items-center gap-1">
                  <Ban className="h-3 w-3" />
                  黑名单一票否决（命中直接写入 scanned-domains.jsonl 淘汰）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {BLACKLIST_CHANNELS.map((ch) => (
                    <TermChip
                      key={ch}
                      label={ch}
                      tone="crimson"
                      tooltip={TRADE_GLOSSARY[ch]}
                      selected={draft.blacklistChannelTiers.includes(ch)}
                      onClick={() => toggleArrayItem("blacklistChannelTiers", ch)}
                    />
                  ))}
                </div>
              </div>
            </EditorialCard>

            {/* Dim 2 */}
            <EditorialCard className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                  <Globe2 className="h-4 w-4 text-[var(--cobalt-600)]" />
                  维度 2 · 贸易区、目的港与法定公示页
                </h3>
                <PillBadge tone="cobalt" className="font-mono-code">
                  {draft.nativeLanguages.join(" / ")}
                </PillBadge>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {BLOCS.map((bloc) => (
                  <TermChip
                    key={bloc}
                    label={bloc}
                    tone="cobalt"
                    tooltip={TRADE_GLOSSARY[bloc]}
                    selected={draft.targetBlocs.includes(bloc)}
                    onClick={() => toggleArrayItem("targetBlocs", bloc)}
                  />
                ))}
              </div>
              <div className="grid grid-cols-1 gap-2.5 pt-1">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    优先辐射目的港（用于提单 Consignee 与海运交期匹配）
                  </label>
                  <TagEditor
                    tags={draft.targetPorts}
                    onChange={(targetPorts) => patchDraft({ targetPorts })}
                    placeholder="添加港口如 Hamburg…"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    国别法定公示页必抓路径（Step 2 轻量三页直取）
                  </label>
                  <TagEditor
                    tags={draft.legalPageRules}
                    onChange={(legalPageRules) => patchDraft({ legalPageRules })}
                    placeholder="如 /impressum, /legal"
                    tone="cobalt"
                    mono
                  />
                </div>
              </div>
            </EditorialCard>
          </div>

          {/* ================ ROW: DIM 3 (HS & Spec) + DIM 4 (Volume & FCL) ================ */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Dim 3 */}
            <EditorialCard className="p-4 space-y-3">
              <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                维度 3 · 税号（HS / TARIC）与技术配合门槛
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    6 位国际 HS 码
                  </label>
                  <TagEditor
                    tags={draft.targetHsCodes}
                    onChange={(targetHsCodes) => patchDraft({ targetHsCodes })}
                    tone="cobalt"
                    mono
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    欧盟 TARIC / 美国 HTS
                  </label>
                  <TagEditor
                    tags={draft.taricOrHtsCodes}
                    onChange={(taricOrHtsCodes) => patchDraft({ taricOrHtsCodes })}
                    tone="neutral"
                    mono
                  />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1.5">
                  买方工程技术配合度（过滤低端通货散客）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {TECH_SPECS.map((spec) => (
                    <TermChip
                      key={spec}
                      label={spec}
                      tone="cobalt"
                      tooltip={TRADE_GLOSSARY[spec]}
                      selected={draft.technicalReadiness.includes(spec)}
                      onClick={() => toggleArrayItem("technicalReadiness", spec)}
                    />
                  ))}
                </div>
              </div>
            </EditorialCard>

            {/* Dim 4 */}
            <EditorialCard className="p-4 space-y-3">
              <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                维度 4 · 采购体量、柜量（LCL/FCL）与翻单频次
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    目标年进口额区间
                  </label>
                  <input
                    type="text"
                    value={draft.annualImportSpend}
                    onChange={(e) => patchDraft({ annualImportSpend: e.target.value })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                    官网最低 SKU 广度阈值
                  </label>
                  <input
                    type="number"
                    value={draft.minSkuBreadth}
                    onChange={(e) => patchDraft({ minSkuBreadth: Number(e.target.value) })}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[12px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1.5">
                  偏好发运形态（拼箱试单 vs 整柜补货）
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: "LCL", label: "LCL 拼箱试单" },
                    { id: "FCL_20GP", label: "FCL 20GP 整柜" },
                    { id: "FCL_40HQ", label: "FCL 40HQ 高柜" },
                  ].map((s) => {
                    const active = draft.preferredShipment.includes(
                      s.id as IcpProfile["preferredShipment"][number]
                    );
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => toggleArrayItem("preferredShipment", s.id)}
                        className={cn(
                          "rounded-[6px] border py-1.5 font-mono-code text-[11.5px] font-semibold cursor-pointer",
                          active
                            ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)]"
                        )}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                  翻单节奏（Reorder Cadence）
                </label>
                <input
                  type="text"
                  value={draft.reorderCadence}
                  onChange={(e) => patchDraft({ reorderCadence: e.target.value })}
                  className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                />
              </div>
            </EditorialCard>
          </div>

          {/* ================ ROW: DIM 5 (Incoterms & Pay) + DIM 6 (Compliance & ESG) ================ */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Dim 5 */}
            <EditorialCard className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                  维度 5 · 贸易条款与结算账期
                </h3>
                <PillBadge tone={incotermOverlap.length > 0 ? "sage" : "amber"}>
                  与我方 S0-A 兼容 {incotermOverlap.length}/{draft.buyerIncoterms.length}
                </PillBadge>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1.5">
                  Incoterms 2020 偏好
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {INCOTERMS.map((term) => (
                    <TermChip
                      key={term}
                      label={term}
                      tone="cobalt"
                      tooltip={TRADE_GLOSSARY[term]}
                      selected={draft.buyerIncoterms.includes(term)}
                      onClick={() => toggleArrayItem("buyerIncoterms", term)}
                    />
                  ))}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1.5">
                  买方结算账期偏好
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PAYMENTS.map((pay) => (
                    <TermChip
                      key={pay}
                      label={pay}
                      tone="clay"
                      tooltip={TRADE_GLOSSARY[pay]}
                      selected={draft.paymentTerms.includes(pay)}
                      onClick={() => toggleArrayItem("paymentTerms", pay)}
                    />
                  ))}
                </div>
              </div>
            </EditorialCard>

            {/* Dim 6 */}
            <EditorialCard className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                  维度 6 · 准入合规与绿色壁垒
                </h3>
                <PillBadge tone={complianceMatch.matched.length === complianceMatch.total ? "sage" : "amber"}>
                  <ShieldCheck className="h-3 w-3" />
                  我方徽章命中 {complianceMatch.matched.length}/{complianceMatch.total}
                </PillBadge>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COMPLIANCE_OPTS.map((c) => (
                  <TermChip
                    key={c}
                    label={c}
                    tone="sage"
                    selected={draft.requiredCompliance.includes(c)}
                    onClick={() => toggleArrayItem("requiredCompliance", c)}
                  />
                ))}
              </div>
              <div className="border-t border-[var(--border-hairline)] pt-2.5">
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1.5">
                  欧盟 / 欧美绿色碳排与可持续壁垒（ESG）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ESG_OPTS.map((e) => (
                    <TermChip
                      key={e}
                      label={e}
                      tone="cobalt"
                      tooltip={TRADE_GLOSSARY[e]}
                      selected={draft.esgRequirements.includes(e)}
                      onClick={() => toggleArrayItem("esgRequirements", e)}
                    />
                  ))}
                </div>
              </div>
            </EditorialCard>
          </div>

          {/* ================ DIM 8: SCORING WEIGHTS, KNOCKOUTS & FEEDBACK PATCHES ================ */}
          <EditorialCard className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--clay-tint)] text-[var(--clay-600)]">
                  <Scale className="h-3.5 w-3.5" />
                </span>
                <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
                  维度 8 · 四维评分权重、硬淘汰项与误杀纠偏自进化库
                </h3>
              </div>
              <PillBadge tone="neutral" className="font-mono-code">
                权重总和：
                {draft.weights.categoryFit +
                  draft.weights.oemPotential +
                  draft.weights.volumeScale +
                  draft.weights.dmuReachability}
                %
              </PillBadge>
            </div>

            {/* 4-Dimension Sliders */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                { key: "categoryFit" as const, label: "品类与工况契合", hint: "HS 码与材质匹配" },
                { key: "oemPotential" as const, label: "贴牌 / 分销潜力", hint: "品牌商与总代倾向" },
                { key: "volumeScale" as const, label: "体量与柜量规模", hint: "SKU 广度与提单" },
                { key: "dmuReachability" as const, label: "DMU 决策人可达性", hint: "实名采购 + 85+ 验活" },
              ].map((s) => (
                <div
                  key={s.key}
                  className={cn(
                    "rounded-[8px] border p-3 space-y-2",
                    s.key === "dmuReachability"
                      ? "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/40"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
                      {s.label}
                    </span>
                    <span className="font-mono-code text-[13px] font-bold text-[var(--cobalt-700)]">
                      {draft.weights[s.key]}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={65}
                    value={draft.weights[s.key]}
                    onChange={(e) => updateWeight(s.key, Number(e.target.value))}
                    className="w-full warm-slider"
                    aria-label={s.label}
                  />
                  <div className="text-[10.5px] text-[var(--ink-muted)]">{s.hint}</div>
                </div>
              ))}
            </div>

            {/* Knock-out & Boost Rules */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div>
                <label className="flex items-center gap-1 text-[11.5px] font-semibold text-[var(--crimson-600)] mb-1">
                  <AlertOctagon className="h-3.5 w-3.5" />
                  硬淘汰项（Knock-out：命中直接判 D 淘汰）
                </label>
                <TagEditor
                  tags={draft.knockoutRules}
                  onChange={(knockoutRules) => patchDraft({ knockoutRules })}
                  tone="crimson"
                />
              </div>
              <div>
                <label className="flex items-center gap-1 text-[11.5px] font-semibold text-[var(--sage-600)] mb-1">
                  <Sparkles className="h-3.5 w-3.5" />
                  软加分项（Boost：命中直接拉升 A 级权重）
                </label>
                <TagEditor
                  tags={draft.boostRules}
                  onChange={(boostRules) => patchDraft({ boostRules })}
                  tone="sage"
                />
              </div>
            </div>

            {/* Feedback Rule Patch Library */}
            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-[12px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                  误杀 / 误放纠偏补丁库（feedback-rules.json）
                </div>
                <span className="text-[11px] text-[var(--ink-muted)]">
                  客户库点一次误杀/误放，LLM 自动归纳新补丁回写
                </span>
              </div>
              <div className="space-y-2">
                {draft.feedbackPatches.map((patch) => (
                  <div
                    key={patch.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3 py-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <PillBadge
                          tone={patch.type === "false_positive_fix" ? "crimson" : "cobalt"}
                          className="text-[10px]"
                        >
                          {patch.type === "false_positive_fix" ? "误放收紧" : "误杀放宽"}
                        </PillBadge>
                        <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                          来源：{patch.sourceDomain}
                        </span>
                        {patch.status === "adopted" && (
                          <PillBadge tone="sage" className="text-[10px]">
                            已生效
                          </PillBadge>
                        )}
                      </div>
                      <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                        {patch.ruleSummary}
                      </div>
                      <div className="font-mono-code text-[10.5px] text-[var(--ink-muted)] truncate">
                        {patch.pattern}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {patch.status !== "adopted" && (
                        <ActionButton
                          variant="cobalt"
                          size="sm"
                          onClick={() => updatePatchStatus(patch.id, "adopted")}
                        >
                          一键采纳
                        </ActionButton>
                      )}
                      {patch.status !== "dismissed" && (
                        <ActionButton
                          variant="ghost"
                          size="sm"
                          onClick={() => updatePatchStatus(patch.id, "dismissed")}
                        >
                          忽略
                        </ActionButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </EditorialCard>
        </div>

        {/* ================= RIGHT STICKY COLUMN: MULTILINGUAL QUERY PREVIEW + LIVE SIMULATOR ================= */}
        <aside className="xl:col-span-4 2xl:col-span-3 space-y-4 xl:sticky xl:top-[72px]">
          {/* Save CTA Card */}
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                S0-B 规则落盘与联调
              </div>
              <PillBadge tone="cobalt" className="font-mono-code">
                8 维就绪
              </PillBadge>
            </div>
            <ActionButton
              variant="cobalt"
              size="lg"
              disabled={saving}
              onClick={() => void updateIcp(draft, true)}
              className="w-full"
            >
              <Save className="h-4 w-4" />
              {saving ? "正在写入 data/icp/…" : "保存目标客群与 DMU 标尺"}
            </ActionButton>
            <Link
              href="/providers"
              className="flex h-8.5 w-full items-center justify-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] text-[12px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-stone)] transition-colors"
            >
              核对 10 · 模型与 TinyFish 通道
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </EditorialCard>

          {/* Multilingual Search Query Preview */}
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[13px] font-bold text-[var(--ink-primary)]">
                <Search className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
                多语种扩词与负向排除预览
              </div>
              <PillBadge tone="neutral" className="font-mono-code text-[10px]">
                Step 1
              </PillBadge>
            </div>
            <div className="space-y-2">
              {generatedQueries.map((q) => (
                <div
                  key={q.lang}
                  className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/65 p-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[var(--ink-secondary)]">{q.label}</span>
                    <PillBadge tone="cobalt" className="font-mono-code text-[10px]">
                      {q.lang}
                    </PillBadge>
                  </div>
                  <div className="font-mono-code text-[11px] leading-relaxed text-[var(--ink-primary)] break-all">
                    {q.query}
                  </div>
                </div>
              ))}
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                负向排除算子（直砍 60% 黄页/零售噪音）
              </label>
              <TagEditor
                tags={draft.excludeSearchOperators}
                onChange={(excludeSearchOperators) => patchDraft({ excludeSearchOperators })}
                tone="crimson"
                mono
              />
            </div>
          </EditorialCard>

          {/* Real-Time A/B/C/D Scoring Simulator */}
          <EditorialCard className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[13px] font-bold text-[var(--ink-primary)]">
                <Calculator className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                实时评分试算器
              </div>
              <PillBadge
                tone={simGrade === "A" ? "cobalt" : simGrade === "B" ? "sage" : "crimson"}
                className="font-mono-code font-bold"
              >
                {simGrade} 级 · {simTotal} 分
              </PillBadge>
            </div>

            <div className="flex gap-1 rounded-[7px] bg-[var(--surface-stone)] p-1">
              {SIMULATOR_SAMPLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSimSampleId(s.id)}
                  className={cn(
                    "flex-1 rounded-[5px] py-1 text-[11px] font-medium cursor-pointer transition-all truncate px-1",
                    simSampleId === s.id
                      ? "bg-white text-[var(--ink-primary)] font-semibold border border-[var(--border-strong)]"
                      : "text-[var(--ink-muted)]"
                  )}
                >
                  {s.name.split(" ")[0]}
                </button>
              ))}
            </div>

            <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold text-[var(--ink-primary)] truncate">
                    {activeSim.name}
                  </div>
                  <div className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                    {activeSim.domain}
                  </div>
                </div>
                <ConfidenceGateBadge score={activeSim.dmuConfidence} compact />
              </div>
              <div className="text-[11px] text-[var(--ink-secondary)]">
                DMU：
                {activeSim.dmuContact.includes("@") ? (
                  <MaskedText value={activeSim.dmuContact} kind="email" mono />
                ) : (
                  activeSim.dmuContact
                )}
              </div>

              <div className="space-y-1.5 pt-1 text-[11px]">
                {[
                  { label: "品类契合", val: activeSim.scores.categoryFit, w: draft.weights.categoryFit },
                  { label: "贴牌潜力", val: activeSim.scores.oemPotential, w: draft.weights.oemPotential },
                  { label: "体量规模", val: activeSim.scores.volumeScale, w: draft.weights.volumeScale },
                  { label: "DMU 可达", val: activeSim.scores.dmuReachability, w: draft.weights.dmuReachability },
                ].map((row) => (
                  <div key={row.label} className="space-y-0.5">
                    <div className="flex justify-between text-[var(--ink-secondary)]">
                      <span>
                        {row.label} ({row.w}%)
                      </span>
                      <span className="font-mono-code font-semibold">{row.val}</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--surface-mat)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--cobalt-500)] transition-all"
                        style={{ width: `${row.val}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-2 text-[11px] text-[var(--ink-muted)]">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  拖动左侧滑块实时联动重算
                </span>
                <span className="font-mono-code font-bold text-[var(--ink-primary)]">
                  总分 {simTotal}
                </span>
              </div>
            </div>
          </EditorialCard>
        </aside>
      </div>
    </div>
  );
}
