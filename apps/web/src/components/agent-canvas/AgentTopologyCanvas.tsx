"use client";

import React, { useMemo } from "react";
import {
  Activity,
  ArrowRight,
  Cpu,
  Database,
  Radio,
  Sparkles,
} from "lucide-react";
import type {
  AgentId,
  AgentLifecycleState,
  AgentPacketEvent,
  AgentRuntimeStatus,
} from "@/lib/hunter/types";
import { AGENT_INSPECTOR_SPECS } from "@/lib/hunter/demo-scenarios";
import { cn, PillBadge } from "@/components/ui/primitives";

/* ==========================================================================
   Multi-Agent Live Packet Topology Canvas
   Implements WDWNFAXK Section 5.1 & 5.3:
   - 7-State Lifecycle Ring Encoding (idle/queued/thinking/calling_tool/
     streaming_output/paused/completed/error)
   - Event-driven animated SVG Bezier packet particles along data/ File Bus
   - Dual Mode:
     * variant="hero": Full A1–A6 topology for Page 01 Command Console
     * variant="compact": Focused A1 → A2 → A3 → data/ strip for Page 04 Hunter
   - Clicking ANY Agent node opens AgentInspectorModal
   ========================================================================== */

export const AGENT_STATE_VISUALS: Record<
  AgentLifecycleState,
  {
    label: string;
    ringStroke: string;
    bgFill: string;
    textTone: string;
    badgeTone: "neutral" | "clay" | "cobalt" | "sage" | "amber" | "crimson";
    dashed?: boolean;
    spinning?: boolean;
    breathing?: boolean;
  }
> = {
  idle: {
    label: "待命",
    ringStroke: "#c8c4b8",
    bgFill: "#fafaf8",
    textTone: "text-[var(--ink-muted)]",
    badgeTone: "neutral",
  },
  queued: {
    label: "排队",
    ringStroke: "#9a9890",
    bgFill: "#f2f0e8",
    textTone: "text-[var(--ink-secondary)]",
    badgeTone: "neutral",
    dashed: true,
  },
  thinking: {
    label: "推理思考",
    ringStroke: "#3987e5",
    bgFill: "#e7eef6",
    textTone: "text-[var(--cobalt-700)]",
    badgeTone: "cobalt",
    breathing: true,
  },
  calling_tool: {
    label: "工具执行",
    ringStroke: "#d97757",
    bgFill: "#f7ede8",
    textTone: "text-[var(--clay-700)]",
    badgeTone: "clay",
    spinning: true,
  },
  streaming_output: {
    label: "校验落盘",
    ringStroke: "#2463ae",
    bgFill: "#e7eef6",
    textTone: "text-[var(--cobalt-700)]",
    badgeTone: "cobalt",
    breathing: true,
  },
  waiting_human: {
    label: "待人工核验",
    ringStroke: "#c98a2b",
    bgFill: "#fbf3e4",
    textTone: "text-[var(--amber-600)]",
    badgeTone: "amber",
    dashed: true,
  },
  paused: {
    label: "检查点暂停",
    ringStroke: "#c98a2b",
    bgFill: "#fbf3e4",
    textTone: "text-[var(--amber-600)]",
    badgeTone: "amber",
    dashed: true,
  },
  completed: {
    label: "已完结",
    ringStroke: "#5e8a6a",
    bgFill: "#edf3ee",
    textTone: "text-[var(--sage-600)]",
    badgeTone: "sage",
  },
  degraded: {
    label: "降级放行",
    ringStroke: "#c98a2b",
    bgFill: "#fbf3e4",
    textTone: "text-[var(--amber-600)]",
    badgeTone: "amber",
  },
  error: {
    label: "熔断告警",
    ringStroke: "#c24a3e",
    bgFill: "#fbeceb",
    textTone: "text-[var(--crimson-600)]",
    badgeTone: "crimson",
  },
};

interface Props {
  agents: Record<AgentId, AgentRuntimeStatus>;
  packets: AgentPacketEvent[];
  variant: "hero" | "compact";
  onSelectAgent: (agentId: AgentId) => void;
  activeRunLabel?: string;
}

export function AgentTopologyCanvas({
  agents,
  packets,
  variant,
  onSelectAgent,
  activeRunLabel,
}: Props) {
  const latestPackets = useMemo(() => packets.slice(-3).reverse(), [packets]);
  const activeRouteKey = latestPackets[0]
    ? `${latestPackets[0].fromAgent}->${latestPackets[0].toAgent}`
    : null;

  if (variant === "compact") {
    const pipelineIds: AgentId[] = ["A1", "A2", "A3"];
    return (
      <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-mat)]/45 p-2.5">
        <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--border-hairline)]">
            <div className="flex items-center gap-2">
              <Radio className="h-3.5 w-3.5 text-[var(--clay-600)]" />
              <span className="text-[12px] font-bold text-[var(--ink-primary)]">
                Pi Agent 实时传包拓扑条（点击任意节点打开运行透视弹窗）
              </span>
              {activeRunLabel && (
                <PillBadge tone="cobalt" className="font-mono-code text-[10.5px]">
                  {activeRunLabel}
                </PillBadge>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] font-mono-code text-[var(--ink-muted)]">
              <Database className="h-3 w-3 text-[var(--cobalt-600)]" />
              <span>data/ 一企一夹实时总线</span>
            </div>
          </div>

          {/* Horizontal A1 -> A2 -> A3 -> data/ Bus Flow */}
          <div className="grid grid-cols-1 lg:grid-cols-11 gap-2 items-center">
            {pipelineIds.map((aid, idx) => {
              const st = agents[aid];
              const spec = AGENT_INSPECTOR_SPECS[aid];
              const vis = AGENT_STATE_VISUALS[st.state];
              const edgeKey = idx === 0 ? "A1->A2" : idx === 1 ? "A2->A3" : "A3->DATA_BUS";
              const isEdgeActive = activeRouteKey === edgeKey;
              const edgePacket = packets.find(
                (p) => `${p.fromAgent}->${p.toAgent}` === edgeKey
              );

              return (
                <React.Fragment key={aid}>
                  <button
                    type="button"
                    onClick={() => onSelectAgent(aid)}
                    className={cn(
                      "lg:col-span-3 group relative flex items-center gap-2.5 rounded-[8px] border px-3 py-2 text-left transition-all cursor-pointer hover:shadow-xs",
                      st.state === "calling_tool"
                        ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/55"
                        : st.state === "thinking" || st.state === "streaming_output"
                        ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/50"
                        : st.state === "completed"
                        ? "border-[var(--sage-500)] bg-[var(--sage-tint)]/45"
                        : st.state === "paused"
                        ? "border-[var(--amber-500)] bg-[var(--amber-tint)]/55"
                        : "border-[var(--border-hairline)] bg-white hover:border-[var(--border-focus)]"
                    )}
                  >
                    {/* Animated 7-State SVG Ring Avatar */}
                    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
                      <svg className="h-9 w-9" viewBox="0 0 36 36">
                        <circle
                          cx="18"
                          cy="18"
                          r="15"
                          fill={vis.bgFill}
                          stroke={vis.ringStroke}
                          strokeWidth="2.2"
                          strokeDasharray={vis.dashed ? "4 3" : vis.spinning ? "18 7" : undefined}
                          className={cn(
                            vis.spinning && "animate-ring-spin",
                            vis.breathing && "animate-cobalt-breath"
                          )}
                        />
                      </svg>
                      <span className="absolute font-mono-code text-[11px] font-bold text-[var(--ink-primary)]">
                        {aid}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[12.5px] font-bold text-[var(--ink-primary)] truncate">
                          {spec.nameZh}
                        </span>
                        <PillBadge tone={vis.badgeTone} className="px-1.5 py-0 text-[10px] font-mono-code">
                          {vis.label}
                          {st.stepIndex > 0 ? ` · ${st.stepIndex}/${st.maxSteps}` : ""}
                        </PillBadge>
                      </div>
                      <div className="mt-0.5 truncate font-mono-code text-[11px] text-[var(--ink-secondary)]">
                        {st.actionSummary}
                      </div>
                    </div>
                  </button>

                  {/* Connector with Animated Packet Particle */}
                  {idx < 2 && (
                    <div className="hidden lg:flex lg:col-span-1 flex-col items-center justify-center px-0.5">
                      <svg className="w-full h-7 overflow-visible" viewBox="0 0 64 28">
                        <path
                          d="M 4 14 L 56 14"
                          fill="none"
                          stroke={isEdgeActive ? "#d97757" : "#d8d5cb"}
                          strokeWidth={isEdgeActive ? 2.2 : 1.5}
                          strokeDasharray={isEdgeActive ? "6 4" : "3 3"}
                          className={isEdgeActive ? "animate-packet-dash" : undefined}
                        />
                        <polygon
                          points="54,10 62,14 54,18"
                          fill={isEdgeActive ? "#d97757" : "#b8b3a4"}
                        />
                        {isEdgeActive && (
                          <circle r="4" fill="#d97757">
                            <animateMotion dur="0.9s" repeatCount="indefinite" path="M 4 14 L 56 14" />
                          </circle>
                        )}
                      </svg>
                      {edgePacket && (
                        <span className="max-w-[78px] truncate rounded bg-[var(--clay-tint)] px-1 py-0.2 font-mono-code text-[9.5px] font-semibold text-[var(--clay-700)]">
                          {edgePacket.label}
                        </span>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Live Packet Ticker Strip */}
          {latestPackets.length > 0 && (
            <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--clay-600)]">
                <Sparkles className="h-3 w-3" />
                实时传包:
              </span>
              {latestPackets.map((pkt) => (
                <span
                  key={pkt.id}
                  className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-white px-2 py-0.5 font-mono-code text-[10.5px] text-[var(--ink-secondary)]"
                >
                  <strong className="text-[var(--ink-primary)]">{pkt.fromAgent}</strong>
                  <ArrowRight className="h-2.5 w-2.5 text-[var(--clay-500)]" />
                  <strong className="text-[var(--cobalt-600)]">
                    {pkt.toAgent === "DATA_BUS" ? "data/" : pkt.toAgent}
                  </strong>
                  <span className="text-[var(--ink-muted)]">· {pkt.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  /* --- Full Hero Variant for Page 01 Command Console (A1–A6 around data/ File Bus) --- */
  const topRow: AgentId[] = ["A1", "A2", "A3"];
  const bottomRow: AgentId[] = ["A4", "A5", "A6"];

  const renderHeroNode = (aid: AgentId) => {
    const st = agents[aid];
    const spec = AGENT_INSPECTOR_SPECS[aid];
    const vis = AGENT_STATE_VISUALS[st.state];

    return (
      <button
        key={aid}
        type="button"
        onClick={() => onSelectAgent(aid)}
        className={cn(
          "group flex items-start gap-3 rounded-[9px] border p-3 text-left transition-all cursor-pointer",
          st.state === "calling_tool"
            ? "border-[var(--clay-500)] bg-[var(--clay-tint)]/55"
            : st.state === "thinking" || st.state === "streaming_output"
            ? "border-[var(--cobalt-500)] bg-[var(--cobalt-tint)]/45"
            : st.state === "completed"
            ? "border-[var(--sage-500)] bg-[var(--sage-tint)]/45"
            : "border-[var(--border-hairline)] bg-white hover:border-[var(--border-focus)]"
        )}
      >
        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center">
          <svg className="h-10 w-10" viewBox="0 0 40 40">
            <circle
              cx="20"
              cy="20"
              r="17"
              fill={vis.bgFill}
              stroke={vis.ringStroke}
              strokeWidth="2.4"
              strokeDasharray={vis.dashed ? "4 3" : vis.spinning ? "20 8" : undefined}
              className={cn(
                vis.spinning && "animate-ring-spin",
                vis.breathing && "animate-cobalt-breath"
              )}
            />
          </svg>
          <span className="absolute font-mono-code text-[12px] font-bold text-[var(--ink-primary)]">
            {aid}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[13px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--clay-600)] transition-colors">
              {spec.nameZh}
            </span>
            <PillBadge tone={vis.badgeTone} className="px-1.5 py-0 text-[10px] font-mono-code">
              {vis.label}
              {st.stepIndex > 0 ? ` ${st.stepIndex}/${st.maxSteps}` : ""}
            </PillBadge>
          </div>
          <div className="mt-1 truncate font-mono-code text-[11px] text-[var(--ink-secondary)]">
            {st.actionSummary}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono-code text-[var(--ink-muted)]">
            <span>{st.activeDomain ?? "全局监听"}</span>
            <span className="text-[var(--cobalt-600)] group-hover:underline">透视日志 →</span>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--surface-mat)]/55 p-3">
      <div className="rounded-[9px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-4 space-y-3">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--ink-primary)] text-white">
              <Cpu className="h-3.5 w-3.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[14px] font-bold text-[var(--ink-primary)]">
                  Pi Agent 六循环实时传包协作大屏
                </h2>
                <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-500)] animate-live-dot" />
                  status.json + events.jsonl 直驱
                </PillBadge>
              </div>
              <p className="text-[11.5px] text-[var(--ink-muted)]">
                七态生命周期环实时跳动 · 点击任意 Agent 节点弹出步进明细、System Prompt 与落盘文件透视窗
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono-code">
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-[var(--cobalt-tint)] text-[var(--cobalt-700)]">
              ● 思考
            </span>
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-[var(--clay-tint)] text-[var(--clay-700)]">
              ◌ 调工具
            </span>
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-[var(--sage-tint)] text-[var(--sage-600)]">
              ✓ 完结
            </span>
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-[var(--amber-tint)] text-[var(--amber-600)]">
              ⏸ 暂停/待审
            </span>
          </div>
        </div>

        {/* Top Row: A1, A2, A3 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {topRow.map(renderHeroNode)}
        </div>

        {/* Central data/ File Bus with Animated SVG Packet Particles */}
        <div className="relative rounded-[8px] border border-[var(--cobalt-border)] bg-white px-4 py-2.5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-[var(--cobalt-600)]" />
              <span className="font-mono-code text-[12px] font-bold text-[var(--ink-primary)]">
                data/ 共享文件资产总线（一企一夹 · DomainMutex 原子落盘）
              </span>
            </div>

            <div className="hidden lg:flex items-center flex-1 max-w-[360px] px-2">
              <svg className="w-full h-5" viewBox="0 0 320 20">
                <line
                  x1="6"
                  y1="10"
                  x2="314"
                  y2="10"
                  stroke="#bdd6f2"
                  strokeWidth="2"
                  strokeDasharray="6 4"
                  className="animate-packet-dash"
                />
                <circle r="4" fill="#d97757">
                  <animateMotion dur="2.2s" repeatCount="indefinite" path="M 6 10 L 314 10" />
                </circle>
                <circle r="3.2" fill="#3987e5">
                  <animateMotion
                    dur="2.8s"
                    begin="0.9s"
                    repeatCount="indefinite"
                    path="M 6 10 L 314 10"
                  />
                </circle>
              </svg>
            </div>

            <div className="flex items-center gap-1.5 font-mono-code text-[11px] text-[var(--ink-secondary)]">
              <Activity className="h-3.5 w-3.5 text-[var(--clay-500)]" />
              {latestPackets[0] ? (
                <span>
                  最新传包：{latestPackets[0].fromAgent} →{" "}
                  {latestPackets[0].toAgent === "DATA_BUS" ? "data/" : latestPackets[0].toAgent} (
                  {latestPackets[0].label})
                </span>
              ) : (
                <span>A1(50域) → A2(vortex-valves 92分) → A3(96分绿标) → A6(D0)</span>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Row: A4, A5, A6 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {bottomRow.map(renderHeroNode)}
        </div>
      </div>
    </div>
  );
}
