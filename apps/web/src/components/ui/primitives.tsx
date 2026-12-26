"use client";

import React, { useState } from "react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { EyeOff, Info, Plus, ShieldAlert, ShieldCheck, ShieldQuestion, X } from "lucide-react";
import { type MaskKind, useDemoMask } from "@/contexts/demo-mask-context";

export function cn(...inputs: Array<string | undefined | null | false>) {
  return twMerge(clsx(inputs));
}

/* --- Editorial Surface Card --- */
export function EditorialCard({
  className,
  children,
  highlight = false,
  id,
}: {
  className?: string;
  children: React.ReactNode;
  highlight?: boolean;
  id?: string;
}) {
  return (
    <section
      id={id}
      className={cn(
        "rounded-[10px] border border-[var(--border-hairline)] bg-[var(--surface-card)] transition-colors",
        highlight && "animate-clay-flash",
        className
      )}
    >
      {children}
    </section>
  );
}

/* --- Pill / Status Badge --- */
export type BadgeTone = "neutral" | "clay" | "cobalt" | "sage" | "amber" | "crimson" | "fig";

const TONE_MAP: Record<BadgeTone, string> = {
  neutral: "bg-[var(--surface-stone)] text-[var(--ink-secondary)] border-[var(--border-strong)]",
  clay: "bg-[var(--clay-tint)] text-[var(--clay-600)] border-[var(--clay-border)]",
  cobalt: "bg-[var(--cobalt-tint)] text-[var(--cobalt-600)] border-[var(--cobalt-border)]",
  sage: "bg-[var(--sage-tint)] text-[var(--sage-600)] border-[var(--sage-border)]",
  amber: "bg-[var(--amber-tint)] text-[var(--amber-600)] border-[var(--amber-border)]",
  crimson: "bg-[var(--crimson-tint)] text-[var(--crimson-600)] border-[var(--crimson-border)]",
  fig: "bg-[var(--fig-tint)] text-[var(--fig-500)] border-[var(--fig-border)]",
};

export function PillBadge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-[11.5px] font-medium leading-tight whitespace-nowrap",
        TONE_MAP[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/* --- Button --- */
export function ActionButton({
  variant = "secondary",
  size = "md",
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "cobalt" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
}) {
  const styles = {
    primary:
      "bg-[var(--clay-500)] text-white border-[var(--clay-600)] hover:bg-[var(--clay-600)]",
    cobalt:
      "bg-[var(--cobalt-500)] text-white border-[var(--cobalt-600)] hover:bg-[var(--cobalt-600)]",
    secondary:
      "bg-[var(--surface-card)] text-[var(--ink-primary)] border-[var(--border-strong)] hover:bg-[var(--surface-stone)]",
    ghost:
      "bg-transparent text-[var(--ink-secondary)] border-transparent hover:bg-[var(--surface-stone)]",
    danger:
      "bg-[var(--crimson-tint)] text-[var(--crimson-600)] border-[var(--crimson-border)] hover:bg-[var(--crimson-500)] hover:text-white",
  };
  const sizes = {
    sm: "h-7 px-2.5 text-[12px] rounded-[6px]",
    md: "h-8.5 px-3.5 text-[13px] rounded-[7px]",
    lg: "h-10 px-4 text-[13.5px] rounded-[8px]",
  };
  return (
    <button
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 border font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
        styles[variant],
        sizes[size],
        className
      )}
    >
      {children}
    </button>
  );
}

/* --- Demo-Mask-Aware Text Component --- */
export function MaskedText({
  value,
  kind,
  className,
  mono = false,
}: {
  value: string;
  kind: MaskKind;
  className?: string;
  mono?: boolean;
}) {
  const { masked, maskValue } = useDemoMask();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1",
        mono && "font-mono-code",
        masked && "text-[var(--amber-600)]",
        className
      )}
      title={masked ? "录屏隐私脱敏模式已隐藏真实值（⌘⇧M 切换）" : undefined}
    >
      {maskValue(value, kind)}
      {masked && <EyeOff className="h-3 w-3 shrink-0 opacity-75" />}
    </span>
  );
}

/* --- DMU 85 / 55 Verification Confidence Gate Badge --- */
export function ConfidenceGateBadge({
  score,
  compact = false,
}: {
  score: number;
  compact?: boolean;
}) {
  if (score >= 85) {
    return (
      <PillBadge tone="sage" className="font-mono-code">
        <ShieldCheck className="h-3 w-3" />
        {compact ? `${score}` : `${score} 分 · 绿标直发`}
      </PillBadge>
    );
  }
  if (score >= 55) {
    return (
      <PillBadge tone="amber" className="font-mono-code">
        <ShieldQuestion className="h-3 w-3" />
        {compact ? `${score}` : `${score} 分 · Catch-All 复核`}
      </PillBadge>
    );
  }
  return (
    <PillBadge tone="crimson" className="font-mono-code">
      <ShieldAlert className="h-3 w-3" />
      {compact ? `${score}` : `${score} 分 · 硬拦截禁发`}
    </PillBadge>
  );
}

/* --- 0–100 Circular Completeness Gauge --- */
export function ScoreRing({
  score,
  size = 92,
  strokeWidth = 7,
  accent = "clay",
  label = "完整度",
}: {
  score: number;
  size?: number;
  strokeWidth?: number;
  accent?: "clay" | "cobalt" | "sage";
  label?: string;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const strokeColor =
    accent === "cobalt"
      ? "var(--cobalt-500)"
      : accent === "sage"
      ? "var(--sage-500)"
      : "var(--clay-500)";

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--surface-mat)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 500ms cubic-bezier(0.22, 1, 0.36, 1)" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono-code text-[21px] font-bold leading-none text-[var(--ink-primary)]">
          {clamped}
        </span>
        <span className="mt-1 text-[10.5px] font-medium text-[var(--ink-muted)]">{label}</span>
      </div>
    </div>
  );
}

/* --- Interactive Foreign Trade Jargon Chip with Hover Glossary Tooltip --- */
export function TermChip({
  label,
  selected,
  tone = "cobalt",
  tooltip,
  onClick,
}: {
  label: string;
  selected: boolean;
  tone?: "cobalt" | "sage" | "crimson" | "clay";
  tooltip?: string;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);

  const selectedStyle = {
    cobalt: "bg-[var(--cobalt-tint)] text-[var(--cobalt-700)] border-[var(--cobalt-500)]",
    sage: "bg-[var(--sage-tint)] text-[var(--sage-600)] border-[var(--sage-500)]",
    crimson: "bg-[var(--crimson-tint)] text-[var(--crimson-600)] border-[var(--crimson-500)]",
    clay: "bg-[var(--clay-tint)] text-[var(--clay-700)] border-[var(--clay-500)]",
  }[tone];

  return (
    <div
      className="relative inline-block"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "inline-flex items-center gap-1 rounded-[6px] border px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer",
          selected
            ? selectedStyle
            : "bg-[var(--surface-stage)] text-[var(--ink-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-focus)] hover:bg-[var(--surface-stone)]"
        )}
      >
        <span>{label}</span>
        {tooltip && <Info className="h-3 w-3 opacity-50" />}
      </button>
      {tooltip && hover && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-0 z-40 mb-1.5 w-64 rounded-[8px] border border-[var(--border-strong)] bg-[var(--ink-primary)] px-3 py-2 text-[11.5px] leading-relaxed text-[#faf9f5]"
        >
          <div className="font-semibold text-[#f7ede8] mb-0.5">{label}</div>
          <div className="text-[#e8e6dc]">{tooltip}</div>
        </div>
      )}
    </div>
  );
}

/* --- Inline Tag List Editor --- */
export function TagEditor({
  tags,
  onChange,
  placeholder = "输入后回车添加…",
  tone = "neutral",
  mono = false,
}: {
  tags: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  tone?: BadgeTone;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState("");

  const addTag = () => {
    const clean = draft.trim();
    if (!clean || tags.includes(clean)) {
      setDraft("");
      return;
    }
    onChange([...tags, clean]);
    setDraft("");
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] p-1.5 focus-within:border-[var(--border-focus)]">
      {tags.map((tag) => (
        <PillBadge key={tag} tone={tone} className={cn("pr-1", mono && "font-mono-code")}>
          <span>{tag}</span>
          <button
            type="button"
            onClick={() => onChange(tags.filter((t) => t !== tag))}
            className="ml-0.5 rounded p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
            aria-label={`移除 ${tag}`}
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </PillBadge>
      ))}
      <div className="flex min-w-[120px] flex-1 items-center gap-1">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addTag();
            }
          }}
          placeholder={placeholder}
          className="w-full bg-transparent px-1.5 py-0.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-subtle)] focus:outline-none"
        />
        {draft.trim() && (
          <button
            type="button"
            onClick={addTag}
            className="inline-flex h-5 w-5 items-center justify-center rounded bg-[var(--surface-mat)] text-[var(--ink-primary)] hover:bg-[var(--clay-500)] hover:text-white cursor-pointer"
            aria-label="添加标签"
          >
            <Plus className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}
