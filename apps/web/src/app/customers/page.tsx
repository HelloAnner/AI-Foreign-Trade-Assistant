"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  FileText,
  FolderOpen,
  Layers,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import {
  cn,
  ConfidenceGateBadge,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

const SAMPLE_CUSTOMERS = [
  {
    domain: "vortex-valves.de",
    name: "VortexValves GmbH",
    country: "德国",
    grade: "A",
    role: "品牌/贴牌商",
    dmu: "Klaus Weber · Head of Procurement",
    email: "k.weber@vortex-valves.de",
    confidence: 94,
    vies: "DE294810224 已验真",
    files: ["profile.json", "dmu-contacts.json", "pages/impressum.md", "expo/proposal-55s.pdf", "agent-traces/a2-run.jsonl"],
  },
  {
    domain: "nordic-flow.se",
    name: "NordicFlow Systems AB",
    country: "瑞典",
    grade: "A",
    role: "进口/区域总代",
    dmu: "Erik Lindqvist · Category Manager",
    email: "e.lindqvist@nordic-flow.se",
    confidence: 92,
    vies: "SE556821990101 已验真",
    files: ["profile.json", "dmu-contacts.json", "pages/products.md", "outreach/seq.json"],
  },
  {
    domain: "kestrel-fluid.co.uk",
    name: "Kestrel Fluid Engineering Ltd",
    country: "英国",
    grade: "B",
    role: "EPC/工程商",
    dmu: "James Thornton · Supply Chain Lead",
    email: "j.thornton@kestrel-fluid.co.uk",
    confidence: 88,
    vies: "UK Companies House #08419221",
    files: ["profile.json", "dmu-contacts.json", "pages/catalog-summary.md"],
  },
];

export default function CustomersPage() {
  const [selectedDomain, setSelectedDomain] = useState(SAMPLE_CUSTOMERS[0]!.domain);
  const [gradeFilter, setGradeFilter] = useState<string>("ALL");

  const active =
    SAMPLE_CUSTOMERS.find((c) => c.domain === selectedDomain) ?? SAMPLE_CUSTOMERS[0]!;

  const filtered =
    gradeFilter === "ALL"
      ? SAMPLE_CUSTOMERS
      : SAMPLE_CUSTOMERS.filter((c) => c.grade === gradeFilter);

  return (
    <div className="space-y-5 animate-reveal">
      {/* 4-Strip Visual Distribution Insights Bar (from FJM9VELK fig-sidebar-ux) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <EditorialCard className="p-4 space-y-2.5 border-[var(--cobalt-border)]">
          <div className="text-[12px] font-bold text-[var(--ink-primary)]">区域 / 国家分布</div>
          {[
            { name: "德国 (DACH)", pct: 42, color: "bg-[var(--cobalt-500)]" },
            { name: "英国 (UK)", pct: 26, color: "bg-[#5c8dc4]" },
            { name: "北欧 / 北美", pct: 19, color: "bg-[var(--border-focus)]" },
          ].map((row) => (
            <div key={row.name} className="space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <span className="text-[var(--ink-secondary)]">{row.name}</span>
                <span className="font-mono-code font-semibold">{row.pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-[var(--surface-stone)] overflow-hidden">
                <div className={`h-full rounded-full ${row.color}`} style={{ width: `${row.pct}%` }} />
              </div>
            </div>
          ))}
        </EditorialCard>

        <EditorialCard className="p-4 space-y-2.5 border-[var(--cobalt-border)]">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[var(--ink-primary)]">A / B / C 评级筛选</span>
            <button
              type="button"
              onClick={() => setGradeFilter("ALL")}
              className="text-[11px] text-[var(--cobalt-600)] hover:underline cursor-pointer"
            >
              查看全部
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1">
            {[
              { g: "A", count: 18, style: "bg-[var(--cobalt-500)] text-white border-[var(--cobalt-600)]" },
              { g: "B", count: 31, style: "bg-[var(--cobalt-tint)] text-[var(--cobalt-700)] border-[var(--cobalt-border)]" },
              { g: "C", count: 24, style: "bg-[var(--surface-stone)] text-[var(--ink-secondary)] border-[var(--border-strong)]" },
            ].map((item) => (
              <button
                key={item.g}
                type="button"
                onClick={() => setGradeFilter(gradeFilter === item.g ? "ALL" : item.g)}
                className={cn(
                  "rounded-[7px] border py-3 text-center font-mono-code text-[13px] font-bold cursor-pointer transition-transform hover:scale-[1.02]",
                  item.style,
                  gradeFilter === item.g && "ring-2 ring-[var(--ink-primary)]"
                )}
              >
                {item.g} · {item.count}
              </button>
            ))}
          </div>
        </EditorialCard>

        <EditorialCard className="p-4 space-y-2 border-[var(--cobalt-border)]">
          <div className="text-[12px] font-bold text-[var(--ink-primary)]">买方渠道角色占比</div>
          <div className="space-y-1.5 text-[12px] pt-1">
            <div className="flex justify-between">
              <span className="text-[var(--cobalt-700)] font-medium">● 品牌 / 贴牌商</span>
              <span className="font-mono-code font-bold">48%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--ink-secondary)]">● 进口 / 区域总代</span>
              <span className="font-mono-code font-semibold">34%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--ink-muted)]">● EPC / 工程商</span>
              <span className="font-mono-code">18%</span>
            </div>
          </div>
        </EditorialCard>
      </div>

      {/* Customer List + Single-Customer 360° File Folder Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-5 space-y-2.5">
          {filtered.map((c) => (
            <button
              key={c.domain}
              type="button"
              onClick={() => setSelectedDomain(c.domain)}
              className={cn(
                "w-full text-left rounded-[10px] border p-3.5 transition-all cursor-pointer",
                selectedDomain === c.domain
                  ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/45"
                  : "border-[var(--border-hairline)] bg-white hover:border-[var(--border-strong)]"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-bold text-[var(--ink-primary)]">{c.name}</span>
                <PillBadge tone={c.grade === "A" ? "cobalt" : "neutral"} className="font-mono-code">
                  {c.grade} 级
                </PillBadge>
              </div>
              <div className="mt-0.5 font-mono-code text-[11px] text-[var(--ink-muted)]">
                data/companies/{c.domain}/
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px]">
                <span className="text-[var(--ink-secondary)] truncate">{c.dmu}</span>
                <ConfidenceGateBadge score={c.confidence} compact />
              </div>
            </button>
          ))}
        </div>

        <EditorialCard className="xl:col-span-7 p-4 space-y-4 border-[var(--cobalt-border)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[15px] font-bold text-[var(--ink-primary)]">{active.name}</h3>
                <PillBadge tone="cobalt">{active.grade} 级 · {active.role}</PillBadge>
                <PillBadge tone="sage">
                  <CheckCircle2 className="h-3 w-3" />
                  {active.vies}
                </PillBadge>
              </div>
              <div className="mt-1 font-mono-code text-[11.5px] text-[var(--ink-muted)]">
                本地子夹：data/companies/{active.domain}/
              </div>
            </div>
            <PillBadge tone="neutral">D3 联调完整 360° API</PillBadge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-[8px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)]/35 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--cobalt-700)]">
                <UserCheck className="h-3.5 w-3.5" />
                采购决策人（DMU）与验活绿标
              </div>
              <div className="text-[12.5px] font-semibold text-[var(--ink-primary)]">{active.dmu}</div>
              <div className="flex items-center justify-between pt-1">
                <MaskedText value={active.email} kind="email" mono className="text-[11.5px]" />
                <ConfidenceGateBadge score={active.confidence} />
              </div>
            </div>

            <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink-primary)]">
                <FolderOpen className="h-3.5 w-3.5 text-[var(--clay-600)]" />
                公司文件夹原生资料浏览器
              </div>
              <ul className="space-y-1 font-mono-code text-[11px] text-[var(--ink-secondary)]">
                {active.files.map((f) => (
                  <li key={f} className="flex items-center gap-1.5">
                    <FileText className="h-3 w-3 text-[var(--ink-muted)]" />
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/55 px-3 py-2 text-[11.5px] text-[var(--ink-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-[var(--clay-600)]" />
              Pi Agent 推理轨迹与原文证据将在 D2/D3 写入该文件夹后自动点亮回放
            </span>
            <span className="inline-flex items-center gap-1 font-mono-code text-[var(--sage-600)]">
              <ShieldCheck className="h-3.5 w-3.5" />
              fs_read 就绪
            </span>
          </div>
        </EditorialCard>
      </div>
    </div>
  );
}
