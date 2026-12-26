"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Layers } from "lucide-react";
import { EditorialCard, PillBadge } from "@/components/ui/primitives";

export function ModuleStageShell({
  moduleNum,
  title,
  sprintDay,
  agentLabel,
  description,
  capabilities,
  dataPath,
}: {
  moduleNum: string;
  title: string;
  sprintDay: string;
  agentLabel: string;
  description: string;
  capabilities: string[];
  dataPath: string;
}) {
  return (
    <div className="space-y-4 animate-reveal">
      <EditorialCard className="p-6 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <PillBadge tone="cobalt" className="font-mono-code">
            页面 {moduleNum}
          </PillBadge>
          <PillBadge tone="clay">{agentLabel}</PillBadge>
          <PillBadge tone="neutral" className="font-mono-code">
            排期：{sprintDay}
          </PillBadge>
          <PillBadge tone="sage" className="font-mono-code">
            {dataPath}
          </PillBadge>
        </div>

        <div>
          <h2 className="text-[19px] font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
            {title}
          </h2>
          <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
            {description}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
          {capabilities.map((cap) => (
            <div
              key={cap}
              className="flex items-start gap-2 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-3 text-[12.5px] text-[var(--ink-secondary)]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sage-600)]" />
              <span>{cap}</span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)]">
            <Layers className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
            壳层路由与 Design System 已就绪；请先在 02/03 配齐我方画像与 DMU 标尺
          </span>
          <div className="flex items-center gap-2">
            <Link
              href="/company"
              className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--clay-border)] bg-[var(--clay-tint)] px-3 py-1.5 text-[12px] font-semibold text-[var(--clay-700)] hover:bg-[var(--clay-500)] hover:text-white transition-colors"
            >
              02 · 我方企业画像 <ArrowRight className="h-3 w-3" />
            </Link>
            <Link
              href="/icp"
              className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--cobalt-border)] bg-[var(--cobalt-tint)] px-3 py-1.5 text-[12px] font-semibold text-[var(--cobalt-700)] hover:bg-[var(--cobalt-500)] hover:text-white transition-colors"
            >
              03 · 目标客群与 DMU <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </EditorialCard>
    </div>
  );
}
