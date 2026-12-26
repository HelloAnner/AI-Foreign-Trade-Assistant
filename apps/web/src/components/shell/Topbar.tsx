"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  Inbox,
  LogOut,
  PlugZap,
  ShieldCheck,
} from "lucide-react";
import { useDemoMask } from "@/contexts/demo-mask-context";
import { useWorkspace } from "@/contexts/workspace-context";
import { useAuth } from "@/contexts/auth-context";
import { cn, PillBadge } from "@/components/ui/primitives";

const ROUTE_META: Record<string, { num: string; title: string; subtitle: string; pathHint: string }> = {
  "/": {
    num: "01",
    title: "作战总控台",
    subtitle: "全链路转化漏斗、S0 武器库就绪度与高意向提醒",
    pathHint: "data/",
  },
  "/company": {
    num: "02",
    title: "我方企业画像中心（S0-A）",
    subtitle: "产能工艺、出口认证徽章墙、PDF 武器书架与 AI 体检",
    pathHint: "data/company/",
  },
  "/icp": {
    num: "03",
    title: "目标客群画像中心（S0-B）",
    subtitle: "8 大专业外贸维度、采购决策人（DMU）优先级与老客 URL 反推",
    pathHint: "data/icp/",
  },
  "/hunter": {
    num: "04",
    title: "关键词拓客（ReAct 实时流）",
    subtitle: "A1+A2+A3 五步递增检索 · 多语种去噪与真买家卡片池",
    pathHint: "data/cache/search/",
  },
  "/expo": {
    num: "05",
    title: "展会名片 & 微信扫码 Agent",
    subtitle: "现场 55s 出一对一定制 PDF · 展后 3 分钟批量 OCR 分层",
    pathHint: "data/companies/*/expo/",
  },
  "/import": {
    num: "06",
    title: "海关 / CSV 死名单复活导入",
    subtitle: "自动清洗脏编码 · 命中三级缓存防空撞",
    pathHint: "data/cache/scanned-domains.jsonl",
  },
  "/customers": {
    num: "07",
    title: "客户资产库与分布洞察",
    subtitle: "四联分布可视化 + 单客 360° 档案、文件夹浏览器与 ReAct 轨迹",
    pathHint: "data/companies/*",
  },
  "/outreach": {
    num: "08",
    title: "跟进与发信状态看板",
    subtitle: "四列泳道 + 脉冲时间轴 · 85 分验活闸门与 IMAP 回信硬熔断",
    pathHint: "data/companies/*/outreach/",
  },
  "/inbox": {
    num: "8B",
    title: "统一回复收件箱",
    subtitle: "6 大意向自动分类 · IMAP 90s 硬熔断与一键采纳 AI 回复草稿",
    pathHint: "data/inbox/ & messages.jsonl",
  },
  "/radar": {
    num: "09",
    title: "大客户监控雷达",
    subtitle: "Watchlist 定时巡检新品/扩产/换高管异动 · 飞书秒推抢单卡",
    pathHint: "data/companies/*/radar-snapshots/",
  },
  "/providers": {
    num: "10",
    title: "模型与搜索接口配置中心",
    subtitle: "多 Provider 路由池（pi-ai / TinyFish / SMTP / IMAP / 飞书）与预算熔断",
    pathHint: "data/config/secrets.enc.json",
  },
  "/settings/providers": {
    num: "10",
    title: "模型与接口密钥保险箱",
    subtitle: "AES-256-GCM 密文落盘与接口脱敏回显",
    pathHint: "data/config/secrets.enc.json",
  },
};

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { masked, toggleMasked } = useDemoMask();
  const {
    connectionMode,
    lastSavedMessage,
    connectedChannelCount,
    totalEnabledChannels,
  } = useWorkspace();
  const { operatorName, signOut } = useAuth();

  const meta = ROUTE_META[pathname] ?? ROUTE_META["/"]!;

  return (
    <header className="sticky top-0 z-20 flex h-[var(--topbar-height)] items-center justify-between gap-4 border-b border-[var(--border-hairline)] bg-[var(--canvas-bg)]/92 backdrop-blur-sm px-6">
      {/* Left: Contextual Breadcrumb + data/ file path */}
      <div className="flex items-center gap-3 min-w-0">
        <span className="inline-flex h-6 items-center rounded-[5px] bg-[var(--surface-stone)] border border-[var(--border-strong)] px-1.5 font-mono-code text-[11px] font-bold text-[var(--ink-secondary)]">
          {meta.num}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[14.5px] font-bold tracking-[-0.015em] text-[var(--ink-primary)]">
              {meta.title}
            </h1>
            <span className="hidden xl:inline-flex items-center gap-1 rounded-[5px] bg-[var(--surface-stone)] px-2 py-0.5 font-mono-code text-[10.5px] text-[var(--ink-muted)]">
              <Database className="h-3 w-3 opacity-70" />
              {meta.pathHint}
            </span>
          </div>
        </div>
      </div>

      {/* Right: Save Toast + Channel Health + Global Demo Mask Switch + Operator */}
      <div className="flex items-center gap-2.5 shrink-0">
        {lastSavedMessage && (
          <PillBadge tone="sage" className="animate-reveal">
            <CheckCircle2 className="h-3 w-3" />
            {lastSavedMessage}
          </PillBadge>
        )}

        {/* Storage / Adapter Telemetry */}
        <span
          className="hidden 2xl:inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2.5 py-1 text-[11.5px] text-[var(--ink-muted)]"
          title={
            connectionMode === "backend"
              ? "已直连 Pure TS 后端 API 与本地 data/ 文件库"
              : "独立前端联调适配器就绪（D1.5 合入后端后自动切换直连 /api/*）"
          }
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              connectionMode === "backend" ? "bg-[var(--sage-500)]" : "bg-[var(--cobalt-500)]"
            )}
          />
          {connectionMode === "backend" ? "后端 API 直连" : "UI 联调就绪"}
        </span>

        {/* Quick Unified Reply Inbox Pill */}
        <Link
          href="/inbox"
          className={cn(
            "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-colors",
            pathname === "/inbox"
              ? "border-[var(--clay-500)] bg-[var(--clay-tint)] text-[var(--clay-700)] font-semibold"
              : "border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
          )}
          title="直达统一回复收件箱（AI 意向分类 + 一键采纳草稿）"
        >
          <Inbox className="h-3.5 w-3.5 text-[var(--clay-600)]" />
          <span className="hidden md:inline">收件箱</span>
        </Link>

        {/* Provider Health Pill */}
        <Link
          href="/providers"
          className="inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)] transition-colors"
          title="查看模型、TinyFish 搜索与 SMTP/IMAP 通道连通性"
        >
          <PlugZap className="h-3.5 w-3.5 text-[var(--sage-600)]" />
          <span className="hidden sm:inline">通道</span>
          <span className="font-mono-code text-[11.5px] font-semibold text-[var(--sage-600)]">
            {connectedChannelCount}/{totalEnabledChannels} 绿灯
          </span>
        </Link>

        {/* Global Demo Mask Switch (录屏隐私脱敏开关) */}
        <button
          type="button"
          onClick={toggleMasked}
          aria-pressed={masked}
          title="开启后自动遮罩全站邮箱、WhatsApp、API Key 与密钥（快捷键 ⌘⇧M）"
          className={cn(
            "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] font-semibold transition-all cursor-pointer",
            masked
              ? "bg-[var(--amber-tint)] border-[var(--amber-500)] text-[var(--amber-600)]"
              : "bg-[var(--surface-card)] border-[var(--border-strong)] text-[var(--ink-secondary)] hover:bg-[var(--surface-stone)]"
          )}
        >
          {masked ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          <span>{masked ? "录屏脱敏：开" : "录屏脱敏"}</span>
          <kbd className="hidden md:inline-block rounded bg-black/5 px-1 py-0.2 font-mono-code text-[10px] font-normal">
            ⌘⇧M
          </kbd>
        </button>

        {/* Operator & Sign Out */}
        <div className="flex items-center gap-1.5 pl-1 border-l border-[var(--border-hairline)]">
          <span className="hidden lg:inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)] px-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--clay-500)]" />
            {operatorName}
          </span>
          <button
            type="button"
            onClick={() => {
              signOut();
              router.push("/login");
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] border border-transparent text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-card)] hover:text-[var(--ink-primary)] cursor-pointer"
            title="退出登录 / 切换登录页预览"
            aria-label="退出登录"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
