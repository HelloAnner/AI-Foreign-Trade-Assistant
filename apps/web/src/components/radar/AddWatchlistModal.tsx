"use client";

import React, { useMemo, useState } from "react";
import { Globe, Plus, Radar, X } from "lucide-react";
import type { AccountGrade } from "@fta/shared";
import type { RadarEntityKind, RadarWatchlistEntry } from "@/lib/radar-outreach/types";
import { computeRadarNormalizedHash } from "@/lib/radar-outreach/engine";
import { getLocalCustomerStore } from "@/lib/expo-crm/client";
import { ActionButton, cn, PillBadge } from "@/components/ui/primitives";

interface Props {
  open: boolean;
  existingDomains: Set<string>;
  onClose: () => void;
  onAdd: (entry: RadarWatchlistEntry) => void;
}

export function AddWatchlistModal({ open, existingDomains, onClose, onAdd }: Props) {
  const [companyName, setCompanyName] = useState("");
  const [rootDomain, setRootDomain] = useState("");
  const [countryCode, setCountryCode] = useState("DE");
  const [entityKind, setEntityKind] = useState<RadarEntityKind>("key_buyer");
  const [grade, setGrade] = useState<AccountGrade>("A");
  const [cadenceHours, setCadenceHours] = useState(24);
  const [urlsText, setUrlsText] = useState("/news\n/products\n/careers");

  const crmSuggestions = useMemo(() => {
    if (!open) return [];
    return getLocalCustomerStore()
      .filter((c) => !existingDomains.has(c.rootDomain) && (c.grade === "A" || c.grade === "B"))
      .slice(0, 6);
  }, [open, existingDomains]);

  if (!open) return null;

  const normalizeDomain = (raw: string) =>
    raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0] || "";

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const dom = normalizeDomain(rootDomain);
    if (!companyName.trim() || !dom) return;

    const watchUrls = urlsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) =>
        /^https?:\/\//i.test(line)
          ? line
          : `https://${dom}${line.startsWith("/") ? line : `/${line}`}`
      );

    const now = new Date().toISOString();
    const entry: RadarWatchlistEntry = {
      id: `wl_custom_${Date.now().toString(36)}`,
      rootDomain: dom,
      companyName: companyName.trim(),
      countryCode: countryCode.toUpperCase(),
      countryLabel:
        countryCode === "DE"
          ? "德国"
          : countryCode === "GB"
          ? "英国"
          : countryCode === "US"
          ? "美国"
          : countryCode === "NL"
          ? "荷兰"
          : countryCode.toUpperCase(),
      grade,
      entityKind,
      channelTierLabel: entityKind === "competitor" ? "重点同行竞品" : "大买家目标",
      watchUrls: watchUrls.length > 0 ? watchUrls : [`https://${dom}/news`],
      cadenceHours,
      active: true,
      healthState: "healthy_unchanged",
      lastCheckedAt: now,
      nextCheckAt: new Date(Date.now() + cadenceHours * 3600 * 1000).toISOString(),
      lastHttpStatus: 200,
      lastLatencyMs: 245,
      l1HashShortCircuitCount: 1,
      l2NoiseFilteredCount: 0,
      activeAlertCount: 0,
      contentSha256: computeRadarNormalizedHash(`${dom}:${watchUrls.join(",")}`).hash,
      timezone: countryCode === "US" ? "America/New_York" : "Europe/Berlin",
      preferredLanguage: countryCode === "DE" ? "DE" : "EN",
    };

    onAdd(entry);
    setCompanyName("");
    setRootDomain("");
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 backdrop-blur-[1.5px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="加入大客户监控雷达"
    >
      <div
        className="w-full max-w-[560px] rounded-[12px] border border-[var(--border-strong)] bg-white shadow-2xl overflow-hidden animate-reveal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-[var(--clay-500)]" />
            <h3 className="text-[14.5px] font-bold text-[var(--ink-primary)]">
              加入大客户 / 同行监控 Watchlist
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {crmSuggestions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                从页面 07 客户资产库一键快选（A/B 级未盯盘）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {crmSuggestions.map((c) => (
                  <button
                    key={c.rootDomain}
                    type="button"
                    onClick={() => {
                      setCompanyName(c.companyName);
                      setRootDomain(c.rootDomain);
                      setCountryCode(c.countryCode);
                      setGrade(c.grade);
                    }}
                    className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:border-[var(--clay-500)] hover:bg-[var(--clay-tint)]/50 cursor-pointer"
                  >
                    <Plus className="h-3 w-3 text-[var(--clay-500)]" />
                    <span>{c.companyName}</span>
                    <PillBadge tone={c.grade === "A" ? "clay" : "cobalt"} className="px-1 py-0 text-[10px]">
                      {c.grade}
                    </PillBadge>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                目标企业名称 *
              </label>
              <input
                type="text"
                required
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="如：Danfoss Industrial GmbH"
                className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-1.5 text-[12.5px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                官网主域名 *
              </label>
              <div className="relative">
                <Globe className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-subtle)]" />
                <input
                  type="text"
                  required
                  value={rootDomain}
                  onChange={(e) => setRootDomain(e.target.value)}
                  placeholder="example-valves.de"
                  className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] pl-8 pr-3 py-1.5 font-mono-code text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                监控类型
              </label>
              <select
                value={entityKind}
                onChange={(e) => setEntityKind(e.target.value as RadarEntityKind)}
                className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px]"
              >
                <option value="key_buyer">A/B 核心大买家</option>
                <option value="competitor">重点同行竞品</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                国家代码 / 评级
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                  className="w-1/2 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1.5 font-mono-code text-[12px] uppercase"
                />
                <select
                  value={grade}
                  onChange={(e) => setGrade(e.target.value as AccountGrade)}
                  className="w-1/2 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1.5 text-[12px]"
                >
                  <option value="A">A 级</option>
                  <option value="B">B 级</option>
                  <option value="C">C 级</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
                巡检周期
              </label>
              <select
                value={cadenceHours}
                onChange={(e) => setCadenceHours(Number(e.target.value))}
                className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px]"
              >
                <option value={12}>每 12 小时</option>
                <option value={24}>每 24 小时（推荐）</option>
                <option value={48}>每 48 小时</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
              高信号监控路径（每行 1 个，推荐 2–4 个路径）
            </label>
            <textarea
              rows={3}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              className={cn(
                "w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-3 py-2 font-mono-code text-[12px] focus:border-[var(--clay-500)] focus:bg-white focus:outline-none"
              )}
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <ActionButton type="button" variant="secondary" onClick={onClose}>
              取消
            </ActionButton>
            <ActionButton type="submit" variant="primary">
              <Plus className="h-3.5 w-3.5" />
              加入 Watchlist 并启用巡检
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}
