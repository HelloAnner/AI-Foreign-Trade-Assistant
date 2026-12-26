"use client";

import React, { useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  Flame,
  Globe,
  Link2,
  Loader2,
  Send,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { ExhibitorRow } from "@/lib/expo-crm/types";
import { SAMPLE_EXHIBITOR_PRESETS } from "@/lib/expo-crm/sample-datasets";
import {
  importExhibitorsToWorkspace,
  scrapeExhibitorsViaBackend,
} from "@/lib/expo-crm/client";
import {
  getCountryLabel,
  normalizeDomainFromInput,
  parseCsvText,
} from "@/lib/expo-crm/merge-engine";
import {
  ActionButton,
  cn,
  EditorialCard,
  PillBadge,
} from "@/components/ui/primitives";

/* ==========================================================================
   Page 05 · Tab B:「国外展会参展商目录 URL / Excel 导入页」
   Implements VDGS9D6Q Sec 2.2:
   - Paste any overseas exhibitor directory URL (Valve World, Hannover Messe...)
   - 3-tier probing status: TinyFetch/JSON-LD -> TinyAgent (<=5 steps, <=100 cap) -> Excel/CSV
   - Missing-website auto-enrichment + existing customer domain match highlight
   - Batch push selected exhibitors into A2/A3 deep enrichment & Page 07 CRM
   ========================================================================== */

export function ExhibitorImportPanel({
  onToast,
}: {
  onToast: (msg: string) => void;
}) {
  const [directoryUrl, setDirectoryUrl] = useState(SAMPLE_EXHIBITOR_PRESETS[0]!.url);
  const [expoLabel, setExpoLabel] = useState(SAMPLE_EXHIBITOR_PRESETS[0]!.label);
  const [probing, setProbing] = useState(false);
  const [probePhase, setProbePhase] = useState<string>("");
  const [rows, setRows] = useState<ExhibitorRow[]>([]);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const runDirectoryExtraction = async (presetId?: string) => {
    const preset = presetId
      ? SAMPLE_EXHIBITOR_PRESETS.find((p) => p.id === presetId)
      : undefined;
    const targetUrl = (preset?.url || directoryUrl).trim();
    const targetLabel = preset?.label || expoLabel || "Overseas Trade Show Exhibitors";

    setDirectoryUrl(targetUrl);
    setExpoLabel(targetLabel);
    setProbing(true);
    setRows([]);
    setProbePhase("1/3 正在调用后端三阶参展商目录抓取器（JSON-LD / HTML 表格 / TinyAgent）…");

    const liveRes = await scrapeExhibitorsViaBackend({
      url: targetUrl,
      expoName: targetLabel,
      maxExhibitors: 50,
    });

    if (liveRes.ok && liveRes.rows.length > 0) {
      setRows(liveRes.rows);
      setProbing(false);
      setProbePhase("");
      onToast(
        `后端实网抽取「${targetLabel}」成功（${liveRes.strategy}）：共 ${liveRes.rows.length} 家参展商，已写入客户库`
      );
      return;
    }

    if (preset) {
      setRows(preset.rows.map((r) => ({ ...r })));
      setProbing(false);
      setProbePhase("");
      onToast(
        `实时抓取受限（${!liveRes.ok ? liveRes.error : "0 条"}），已回退加载「${preset.label}」演示展商目录 ${preset.rows.length} 家`
      );
      return;
    }

    setProbing(false);
    setProbePhase("");
    onToast(`展商目录抓取失败：${!liveRes.ok ? liveRes.error : "未提取到有效参展商"}`);
  };

  const handleUploadExhibitorCsv = async (file: File) => {
    setProbing(true);
    setProbePhase(`正在上传 ${file.name} 至后端参展商 Excel/CSV 抽取管线…`);
    const liveRes = await scrapeExhibitorsViaBackend({
      file,
      expoName: `组委会导入表 · ${file.name}`,
      maxExhibitors: 100,
    });
    setProbing(false);
    setProbePhase("");
    if (liveRes.ok && liveRes.rows.length > 0) {
      setExpoLabel(`组委会导入表 · ${file.name}`);
      setRows(liveRes.rows);
      onToast(`后端已解析并入库展商名单 ${liveRes.rows.length} 家`);
      return;
    }
    const text = await file.text();
    const parsed = parseCsvText(text, file.name);
    if (parsed.rows.length === 0) {
      onToast("未在文件中解析出有效展商数据行");
      return;
    }
    const mapped: ExhibitorRow[] = parsed.rows.slice(0, 100).map((r, i) => {
      const companyName = r[0] || `Exhibitor #${i + 1}`;
      const boothNo = r[1] || `Hall ${1 + (i % 6)} · B${10 + i}`;
      const cc = (r[2] || "DE").slice(0, 2).toUpperCase();
      const website = r[3] || "";
      const rootDomain = normalizeDomainFromInput(website);
      return {
        id: `csv_exh_${i}`,
        companyName,
        boothNo,
        countryCode: cc,
        countryLabel: getCountryLabel(cc),
        category: r[4] || "Industrial Valves & Flow Control",
        websiteUrl: website || (rootDomain ? `https://${rootDomain}` : ""),
        rootDomain,
        domainSource: rootDomain ? "directory_listed" : "unresolved",
        matchedExisting: false,
        selected: cc !== "CN",
        enrichmentStatus: "pending",
        estimatedGrade: cc === "CN" ? "D" : "B",
      };
    });
    setExpoLabel(`组委会导入表 · ${file.name}`);
    setRows(mapped);
    onToast(`已解析展商名单 ${mapped.length} 家，可直接批量送入 A2/A3 背调`);
  };

  const selectedCount = rows.filter((r) => r.selected).length;

  const handleCommitExhibitors = async () => {
    if (selectedCount === 0) return;
    setImporting(true);
    try {
      const res = await importExhibitorsToWorkspace(rows, expoLabel);
      setRows((prev) =>
        prev.map((r) => (r.selected ? { ...r, enrichmentStatus: "enriched" } : r))
      );
      onToast(
        `已将 ${res.importedCount} 家参展商送入 A2/A3 背调并并入 07 客户资产库（含 ${res.upgradedCount} 家多源合并）`
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* URL / File Launcher */}
      <EditorialCard className="p-5 space-y-4 border-[var(--border-strong)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Link2 className="h-4 w-4 text-[var(--cobalt-600)]" />
              <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                国外展会参展商网页目录 URL / 组委会表格双模抓取
              </h2>
              <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                TinyFetch → TinyAgent ≤5 步 · 上限 100 家
              </PillBadge>
            </div>
            <p className="text-[12.5px] text-[var(--ink-muted)]">
              无需写死单个展会爬虫：粘贴 Valve World、Hannover Messe、Electronica 等官方展商目录 URL，自动提取公司名、展位号、国家与官网并成批送入 S2 背调。
            </p>
          </div>
          <div>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.tsv,.txt"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadExhibitorCsv(f);
                e.target.value = "";
              }}
            />
            <ActionButton variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
              <FileSpreadsheet className="h-3.5 w-3.5" />
              导入组委会 CSV 展商表
            </ActionButton>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={directoryUrl}
            onChange={(e) => setDirectoryUrl(e.target.value)}
            placeholder="粘贴国外展会官方参展商目录 URL，例如 https://www.valveworldexpo.com/..."
            className="flex-1 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-2 font-mono-code text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
          />
          <ActionButton
            variant="cobalt"
            size="md"
            disabled={probing || !directoryUrl.trim()}
            onClick={() => runDirectoryExtraction()}
          >
            {probing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                三阶探测抽取中…
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                抓取参展商目录
              </>
            )}
          </ActionButton>
        </div>

        {/* Preset Directory Quick Chips */}
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <span className="text-[var(--ink-muted)]">真实展会目录示例：</span>
          {SAMPLE_EXHIBITOR_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => runDirectoryExtraction(preset.id)}
              className="rounded-full border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/60 px-2.5 py-0.5 text-[var(--cobalt-700)] font-medium hover:bg-[var(--cobalt-tint)] cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>

        {probing && (
          <div className="flex items-center gap-2 rounded-[7px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/45 px-3 py-2 text-[12px] text-[var(--cobalt-700)] font-medium">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            {probePhase}
          </div>
        )}
      </EditorialCard>

      {/* Extracted Exhibitor Table */}
      {rows.length > 0 && (
        <EditorialCard className="overflow-hidden border-[var(--border-strong)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-stage)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">{expoLabel}</span>
              <PillBadge tone="cobalt" className="font-mono-code">
                共 {rows.length} 家参展商
              </PillBadge>
              <PillBadge tone="clay" className="font-mono-code">
                命中老客库 {rows.filter((r) => r.matchedExisting).length} 家
              </PillBadge>
            </div>
            <div className="flex items-center gap-2">
              <ActionButton
                variant="secondary"
                size="sm"
                onClick={() =>
                  setRows((prev) =>
                    prev.map((r) => ({ ...r, selected: r.countryCode !== "CN" }))
                  )
                }
              >
                全选海外展商（剔除同行）
              </ActionButton>
              <ActionButton
                variant="primary"
                size="sm"
                disabled={selectedCount === 0 || importing}
                onClick={() => void handleCommitExhibitors()}
              >
                <Send className="h-3.5 w-3.5" />
                {importing
                  ? "正在送入背调并合流…"
                  : `批量送入 S2 背调并入资产库 (${selectedCount})`}
              </ActionButton>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[var(--border-hairline)] bg-[var(--surface-stone)]/60 text-[11px] font-semibold text-[var(--ink-muted)]">
                <tr>
                  <th className="py-2.5 pl-4 pr-2 w-9">选</th>
                  <th className="py-2.5 px-3">参展商公司与主域</th>
                  <th className="py-2.5 px-3">展位号</th>
                  <th className="py-2.5 px-3">国家</th>
                  <th className="py-2.5 px-3">展出品类</th>
                  <th className="py-2.5 px-3">官网补全与老客合并</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] bg-white">
                {rows.map((row) => {
                  const isPeer = row.countryCode === "CN";
                  return (
                    <tr
                      key={row.id}
                      className={cn(
                        "transition-colors hover:bg-[var(--surface-stage)]",
                        isPeer && "bg-[var(--crimson-tint)]/35 opacity-80"
                      )}
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, selected: e.target.checked } : r
                              )
                            )
                          }
                          className="h-3.5 w-3.5 accent-[var(--clay-500)] cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[var(--ink-primary)]">{row.companyName}</div>
                        <a
                          href={row.websiteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--cobalt-600)] hover:underline"
                        >
                          <Globe className="h-3 w-3" />
                          {row.rootDomain || "未解析"}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </td>
                      <td className="py-2.5 px-3 font-mono-code text-[11.5px] text-[var(--ink-secondary)]">
                        {row.boothNo}
                      </td>
                      <td className="py-2.5 px-3">
                        <PillBadge tone={isPeer ? "crimson" : "neutral"} className="text-[10.5px]">
                          {row.countryLabel}
                        </PillBadge>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--ink-secondary)]">{row.category}</td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.domainSource === "search_enriched" && (
                            <PillBadge tone="cobalt" className="text-[10px]">
                              A1 搜索补全官网
                            </PillBadge>
                          )}
                          {row.matchedExisting && (
                            <PillBadge tone="clay" className="text-[10px]">
                              <Flame className="h-3 w-3" />
                              命中老客 ({row.existingGrade}级) · 自动合并
                            </PillBadge>
                          )}
                          {isPeer && (
                            <PillBadge tone="crimson" className="text-[10px]">
                              <ShieldAlert className="h-3 w-3" />
                              同行工厂预警 · 默认不选
                            </PillBadge>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right">
                        {row.enrichmentStatus === "enriched" ? (
                          <PillBadge tone="sage" className="text-[10.5px]">
                            <CheckCircle2 className="h-3 w-3" />
                            已并入资产库
                          </PillBadge>
                        ) : (
                          <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                            待送入 S2
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </EditorialCard>
      )}
    </div>
  );
}
