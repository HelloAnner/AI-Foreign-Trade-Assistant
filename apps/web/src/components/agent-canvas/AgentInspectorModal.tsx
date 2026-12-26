"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Code2,
  Cpu,
  FileCode2,
  FolderOpen,
  Terminal,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type { AgentId, AgentRuntimeStatus, AgentStepRecord } from "@/lib/hunter/types";
import {
  AGENT_INSPECTOR_SPECS,
  BENCHMARK_QUALIFIED_BUYERS,
  SAMPLE_WORKSPACE_FILES,
} from "@/lib/hunter/demo-scenarios";
import { AGENT_STATE_VISUALS } from "./AgentTopologyCanvas";
import { cn, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Agent Inspector Modal (WDWNFAXK Section 5.3)
   Clicked from any A1–A6 node on Page 01 Hero or Page 04 Compact Topology Bar
   3 Tabs:
     1) 步进明细流 (agent-steps/<agentId>.jsonl live tailing)
     2) 提示词与工具 (5-part System Prompt + Mounted Toolset)
     3) 落盘文件直览 (Clickable inline Markdown / JSON viewer)
   ========================================================================== */

interface Props {
  agentId: AgentId | null;
  status: AgentRuntimeStatus | null;
  steps: AgentStepRecord[];
  onClose: () => void;
}

export function AgentInspectorModal({ agentId, status, steps, onClose }: Props) {
  const [activeTab, setActiveTab] = useState<"steps" | "prompt" | "files">("steps");
  const [reverseOrder, setReverseOrder] = useState(true);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [remoteSteps, setRemoteSteps] = useState<AgentStepRecord[] | null>(null);

  // Try fetching live JSONL steps from backend if runId exists (WDWNFAXK Section 5.3)
  useEffect(() => {
    setRemoteSteps(null);
    if (!agentId || !status?.runId) return;
    let active = true;
    fetch(
      `/api/runs/${encodeURIComponent(status.runId)}/agents/${encodeURIComponent(agentId)}/steps`,
      { credentials: "include" }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data && Array.isArray(data.steps) && data.steps.length > 0) {
          setRemoteSteps(data.steps as AgentStepRecord[]);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentId, status?.runId]);

  // ESC to close
  useEffect(() => {
    if (!agentId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentId, onClose]);

  const effectiveSteps = useMemo(() => {
    const merged = remoteSteps && remoteSteps.length > steps.length ? remoteSteps : steps;
    return reverseOrder ? [...merged].reverse() : merged;
  }, [remoteSteps, steps, reverseOrder]);

  const writtenFiles = useMemo(() => {
    const set = new Set<string>();
    effectiveSteps.forEach((s) => s.writtenFiles.forEach((f) => set.add(f)));
    if (agentId === "A1") {
      set.add("data/runs/run_de_valves/query-pack.json");
      set.add("data/cache/scanned-domains.jsonl");
    } else if (agentId === "A2") {
      set.add("data/companies/vortex-valves.de/pages/impressum.md");
      set.add("data/companies/vortex-valves.de/profile.json");
      set.add("data/companies/rheintech-armaturen.de/profile.json");
    } else if (agentId === "A3") {
      set.add("data/companies/vortex-valves.de/dmu-contacts.json");
    }
    return Array.from(set);
  }, [effectiveSteps, agentId]);

  useEffect(() => {
    if (writtenFiles.length > 0 && (!selectedFile || !writtenFiles.includes(selectedFile))) {
      setSelectedFile(writtenFiles[0] ?? null);
    }
  }, [writtenFiles, selectedFile]);

  if (!agentId || !status) return null;

  const spec = AGENT_INSPECTOR_SPECS[agentId];
  const vis = AGENT_STATE_VISUALS[status.state];

  const resolveFilePreview = (filePath: string | null) => {
    if (!filePath) return null;
    if (SAMPLE_WORKSPACE_FILES[filePath]) return SAMPLE_WORKSPACE_FILES[filePath];
    const domainMatch = /^data\/companies\/([^/]+)\/(.+)$/.exec(filePath);
    if (domainMatch?.[1] && domainMatch[2]) {
      const buyer = BENCHMARK_QUALIFIED_BUYERS.find((b) => b.domain === domainMatch[1]);
      if (buyer) {
        if (domainMatch[2] === "profile.json") {
          return {
            lang: "json" as const,
            content: JSON.stringify(
              {
                rootDomain: buyer.domain,
                companyName: buyer.companyName,
                countryCode: buyer.countryCode,
                vatNumber: buyer.vatNumber ?? null,
                channelTier: buyer.channelTier,
                tier: buyer.tier,
                scores: buyer.scores,
                fetchMode: buyer.fetchMode,
                oemSignals: buyer.oemSignals,
                icebreakerLine: buyer.icebreakerLine,
                evidenceCount: buyer.evidenceClaims.length,
              },
              null,
              2
            ),
          };
        }
        if (domainMatch[2] === "dmu-contacts.json") {
          return {
            lang: "json" as const,
            content: JSON.stringify(
              { rootDomain: buyer.domain, contacts: buyer.contacts },
              null,
              2
            ),
          };
        }
        if (domainMatch[2].endsWith(".md")) {
          const excerpts = buyer.evidenceClaims
            .map((e) => `### ${e.claim}\n- Source: ${e.sourceUrl}\n> ${e.rawExcerpt}`)
            .join("\n\n");
          return {
            lang: "markdown" as const,
            content: `# Cached Page Snapshot — ${buyer.companyName}\n\n- Domain: ${buyer.domain}\n- VAT: ${buyer.vatNumber ?? "N/A"}\n- Registry: ${buyer.registrySource ?? "Impressum"}\n\n${excerpts}`,
          };
        }
      }
    }
    return {
      lang: filePath.endsWith(".md") ? ("markdown" as const) : ("json" as const),
      content: `// 文件路径: ${filePath}\n// 状态: 已通过 DomainMutex 原子落盘（tmp → fs.rename）\n// 运行任务: ${status.runId ?? "standalone"}`,
    };
  };

  const filePreview = resolveFilePreview(selectedFile);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 backdrop-blur-[2px] p-4 animate-reveal"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${agentId} ${spec.nameZh} 运行透视弹窗`}
    >
      <div
        className="w-full max-w-[920px] max-h-[84vh] flex flex-col rounded-[12px] border border-[var(--border-strong)] bg-[var(--canvas-bg)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] bg-[var(--surface-card)] px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] bg-[var(--ink-primary)] font-mono-code text-[14px] font-bold text-[#faf9f5]">
              {agentId}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15.5px] font-bold text-[var(--ink-primary)]">
                  {agentId} · {spec.nameZh} 运行透视弹窗
                </h3>
                <PillBadge tone={vis.badgeTone} className="font-mono-code">
                  {vis.label}
                </PillBadge>
                <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                  步数 {status.stepIndex}/{status.maxSteps} · 耗时 {(status.elapsedMs / 1000).toFixed(1)}s · $
                  {status.costUsd.toFixed(4)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                <span>{spec.subtitle}</span>
                {status.activeDomain && (
                  <>
                    <span className="text-[var(--border-strong)]">|</span>
                    <span className="font-mono-code text-[11.5px] text-[var(--cobalt-600)]">
                      当前目标: {status.activeDomain}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] text-[var(--ink-muted)] hover:bg-[var(--surface-stone)] hover:text-[var(--ink-primary)] cursor-pointer"
            aria-label="关闭透视弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-stone)]/60 px-5 py-2">
          <div className="flex items-center gap-1.5">
            {[
              { id: "steps" as const, label: `步进明细流 (${effectiveSteps.length})`, icon: Terminal },
              { id: "prompt" as const, label: `提示词与工具 (${spec.tools.length})`, icon: Wrench },
              { id: "files" as const, label: `落盘文件直览 (${writtenFiles.length})`, icon: FolderOpen },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[7px] border px-3 py-1.5 text-[12px] font-semibold transition-all cursor-pointer",
                    active
                      ? "bg-white border-[var(--border-strong)] text-[var(--ink-primary)] shadow-2xs"
                      : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline-flex items-center gap-1.5 font-mono-code text-[11px] text-[var(--ink-muted)]">
            <Cpu className="h-3 w-3" />
            data/runtime/agents/{agentId}/status.json
          </span>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === "steps" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-mono-code text-[11.5px] text-[var(--ink-muted)]">
                  事实源: data/runs/{status.runId ?? "<runId>"}/agent-steps/{agentId}.jsonl
                </span>
                <button
                  type="button"
                  onClick={() => setReverseOrder((v) => !v)}
                  className="text-[11.5px] font-medium text-[var(--cobalt-600)] hover:underline cursor-pointer"
                >
                  {reverseOrder ? "当前：最新在前（切为正序）" : "当前：正序回放（切为最新在前）"}
                </button>
              </div>

              {effectiveSteps.length === 0 ? (
                <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] bg-white p-8 text-center">
                  <Terminal className="mx-auto h-6 w-6 text-[var(--ink-subtle)]" />
                  <div className="mt-2 text-[13px] font-semibold text-[var(--ink-primary)]">
                    当前 {agentId} 暂无本轮运行步骤记录
                  </div>
                  <p className="mt-1 text-[12px] text-[var(--ink-muted)]">
                    点击页面 04「启动百站深潜」后，此处将实时尾随追加每一步思考摘要、工具入出参与缓存命中标志。
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {effectiveSteps.map((step) => (
                    <div
                      key={step.stepId}
                      className="rounded-[8px] border border-[var(--border-hairline)] bg-white p-3.5 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-code text-[11px] font-bold text-[var(--ink-muted)]">
                            #{step.seq}
                          </span>
                          {step.toolName ? (
                            <PillBadge tone="clay" className="font-mono-code text-[10.5px]">
                              <Wrench className="h-3 w-3" />
                              {step.toolName}
                            </PillBadge>
                          ) : (
                            <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                              ReAct 思考
                            </PillBadge>
                          )}
                          {step.domain && (
                            <span className="font-mono-code text-[11.5px] font-semibold text-[var(--ink-primary)]">
                              {step.domain}
                            </span>
                          )}
                          {step.cacheHit && (
                            <PillBadge tone="sage" className="font-mono-code text-[10px]">
                              <Zap className="h-2.5 w-2.5" />
                              命中缓存 $0
                            </PillBadge>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono-code text-[11px] text-[var(--ink-muted)]">
                          <Clock className="h-3 w-3" />
                          <span>{step.durationMs}ms</span>
                          <span>·</span>
                          <span>${step.costUsd.toFixed(4)}</span>
                        </div>
                      </div>

                      <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                        {step.thoughtSummary}
                      </p>

                      {step.writtenFiles.length > 0 && (
                        <div className="pt-1 flex flex-wrap items-center gap-1.5">
                          {step.writtenFiles.map((wf) => (
                            <button
                              key={wf}
                              type="button"
                              onClick={() => {
                                setSelectedFile(wf);
                                setActiveTab("files");
                              }}
                              className="inline-flex items-center gap-1 rounded bg-[var(--surface-stone)] px-2 py-0.5 font-mono-code text-[10.5px] text-[var(--cobalt-600)] hover:bg-[var(--cobalt-tint)] cursor-pointer"
                            >
                              <FileCode2 className="h-3 w-3" />
                              {wf}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === "prompt" && (
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-[13px] font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                    <Code2 className="h-4 w-4 text-[var(--cobalt-600)]" />
                    当前生效五段式 System Prompt（已自动注入 S0-A / S0-B 规则）
                  </h4>
                  <PillBadge tone="neutral" className="font-mono-code text-[10.5px]">
                    maxSteps ≤ {spec.maxSteps}
                  </PillBadge>
                </div>
                <pre className="rounded-[9px] border border-[var(--border-hairline)] bg-[#1c1b1a] p-4 font-mono-code text-[11.5px] leading-relaxed text-[#f2f0e8] overflow-x-auto whitespace-pre-wrap">
                  {spec.systemPrompt}
                </pre>
              </div>

              <div>
                <h4 className="text-[13px] font-bold text-[var(--ink-primary)] mb-2 flex items-center gap-1.5">
                  <Wrench className="h-4 w-4 text-[var(--clay-600)]" />
                  最小特权挂载工具白名单（Mounted Toolset）
                </h4>
                <div className="divide-y divide-[var(--border-hairline)] rounded-[9px] border border-[var(--border-hairline)] bg-white overflow-hidden">
                  {spec.tools.map((tool) => (
                    <div key={tool.name} className="p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-code text-[12px] font-bold text-[var(--clay-600)]">
                            {tool.name}
                          </span>
                          <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                            {tool.signature}
                          </span>
                        </div>
                        <p className="text-[12px] text-[var(--ink-secondary)]">{tool.purpose}</p>
                      </div>
                      <PillBadge tone="neutral" className="shrink-0 text-[10.5px]">
                        {tool.triggerPolicy}
                      </PillBadge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "files" && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              <div className="md:col-span-4 space-y-1.5">
                <div className="text-[11.5px] font-semibold text-[var(--ink-muted)] mb-1">
                  本轮读写文件（data/）
                </div>
                {writtenFiles.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setSelectedFile(f)}
                    className={cn(
                      "w-full flex items-center gap-2 rounded-[7px] border px-2.5 py-2 text-left font-mono-code text-[11px] transition-all cursor-pointer",
                      selectedFile === f
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/60 text-[var(--cobalt-700)] font-semibold"
                        : "border-[var(--border-hairline)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
                    )}
                  >
                    <FileCode2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{f}</span>
                  </button>
                ))}
              </div>
              <div className="md:col-span-8">
                <div className="rounded-[9px] border border-[var(--border-hairline)] bg-white overflow-hidden">
                  <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-stone)] px-3.5 py-2">
                    <span className="font-mono-code text-[11.5px] font-semibold text-[var(--ink-primary)] truncate">
                      {selectedFile ?? "未选择文件"}
                    </span>
                    <PillBadge tone="sage" className="font-mono-code text-[10px]">
                      <CheckCircle2 className="h-3 w-3" />
                      原子落盘
                    </PillBadge>
                  </div>
                  <pre className="max-h-[380px] overflow-auto p-3.5 font-mono-code text-[11.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap">
                    {filePreview?.content ?? "点击左侧文件路径预览实际 Markdown 或 JSON 内容"}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
