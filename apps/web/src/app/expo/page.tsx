"use client";

import React, { useCallback, useState } from "react";
import { CheckCircle2, Globe, LayoutGrid, QrCode } from "lucide-react";
import { ExpoCardWallPanel } from "@/components/expo/ExpoCardWallPanel";
import { ExhibitorImportPanel } from "@/components/expo/ExhibitorImportPanel";
import { BoothQrPanel } from "@/components/expo/BoothQrPanel";
import { cn, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Page 05 · Scene 2 Workbench:「展会名片墙批量收割台 & 参展商导入 / 扫码 55s」
   ========================================================================== */

type ExpoTab = "card_wall" | "exhibitors" | "booth_qr";

export default function ExpoPage() {
  const [activeTab, setActiveTab] = useState<ExpoTab>("card_wall");
  const [expoName, setExpoName] = useState("Hannover Messe 2026");
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  }, []);

  const tabs: Array<{
    id: ExpoTab;
    label: string;
    badge: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: "card_wall",
      label: "展后名片墙批量收割台",
      badge: "30 张 / 3min",
      icon: LayoutGrid,
    },
    {
      id: "exhibitors",
      label: "参展商官网目录导入",
      badge: "URL / CSV",
      icon: Globe,
    },
    {
      id: "booth_qr",
      label: "微信扫码 55s 现场 Agent",
      badge: "免登录 Token",
      icon: QrCode,
    },
  ];

  return (
    <div className="space-y-4 animate-reveal">
      {/* Top Mode Switcher + Current Exhibition Context */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--border-hairline)] bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-[7px] border px-3 py-1.5 text-[12.5px] font-semibold transition-all cursor-pointer",
                  active
                    ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)]"
                    : "border-transparent bg-[var(--surface-stage)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.2 font-mono-code text-[10px]",
                    active ? "bg-[var(--clay-500)] text-white" : "bg-[var(--surface-stone)] text-[var(--ink-muted)]"
                  )}
                >
                  {tab.badge}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">当前展会批次：</span>
          <input
            type="text"
            value={expoName}
            onChange={(e) => setExpoName(e.target.value)}
            className="w-48 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1 text-[12px] font-semibold text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
          />
        </div>
      </div>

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

      {/* Active Tab Content */}
      {activeTab === "card_wall" && (
        <ExpoCardWallPanel expoName={expoName} onToast={showToast} />
      )}
      {activeTab === "exhibitors" && <ExhibitorImportPanel onToast={showToast} />}
      {activeTab === "booth_qr" && <BoothQrPanel expoName={expoName} onToast={showToast} />}
    </div>
  );
}
