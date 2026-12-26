"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Globe,
  Loader2,
  Mail,
  PlugZap,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Webhook,
  XCircle,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { useDemoMask } from "@/contexts/demo-mask-context";
import { testProviderConnection } from "@/lib/ui/api-client";
import type { ProviderEndpoint, ProviderHubConfig } from "@/lib/ui/types";
import {
  ActionButton,
  cn,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";

const GROUP_META: Array<{
  title: string;
  desc: string;
  categories: ProviderEndpoint["category"][];
  icon: React.ComponentType<{ className?: string }>;
  accent: "clay" | "cobalt" | "sage";
}> = [
  {
    title: "大模型多 Provider 路由池（基于 pi-ai）",
    desc: "按岗位分派快筛模型与强推理模型，单节点触发 429 自动故障切换。",
    categories: ["llm"],
    icon: Cpu,
    accent: "clay",
  },
  {
    title: "搜索与网页抓取多 Provider 池（零本地 Playwright）",
    desc: "按五步递增检索顺序调用：TinySearch（搜）→ TinyFetch（清洗）→ TinyAgent（Top 15% 难站升阶）。",
    categories: ["search", "fetch", "agent"],
    icon: Globe,
    accent: "cobalt",
  },
  {
    title: "触达发信、IMAP 回信熔断、飞书与 Reacher 验活",
    desc: "85/55 验活闸门叠加发信节流与 90s IMAP 轮询熔断，所有凭证以 AES-256-GCM 密文落盘。",
    categories: ["smtp", "imap", "webhook", "verifier"],
    icon: Mail,
    accent: "sage",
  },
];

function StatusPill({ status, latencyMs }: { status: ProviderEndpoint["status"]; latencyMs?: number }) {
  if (status === "testing") {
    return (
      <PillBadge tone="cobalt" className="font-mono-code">
        <Loader2 className="h-3 w-3 animate-spin" />
        测活中…
      </PillBadge>
    );
  }
  if (status === "connected") {
    return (
      <PillBadge tone="sage" className="font-mono-code">
        <CheckCircle2 className="h-3 w-3" />
        已连通 {latencyMs ? `${latencyMs}ms` : ""}
      </PillBadge>
    );
  }
  if (status === "degraded") {
    return (
      <PillBadge tone="amber">
        <AlertTriangle className="h-3 w-3" />
        平滑降级
      </PillBadge>
    );
  }
  if (status === "error") {
    return (
      <PillBadge tone="crimson">
        <XCircle className="h-3 w-3" />
        连通异常
      </PillBadge>
    );
  }
  return <PillBadge tone="neutral">待检测</PillBadge>;
}

export default function ProvidersPage() {
  const { providers, updateProviders, saving } = useWorkspace();
  const { masked, maskInlineText } = useDemoMask();

  const [draft, setDraft] = useState<ProviderHubConfig>(providers);
  const [syncedAt, setSyncedAt] = useState(providers.updatedAt);
  const [testingAll, setTestingAll] = useState(false);

  useEffect(() => {
    if (providers.updatedAt !== syncedAt) {
      setDraft(providers);
      setSyncedAt(providers.updatedAt);
    }
  }, [providers, syncedAt]);

  const updateOne = (id: string, patch: Partial<ProviderEndpoint>) => {
    setDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const runTestSingle = async (endpoint: ProviderEndpoint) => {
    updateOne(endpoint.id, { status: "testing" });
    const res = await testProviderConnection(endpoint);
    const updated: ProviderHubConfig = {
      ...draft,
      providers: draft.providers.map((p) =>
        p.id === endpoint.id
          ? {
              ...p,
              status: res.status,
              latencyMs: res.latencyMs,
              diagnostic: res.diagnostic,
              lastTestedAt: new Date().toISOString(),
            }
          : p
      ),
    };
    setDraft(updated);
    await updateProviders(updated, true);
  };

  const runTestAll = async () => {
    setTestingAll(true);
    try {
      let current = { ...draft };
      for (const ep of current.providers) {
        setDraft((prev) => ({
          ...prev,
          providers: prev.providers.map((p) => (p.id === ep.id ? { ...p, status: "testing" } : p)),
        }));
        const res = await testProviderConnection(ep);
        current = {
          ...current,
          providers: current.providers.map((p) =>
            p.id === ep.id
              ? {
                  ...p,
                  status: res.status,
                  latencyMs: res.latencyMs,
                  diagnostic: res.diagnostic,
                  lastTestedAt: new Date().toISOString(),
                }
              : p
          ),
        };
        setDraft(current);
      }
      await updateProviders(current, true);
    } finally {
      setTestingAll(false);
    }
  };

  const totalUsedUsd = draft.providers.reduce((sum, p) => sum + (p.dailyUsedUsd || 0), 0);

  return (
    <div className="space-y-5 animate-reveal">
      {/* Top Action & Guardrail Header */}
      <EditorialCard className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15.5px] font-bold text-[var(--ink-primary)]">
              多 Provider 接口路由与全通道连通性体检中心
            </h2>
            <PillBadge tone="sage" className="font-mono-code">
              <ShieldCheck className="h-3 w-3" />
              AES-256-GCM 密文落盘
            </PillBadge>
            <PillBadge tone="neutral" className="font-mono-code">
              今日已耗 ${totalUsedUsd.toFixed(2)} / 上限 ${draft.searchDailyBudgetCapUsd.toFixed(2)}
            </PillBadge>
          </div>
          <p className="text-[12.5px] text-[var(--ink-muted)]">
            彻底移除本地 Playwright 浏览器池，全部搜索、清洗与云端难站抓取通过热插拔 Provider 接口完成并受日预算硬熔断保护。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <ActionButton
            variant="secondary"
            size="md"
            disabled={testingAll}
            onClick={() => void runTestAll()}
          >
            {testingAll ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {testingAll ? "全通道测活中…" : "一键全通道测活"}
          </ActionButton>
          <ActionButton
            variant="primary"
            size="md"
            disabled={saving}
            onClick={() => void updateProviders(draft, true)}
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "加密保存中…" : "保存配置"}
          </ActionButton>
        </div>
      </EditorialCard>

      {/* Global Guardrails Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <EditorialCard className="p-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">429 自动故障切换</div>
            <div className="mt-0.5 text-[13px] font-bold text-[var(--ink-primary)]">
              {draft.llmFallbackOn429 ? "已启用多模型兜底" : "已关闭"}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDraft((p) => ({ ...p, llmFallbackOn429: !p.llmFallbackOn429 }))}
            className={cn(
              "h-5 w-9 rounded-full p-0.5 transition-colors cursor-pointer",
              draft.llmFallbackOn429 ? "bg-[var(--sage-500)]" : "bg-[var(--border-strong)]"
            )}
            aria-label="切换 429 自动故障切换"
          >
            <span
              className={cn(
                "block h-4 w-4 rounded-full bg-white transition-transform",
                draft.llmFallbackOn429 ? "translate-x-4" : "translate-x-0"
              )}
            />
          </button>
        </EditorialCard>

        <EditorialCard className="p-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">单箱日发信红线</div>
            <div className="mt-0.5 font-mono-code text-[13.5px] font-bold text-[var(--ink-primary)]">
              {draft.smtpDailyLimitPerBox} 封 / 日
            </div>
          </div>
          <input
            type="number"
            min={10}
            max={80}
            value={draft.smtpDailyLimitPerBox}
            onChange={(e) =>
              setDraft((p) => ({ ...p, smtpDailyLimitPerBox: Number(e.target.value) }))
            }
            className="w-16 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1 font-mono-code text-[12px] text-right"
          />
        </EditorialCard>

        <EditorialCard className="p-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">随机节流抖动间隔</div>
            <div className="mt-0.5 font-mono-code text-[13.5px] font-bold text-[var(--ink-primary)]">
              {draft.smtpJitterMinSec}s – {draft.smtpJitterMaxSec}s
            </div>
          </div>
          <PillBadge tone="sage">防垃圾箱</PillBadge>
        </EditorialCard>

        <EditorialCard className="p-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">每日搜索/抓取硬熔断</div>
            <div className="mt-0.5 font-mono-code text-[13.5px] font-bold text-[var(--ink-primary)]">
              ${draft.searchDailyBudgetCapUsd} USD
            </div>
          </div>
          <input
            type="number"
            min={1}
            max={200}
            value={draft.searchDailyBudgetCapUsd}
            onChange={(e) =>
              setDraft((p) => ({ ...p, searchDailyBudgetCapUsd: Number(e.target.value) }))
            }
            className="w-16 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2 py-1 font-mono-code text-[12px] text-right"
          />
        </EditorialCard>
      </div>

      {/* Grouped Provider Cards */}
      {GROUP_META.map((group) => {
        const Icon = group.icon;
        const list = draft.providers.filter((p) => group.categories.includes(p.category));
        return (
          <div key={group.title} className="space-y-2.5">
            <div className="flex items-center gap-2 pt-1">
              <span
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-[6px]",
                  group.accent === "clay"
                    ? "bg-[var(--clay-tint)] text-[var(--clay-600)]"
                    : group.accent === "cobalt"
                    ? "bg-[var(--cobalt-tint)] text-[var(--cobalt-600)]"
                    : "bg-[var(--sage-tint)] text-[var(--sage-600)]"
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </span>
              <div>
                <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">{group.title}</h3>
                <p className="text-[11.5px] text-[var(--ink-muted)]">{group.desc}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {list.map((ep) => (
                <EditorialCard
                  key={ep.id}
                  className={cn(
                    "p-4 space-y-3",
                    !ep.enabled && "opacity-75 bg-[var(--surface-stage)]"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-bold text-[var(--ink-primary)] truncate">
                          {ep.name}
                        </span>
                      </div>
                      {ep.roleAssignment && (
                        <div className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                          {ep.roleAssignment}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusPill status={ep.status} latencyMs={ep.latencyMs} />
                      <button
                        type="button"
                        onClick={() => updateOne(ep.id, { enabled: !ep.enabled })}
                        className={cn(
                          "h-5 w-9 rounded-full p-0.5 transition-colors cursor-pointer",
                          ep.enabled ? "bg-[var(--ink-primary)]" : "bg-[var(--border-strong)]"
                        )}
                        aria-label={`启用 ${ep.name}`}
                      >
                        <span
                          className={cn(
                            "block h-4 w-4 rounded-full bg-white transition-transform",
                            ep.enabled ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                        Endpoint / Host
                      </label>
                      {masked &&
                      (ep.category === "webhook" ||
                        ep.category === "smtp" ||
                        ep.category === "imap" ||
                        /hook|webhook|ethereal/i.test(ep.baseUrl)) ? (
                        <div className="flex h-[32px] items-center rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-tint)] px-2.5 text-[11.5px] overflow-hidden">
                          <MaskedText
                            value={ep.baseUrl}
                            kind={ep.category === "webhook" ? "webhook" : "domain"}
                            mono
                            className="truncate"
                          />
                        </div>
                      ) : (
                        <input
                          type="text"
                          value={ep.baseUrl}
                          onChange={(e) => updateOne(ep.id, { baseUrl: e.target.value })}
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[11.5px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                        {ep.category === "smtp" || ep.category === "imap" ? "端口 / 加密方式" : "模型 / 模式标识"}
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={ep.modelOrPort}
                          onChange={(e) => updateOne(ep.id, { modelOrPort: e.target.value })}
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[11.5px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                        />
                        {ep.category === "smtp" && (
                          <select
                            value={ep.encryption || "SSL_465"}
                            onChange={(e) =>
                              updateOne(ep.id, {
                                encryption: e.target.value as ProviderEndpoint["encryption"],
                                modelOrPort: e.target.value === "SSL_465" ? "465" : "587",
                              })
                            }
                            aria-label="SMTP 加密方式"
                            className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-1.5 font-mono-code text-[11px]"
                          >
                            <option value="SSL_465">SSL 465</option>
                            <option value="STARTTLS_587">TLS 587</option>
                          </select>
                        )}
                      </div>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                        API Key / 授权码（录屏脱敏模式自动遮罩）
                      </label>
                      {masked ? (
                        <div className="flex h-[32px] items-center rounded-[6px] border border-[var(--amber-border)] bg-[var(--amber-tint)] px-2.5 text-[12px]">
                          <MaskedText value={ep.apiKeyOrSecret} kind="secret" mono />
                        </div>
                      ) : (
                        <input
                          type="password"
                          value={ep.apiKeyOrSecret}
                          onChange={(e) => updateOne(ep.id, { apiKeyOrSecret: e.target.value })}
                          className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 font-mono-code text-[11.5px] focus:border-[var(--cobalt-500)] focus:bg-white focus:outline-none"
                        />
                      )}
                    </div>
                  </div>

                  {/* Diagnostic footer & single test button */}
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
                    <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)] min-w-0">
                      <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                      <span
                        className="truncate"
                        title={masked ? undefined : ep.diagnostic}
                      >
                        {ep.diagnostic
                          ? maskInlineText(ep.diagnostic)
                          : "点击右侧测试连通性与诊断返回"}
                      </span>
                    </div>
                    <ActionButton
                      variant="secondary"
                      size="sm"
                      disabled={ep.status === "testing"}
                      onClick={() => void runTestSingle(ep)}
                      className="shrink-0"
                    >
                      <PlugZap className="h-3 w-3" />
                      测试连通
                    </ActionButton>
                  </div>
                </EditorialCard>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
