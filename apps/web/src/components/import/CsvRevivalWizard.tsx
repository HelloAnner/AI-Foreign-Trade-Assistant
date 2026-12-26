"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Flame,
  Loader2,
  Play,
  Radar,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  Zap,
} from "lucide-react";
import type {
  CsvColumnMappingItem,
  CsvParsedTable,
  CsvRevivalDisposition,
  CsvRevivalRecord,
  StandardCsvField,
} from "@/lib/expo-crm/types";
import {
  autoMapCsvColumns,
  buildUtf8BomCsv,
  normalizeDomainFromInput,
  parseCsvText,
} from "@/lib/expo-crm/merge-engine";
import { SAMPLE_50_CUSTOMS_CSV } from "@/lib/expo-crm/sample-datasets";
import {
  batchPushCustomers,
  commitRevivedCsvToWorkspace,
  fetchCacheTelemetry,
  fetchCustomerAssets,
  runCsvImportViaBackend,
  runCsvRevivalCleaning,
} from "@/lib/expo-crm/client";
import {
  ActionButton,
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 06 · 4-Step Customs / CSV Dead-List Revival Cleaning Wizard
   Implements VDGS9D6Q Sec 2.2 + Plan Deliverable:
   - Step 1: Upload CSV/TSV + UTF-8/BOM/GB18030 auto decoding & raw preview
   - Step 2: AI Smart Column Mapping (1-second confirmation) + rootDomain B/L aggregation preview
   - Step 3: 30-day scanned-domains.jsonl cache dedup + revival execution funnel
   - Step 4: Clean Excel CSV export (UTF-8 BOM) + commit to Page 07 CRM + push to Outreach/Radar
   ========================================================================== */

const TARGET_FIELD_OPTIONS: Array<{ value: StandardCsvField; label: string }> = [
  { value: "companyName", label: "采购商 / 公司名称" },
  { value: "websiteUrl", label: "公司官网 / Domain" },
  { value: "email", label: "联系人邮箱" },
  { value: "contactName", label: "联系人姓名" },
  { value: "countryCode", label: "目的国 / 国家码" },
  { value: "volumeSignal", label: "提单货量 / FCL·TEU" },
  { value: "hsCode", label: "HS 海关编码" },
  { value: "notes", label: "品名 / 历史备注" },
  { value: "ignore", label: "— 忽略此列 —" },
];

type WizardStep = 1 | 2 | 3 | 4;
type ResultFilter = "all" | CsvRevivalDisposition;

export function CsvRevivalWizard() {
  const [step, setStep] = useState<WizardStep>(1);
  const [rawBuffer, setRawBuffer] = useState<ArrayBuffer | null>(null);
  const [rawFile, setRawFile] = useState<File | null>(null);
  const [rawFileName, setRawFileName] = useState("");
  const [backendBatchId, setBackendBatchId] = useState<string | null>(null);
  const [encoding, setEncoding] = useState<"utf-8" | "gb18030">("utf-8");
  const [table, setTable] = useState<CsvParsedTable | null>(null);
  const [mappings, setMappings] = useState<CsvColumnMappingItem[]>([]);
  const [results, setResults] = useState<CsvRevivalRecord[]>([]);
  const [resultFilter, setResultFilter] = useState<ResultFilter>("all");
  const [cleaning, setCleaning] = useState(false);
  const [cleanProgress, setCleanProgress] = useState(0);
  const [committing, setCommitting] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState({
    scannedDomains: 142,
    cachedPages: 318,
    estimatedSavedUsd: 4.86,
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  }, []);

  useEffect(() => {
    void (async () => {
      const stats = await fetchCacheTelemetry();
      setCacheStats(stats);
    })();
  }, []);

  const loadParsedTable = useCallback((parsed: CsvParsedTable) => {
    setTable(parsed);
    setMappings(autoMapCsvColumns(parsed));
    setResults([]);
    setCommitted(false);
    setStep(2);
  }, []);

  const decodeAndParseBuffer = useCallback(
    (buf: ArrayBuffer, fileName: string, enc: "utf-8" | "gb18030") => {
      try {
        const decoder = new TextDecoder(enc);
        const text = decoder.decode(buf);
        const parsed = parseCsvText(text, fileName, enc);
        loadParsedTable(parsed);
        showToast(`已按 ${enc.toUpperCase()} 解码 ${fileName}（${parsed.rows.length} 条记录）`);
      } catch {
        const fallback = new TextDecoder("utf-8").decode(buf);
        loadParsedTable(parseCsvText(fallback, fileName, "utf-8"));
      }
    },
    [loadParsedTable, showToast]
  );

  const handleFileUpload = async (file: File) => {
    const buf = await file.arrayBuffer();
    setRawFile(file);
    setRawBuffer(buf);
    setRawFileName(file.name);
    setBackendBatchId(null);
    // Heuristic: try UTF-8 strict first; if replacement characters appear, switch to GB18030
    const utf8Text = new TextDecoder("utf-8").decode(buf);
    const hasGarbled = utf8Text.includes("\uFFFD");
    const chosen: "utf-8" | "gb18030" = hasGarbled ? "gb18030" : "utf-8";
    setEncoding(chosen);
    decodeAndParseBuffer(buf, file.name, chosen);
  };

  const handleLoad50SampleCsv = () => {
    setRawBuffer(null);
    setRawFileName("customs-valves-50-mixed-deadlist.csv");
    setEncoding("utf-8");
    const parsed = parseCsvText(SAMPLE_50_CUSTOMS_CSV, "customs-valves-50-mixed-deadlist.csv", "utf-8");
    loadParsedTable(parsed);
    showToast("已装载 50 条真实海关提单 + 死名单混合样本 CSV，完成智能列映射");
  };

  // Preview unique domain aggregation count before Step 3
  const aggregationPreview = useMemo(() => {
    if (!table) return { rawRows: 0, uniqueDomains: 0, mergedBills: 0 };
    const urlIdx = mappings.findIndex((m) => m.targetField === "websiteUrl");
    const emailIdx = mappings.findIndex((m) => m.targetField === "email");
    const set = new Set<string>();
    table.rows.forEach((row, i) => {
      const dom =
        normalizeDomainFromInput(urlIdx >= 0 ? row[urlIdx] : "") ||
        normalizeDomainFromInput(emailIdx >= 0 ? row[emailIdx] : "") ||
        `row_${i}`;
      set.add(dom);
    });
    return {
      rawRows: table.rows.length,
      uniqueDomains: set.size,
      mergedBills: Math.max(0, table.rows.length - set.size),
    };
  }, [mappings, table]);

  const handleStartCleaning = async () => {
    if (!table) return;
    setStep(3);
    setCleaning(true);
    setCleanProgress(25);

    const colMap: Record<string, string> = {};
    for (const m of mappings) {
      if (m.targetField !== "ignore") {
        colMap[m.sourceHeader] = m.targetField;
      }
    }

    const csvText = rawFile
      ? undefined
      : [table.headers.join(","), ...table.rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(","))].join("\n");

    const backendRes = await runCsvImportViaBackend({
      file: rawFile ?? undefined,
      text: csvText,
      fileName: rawFileName || table.fileName || "dead-list.csv",
      columnMapping: colMap,
    });

    if (backendRes.ok && backendRes.records.length > 0) {
      setBackendBatchId(backendRes.batchId);
      setCleanProgress(100);
      setResults(backendRes.records);
      setCleaning(false);
      setStep(4);
      setCommitted(true);
      showToast(
        `后端清洗复活完成（批次 ${backendRes.batchId}）：复活 ${backendRes.summary.revivedCount} 家真买家，缓存零成本跳过 ${backendRes.summary.cacheSkippedCount} 家`
      );
      return;
    }

    const { customers } = await fetchCustomerAssets();
    const cleaned = runCsvRevivalCleaning(table, mappings, customers);

    setCleanProgress(100);
    setResults(cleaned);
    setCleaning(false);
    setStep(4);
    const revived = cleaned.filter(
      (r) => r.disposition === "revived_buyer" || r.disposition === "merged_upgrade"
    ).length;
    const skipped = cleaned.filter((r) => r.disposition === "cache_skipped").length;
    showToast(`清洗复活完成：复活 ${revived} 家真买家，缓存零成本跳过 ${skipped} 家死站/同行`);
  };

  const summary = useMemo(() => {
    const revived = results.filter((r) => r.disposition === "revived_buyer").length;
    const upgraded = results.filter((r) => r.disposition === "merged_upgrade").length;
    const cacheSkipped = results.filter((r) => r.disposition === "cache_skipped").length;
    const eliminated = results.filter((r) => r.disposition === "eliminated").length;
    const savedUsd = results.reduce((sum, r) => sum + r.cacheHitSavedUsd, 0);
    const selectedValid = results.filter(
      (r) => r.selected && (r.disposition === "revived_buyer" || r.disposition === "merged_upgrade")
    );
    return {
      total: results.length,
      revived,
      upgraded,
      cacheSkipped,
      eliminated,
      savedUsd,
      selectedValid,
    };
  }, [results]);

  const filteredResults = useMemo(() => {
    if (resultFilter === "all") return results;
    return results.filter((r) => r.disposition === resultFilter);
  }, [resultFilter, results]);

  const handleCommitToCrm = async (alsoPush?: "outreach" | "radar") => {
    if (summary.selectedValid.length === 0) return;
    setCommitting(true);
    try {
      const res = await commitRevivedCsvToWorkspace(results);
      if (alsoPush) {
        await batchPushCustomers(
          summary.selectedValid.map((r) => r.rootDomain),
          alsoPush
        );
      }
      setCommitted(true);
      showToast(
        alsoPush === "outreach"
          ? `已将 ${res.savedCount} 家复活买家并入客户库并批量推入 08 触达队列`
          : alsoPush === "radar"
          ? `已将 ${res.savedCount} 家复活买家并入客户库并加入 09 监控雷达`
          : `已将 ${res.savedCount} 家复活买家并入 07 客户资产库${res.syncedBackend ? "（已落盘 data/companies/）" : ""}`
      );
    } finally {
      setCommitting(false);
    }
  };

  const handleExportCleanCsv = () => {
    if (backendBatchId) {
      window.open(`/api/imports/${encodeURIComponent(backendBatchId)}/export`, "_blank");
      showToast(`已触发后端 3-Sheet 干净 Excel (.xlsx) 导出（批次 ${backendBatchId}）`);
      return;
    }
    const headers = [
      "公司名称",
      "主域",
      "国家",
      "A/B/C/D 评级",
      "综合分",
      "渠道角色",
      "处置结果",
      "提单货量信号",
      "联系人",
      "邮箱",
      "邮箱置信度",
      "HS编码",
      "判定与淘汰原因",
    ];
    const csvContent = buildUtf8BomCsv(
      headers,
      results.map((r) => [
        r.companyName,
        r.rootDomain,
        r.countryCode,
        r.grade,
        r.totalScore,
        r.channelTierLabel,
        r.disposition,
        r.volumeSignal,
        r.contactName,
        r.email,
        r.emailConfidence,
        r.hsCodes.join("; "),
        r.reason,
      ])
    );
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cleaned-revival-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已导出带 UTF-8 BOM 的干净 Excel 清洗表（含评级、验活邮箱与淘汰原因）");
  };

  const wizardSteps: Array<{ num: WizardStep; title: string; subtitle: string }> = [
    { num: 1, title: "上传与编码修复", subtitle: "UTF-8 / GBK 自动转码" },
    { num: 2, title: "智能列映射确认", subtitle: "1 秒核对 + 主域聚合" },
    { num: 3, title: "缓存防空撞清洗", subtitle: "scanned-domains.jsonl" },
    { num: 4, title: "复活审查与导出", subtitle: "入资产库 / 导出 Excel" },
  ];

  return (
    <div className="space-y-4 animate-reveal">
      {/* Live Toast */}
      {toast && (
        <div className="fixed bottom-5 right-6 z-50 animate-reveal">
          <PillBadge
            tone="sage"
            className="px-3.5 py-2 text-[12.5px] shadow-lg bg-white border-[var(--sage-500)]"
          >
            <CheckCircle2 className="h-4 w-4 text-[var(--sage-600)]" />
            {toast}
          </PillBadge>
        </div>
      )}

      {/* Top 4-Step Progress Stepper + Cache Telemetry Pill */}
      <EditorialCard className="p-4 border-[var(--border-strong)]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 flex-1">
            {wizardSteps.map((ws) => {
              const active = step === ws.num;
              const done = step > ws.num;
              return (
                <button
                  key={ws.num}
                  type="button"
                  disabled={ws.num > 1 && !table}
                  onClick={() => {
                    if (ws.num === 1 || (ws.num === 2 && table) || (ws.num === 4 && results.length > 0)) {
                      setStep(ws.num);
                    }
                  }}
                  className={cn(
                    "flex items-center gap-2.5 rounded-[8px] border px-3 py-2 text-left transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
                    active
                      ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/60"
                      : done
                      ? "border-[var(--sage-border)] bg-[var(--sage-tint)]/45"
                      : "border-[var(--border-hairline)] bg-[var(--surface-stage)]"
                  )}
                >
                  <span
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono-code text-[11px] font-bold",
                      active
                        ? "bg-[var(--clay-500)] text-white"
                        : done
                        ? "bg-[var(--sage-500)] text-white"
                        : "bg-[var(--surface-mat)] text-[var(--ink-secondary)]"
                    )}
                  >
                    {done ? "✓" : ws.num}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-bold text-[var(--ink-primary)] truncate">
                      {ws.title}
                    </div>
                    <div className="text-[10.5px] text-[var(--ink-muted)] truncate">
                      {ws.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hidden xl:flex items-center gap-2 rounded-[8px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/55 px-3 py-2 text-[11.5px]">
            <Database className="h-4 w-4 text-[var(--sage-600)] shrink-0" />
            <div>
              <div className="font-semibold text-[var(--ink-primary)]">30 天防空撞台账在线</div>
              <div className="font-mono-code text-[10.5px] text-[var(--sage-600)]">
                已缓存 {cacheStats.scannedDomains} 域 · 累计省 ${cacheStats.estimatedSavedUsd.toFixed(2)}
              </div>
            </div>
          </div>
        </div>
      </EditorialCard>

      {/* STEP 1: Upload & Encoding Detection */}
      {step === 1 && (
        <EditorialCard
          className={cn(
            "p-8 border-2 border-dashed transition-all",
            dragActive
              ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/45"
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
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFileUpload(f);
            }}
            className="mx-auto max-w-2xl text-center space-y-4"
          >
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[12px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)] text-[var(--cobalt-600)]">
              <FileSpreadsheet className="h-6 w-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-[17px] font-bold text-[var(--ink-primary)]">
                拖入海关提单 CSV / 老旧客户死名单，1 分钟清洗复活高价值真买家
              </h2>
              <p className="text-[13px] text-[var(--ink-muted)] leading-relaxed">
                自动修复 GBK / UTF-8-BOM 乱码、智能识别五花八门列名（Consignee / 采购商名称 / TEU 柜量），按主域聚合重复提单，并优先撞库本地
                <code className="mx-1 rounded bg-[var(--surface-stone)] px-1 font-mono-code text-[11.5px]">
                  scanned-domains.jsonl
                </code>
                零成本跳过死站、货代与同行工厂。
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileUpload(f);
                  e.target.value = "";
                }}
              />
              <ActionButton
                variant="secondary"
                size="lg"
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadCloud className="h-4 w-4" />
                选择本地 CSV / TSV 表格
              </ActionButton>
              <ActionButton variant="primary" size="lg" onClick={handleLoad50SampleCsv}>
                <Play className="h-4 w-4" />
                一键装载 50 条海关提单 + 死名单混合样本
              </ActionButton>
            </div>
          </div>
        </EditorialCard>
      )}

      {/* STEP 2: AI Smart Column Mapping & Domain Aggregation Preview */}
      {step === 2 && table && (
        <div className="space-y-4">
          <EditorialCard className="p-4 space-y-4 border-[var(--border-strong)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[14.5px] font-bold text-[var(--ink-primary)]">
                    智能列映射确认 · {table.fileName}
                  </h3>
                  <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
                    编码：{table.encodingUsed.toUpperCase()} {table.bomDetected ? "(BOM已剥离)" : ""}
                  </PillBadge>
                  <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                    {aggregationPreview.rawRows} 行提单 → 按主域聚合为 {aggregationPreview.uniqueDomains} 家公司
                    {aggregationPreview.mergedBills > 0 && `（合并 ${aggregationPreview.mergedBills} 条重复提单）`}
                  </PillBadge>
                </div>
                <p className="mt-1 text-[12px] text-[var(--ink-muted)]">
                  系统已依据前 5 行样本完成自动列映射，如有偏差可直接下拉微调；确认无误后点击启动缓存防空撞清洗。
                </p>
              </div>

              <div className="flex items-center gap-2">
                {rawBuffer && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextEnc = encoding === "utf-8" ? "gb18030" : "utf-8";
                      setEncoding(nextEnc);
                      decodeAndParseBuffer(rawBuffer, rawFileName, nextEnc);
                    }}
                    className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    切换 {encoding === "utf-8" ? "GBK" : "UTF-8"} 重解
                  </button>
                )}
                <ActionButton variant="secondary" size="sm" onClick={() => setStep(1)}>
                  重新上传
                </ActionButton>
                <ActionButton variant="primary" size="md" onClick={() => void handleStartCleaning()}>
                  <Zap className="h-3.5 w-3.5" />
                  确认映射并启动清洗复活
                  <ArrowRight className="h-3.5 w-3.5" />
                </ActionButton>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              {mappings.map((m, idx) => (
                <div
                  key={`${m.sourceHeader}-${idx}`}
                  className={cn(
                    "rounded-[8px] border p-3 space-y-2",
                    m.targetField === "ignore"
                      ? "border-[var(--border-hairline)] bg-[var(--surface-stage)] opacity-75"
                      : "border-[var(--cobalt-border)] bg-white"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono-code text-[11.5px] font-bold text-[var(--ink-primary)]">
                      {m.sourceHeader}
                    </span>
                    <PillBadge
                      tone={m.targetField === "ignore" ? "neutral" : "sage"}
                      className="font-mono-code text-[10px]"
                    >
                      {m.confidence}%
                    </PillBadge>
                  </div>

                  <select
                    value={m.targetField}
                    onChange={(e) => {
                      const val = e.target.value as StandardCsvField;
                      setMappings((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, targetField: val } : item))
                      );
                    }}
                    className="w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1 text-[12px] font-medium text-[var(--ink-primary)] focus:border-[var(--cobalt-500)] focus:outline-none"
                  >
                    {TARGET_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <div className="space-y-0.5 text-[11px] text-[var(--ink-muted)] font-mono-code">
                    {m.sampleValues.slice(0, 2).map((sv, sIdx) => (
                      <div key={sIdx} className="truncate">
                        · {sv}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </EditorialCard>

          {/* Raw 5-Row Sample Table Preview */}
          <EditorialCard className="overflow-hidden border-[var(--border-hairline)]">
            <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-stone)]/55 px-4 py-2 text-[11.5px] font-semibold text-[var(--ink-secondary)]">
              前 5 行原始样本预览（用于核验中文/特殊字符无乱码）
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11.5px]">
                <thead className="border-b border-[var(--border-hairline)] bg-[var(--surface-stage)] font-mono-code text-[11px] text-[var(--ink-muted)]">
                  <tr>
                    {table.headers.map((h, i) => (
                      <th key={i} className="py-2 px-3 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] bg-white">
                  {table.rows.slice(0, 5).map((r, rIdx) => (
                    <tr key={rIdx}>
                      {r.map((cell, cIdx) => (
                        <td key={cIdx} className="py-1.5 px-3 max-w-[200px] truncate text-[var(--ink-secondary)]">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </EditorialCard>
        </div>
      )}

      {/* STEP 3: Cleaning Progress */}
      {step === 3 && (
        <EditorialCard className="p-8 text-center space-y-4 border-[var(--border-strong)]">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-[var(--clay-500)]" />
          <div className="space-y-1">
            <h3 className="text-[15px] font-bold text-[var(--ink-primary)]">
              正在按 rootDomain 聚合提单、撞库 30 天台账并复活重评…
            </h3>
            <p className="text-[12.5px] text-[var(--ink-muted)]">
              Step 0 命中 scanned-domains.jsonl 自动跳过死站与同行工厂 → 存活站点叠加 FCL/TEU 货量信号进入 A2 重评
            </p>
          </div>
          <div className="mx-auto max-w-md h-2.5 rounded-full bg-[var(--surface-stone)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--clay-500)] transition-all duration-300"
              style={{ width: `${cleanProgress}%` }}
            />
          </div>
          <div className="font-mono-code text-[12px] font-bold text-[var(--clay-600)]">
            {cleanProgress}% {cleaning ? "执行中" : "完成"}
          </div>
        </EditorialCard>
      )}

      {/* STEP 4: Revival Results, Cache Savings Funnel & Export */}
      {step === 4 && results.length > 0 && (
        <div className="space-y-4">
          {/* 4-Tile Cleaning Funnel Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              {
                key: "revived_buyer" as ResultFilter,
                label: "新复活真买家 (A/B)",
                value: summary.revived,
                sub: "存活官网 + 提单货量加权",
                tone: "border-[var(--clay-border)] bg-[var(--clay-tint)]/55 text-[var(--clay-700)]",
              },
              {
                key: "merged_upgrade" as ResultFilter,
                label: "老客多源合并跃升",
                value: summary.upgraded,
                sub: "叠加提单货量 · 保留原证据",
                tone: "border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/55 text-[var(--cobalt-700)]",
              },
              {
                key: "cache_skipped" as ResultFilter,
                label: "缓存/规则零成本拦截",
                value: summary.cacheSkipped,
                sub: `省 $${summary.savedUsd.toFixed(2)} Token · 拦截同行/货代`,
                tone: "border-[var(--sage-border)] bg-[var(--sage-tint)]/65 text-[var(--sage-600)]",
              },
              {
                key: "eliminated" as ResultFilter,
                label: "淘汰死站 / B2C 小店",
                value: summary.eliminated,
                sub: "已写入 30 天黑名单防重扫",
                tone: "border-[var(--crimson-border)] bg-[var(--crimson-tint)]/55 text-[var(--crimson-600)]",
              },
            ].map((tile) => (
              <button
                key={tile.key}
                type="button"
                onClick={() => setResultFilter((cur) => (cur === tile.key ? "all" : tile.key))}
                className={cn(
                  "rounded-[9px] border p-3.5 text-left transition-all cursor-pointer",
                  tile.tone,
                  resultFilter === tile.key && "ring-2 ring-[var(--ink-primary)]"
                )}
              >
                <div className="text-[11.5px] font-semibold opacity-90">{tile.label}</div>
                <div className="mt-1 font-mono-code text-[22px] font-bold leading-none">
                  {tile.value}
                </div>
                <div className="mt-1 text-[11px] opacity-80">{tile.sub}</div>
              </button>
            ))}
          </div>

          {/* Action Toolbar */}
          <EditorialCard className="p-3.5 border-[var(--border-strong)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", `全部 (${summary.total})`],
                    ["revived_buyer", `🔥 复活真买家 (${summary.revived})`],
                    ["merged_upgrade", `⚡ 老客多源合并 (${summary.upgraded})`],
                    ["cache_skipped", `🛡️ 缓存拦截 (${summary.cacheSkipped})`],
                    ["eliminated", `🗑️ 淘汰 (${summary.eliminated})`],
                  ] as Array<[ResultFilter, string]>
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setResultFilter(k)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11.5px] font-medium cursor-pointer",
                      resultFilter === k
                        ? "bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]"
                        : "bg-white text-[var(--ink-secondary)] border-[var(--border-strong)] hover:bg-[var(--surface-stone)]"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="secondary" size="sm" onClick={handleExportCleanCsv}>
                  <Download className="h-3.5 w-3.5" />
                  导出干净 Excel CSV
                </ActionButton>
                <ActionButton
                  variant="primary"
                  size="sm"
                  disabled={committing || summary.selectedValid.length === 0}
                  onClick={() => void handleCommitToCrm()}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {committed
                    ? `已并入资产库 (${summary.selectedValid.length})`
                    : `批量并入 07 客户资产库 (${summary.selectedValid.length})`}
                </ActionButton>
                <ActionButton
                  variant="cobalt"
                  size="sm"
                  disabled={committing || summary.selectedValid.length === 0}
                  onClick={() => void handleCommitToCrm("outreach")}
                >
                  <Send className="h-3.5 w-3.5" />
                  入库并推入触达
                </ActionButton>
                <ActionButton
                  variant="secondary"
                  size="sm"
                  disabled={committing || summary.selectedValid.length === 0}
                  onClick={() => void handleCommitToCrm("radar")}
                >
                  <Radar className="h-3.5 w-3.5" />
                  加入雷达
                </ActionButton>
                <Link
                  href="/customers"
                  className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--cobalt-600)] hover:underline ml-1"
                >
                  看 07 资产库
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </EditorialCard>

          {/* Cleaned Results Table */}
          <EditorialCard className="overflow-hidden border-[var(--border-strong)]">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-[var(--border-hairline)] bg-[var(--surface-stone)]/65 text-[11px] font-semibold text-[var(--ink-muted)]">
                  <tr>
                    <th className="py-2.5 pl-4 pr-2 w-9">选</th>
                    <th className="py-2.5 px-3">公司与聚合主域</th>
                    <th className="py-2.5 px-3">评级 / 分数</th>
                    <th className="py-2.5 px-3">提单货量聚合</th>
                    <th className="py-2.5 px-3">联系人与邮箱验活</th>
                    <th className="py-2.5 pl-3 pr-4">清洗处置与原因</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] bg-white">
                  {filteredResults.map((row) => {
                    const isDead =
                      row.disposition === "cache_skipped" || row.disposition === "eliminated";
                    return (
                      <tr
                        key={row.id}
                        className={cn(
                          "hover:bg-[var(--surface-stage)]",
                          isDead && "bg-[var(--surface-stone)]/35 opacity-80"
                        )}
                      >
                        <td className="py-2.5 pl-4 pr-2">
                          <input
                            type="checkbox"
                            disabled={isDead}
                            checked={row.selected}
                            onChange={(e) =>
                              setResults((prev) =>
                                prev.map((item) =>
                                  item.id === row.id
                                    ? { ...item, selected: e.target.checked }
                                    : item
                                )
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--clay-500)] cursor-pointer disabled:opacity-40"
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-[var(--ink-primary)]">
                              {row.companyName}
                            </span>
                            {row.disposition === "merged_upgrade" && (
                              <PillBadge tone="clay" className="text-[10px]">
                                <Flame className="h-3 w-3" />
                                多源合并
                              </PillBadge>
                            )}
                          </div>
                          <div className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                            {row.rootDomain} · {row.countryCode} · {row.channelTierLabel}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <PillBadge
                            tone={
                              row.grade === "A"
                                ? "clay"
                                : row.grade === "B"
                                ? "cobalt"
                                : row.grade === "C"
                                ? "neutral"
                                : "crimson"
                            }
                            className="font-mono-code font-bold"
                          >
                            {row.grade} 级 · {row.totalScore}
                          </PillBadge>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap font-mono-code text-[11.5px] text-[var(--ink-secondary)]">
                          {row.volumeSignal}
                        </td>
                        <td className="py-2.5 px-3">
                          {row.email ? (
                            <div className="space-y-0.5">
                              <div className="text-[11.5px] font-medium text-[var(--ink-primary)]">
                                {row.contactName}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <MaskedText
                                  value={row.email}
                                  kind="email"
                                  mono
                                  className="text-[11px] text-[var(--ink-secondary)]"
                                />
                                {!isDead && <ConfidenceGateBadge score={row.emailConfidence} compact />}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--ink-muted)]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 pr-4">
                          <div className="flex items-center gap-1.5">
                            {row.disposition === "cache_skipped" && (
                              <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
                            )}
                            {row.disposition === "eliminated" && (
                              <Trash2 className="h-3.5 w-3.5 text-[var(--crimson-500)] shrink-0" />
                            )}
                            <span className="text-[11.5px] text-[var(--ink-secondary)]">
                              {row.reason}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </EditorialCard>
        </div>
      )}
    </div>
  );
}
