"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { ActionButton, PillBadge } from "@/components/ui/primitives";

export default function LoginPage() {
  const router = useRouter();
  const { signIn, loading, authRequired } = useAuth();
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const res = await signIn(password);
    if (res.ok) {
      const params =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const rawNext = params?.get("next") || "/";
      const safeNext = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
      router.push(safeNext);
      router.refresh();
    } else {
      setError(res.error || "口令校验失败");
    }
  };

  return (
    <div className="min-h-screen warm-paper-surface grid grid-cols-1 lg:grid-cols-12">
      {/* Left Brand Editorial Monolith */}
      <div className="lg:col-span-7 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[var(--border-hairline)] bg-[var(--surface-stone)]/75 p-10 xl:p-16">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-[var(--ink-primary)] text-[#faf9f5] font-mono-code text-[14px] font-bold">
              TP
            </div>
            <div>
              <div className="text-[16px] font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
                TradePilot · 外贸获客作战台
              </div>
              <div className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                Pure TypeScript · Pi Agent Multi-Loop Engine
              </div>
            </div>
          </div>
          <PillBadge tone="sage" className="font-mono-code">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-500)] animate-live-dot" />
            单进程本地优先
          </PillBadge>
        </div>

        <div className="my-12 max-w-xl space-y-6 animate-reveal">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--clay-border)] bg-[var(--clay-tint)] px-3 py-1 text-[12px] font-semibold text-[var(--clay-600)]">
            <Sparkles className="h-3.5 w-3.5" />
            确定性外骨架 × 六大 Pi Agent ReAct 子循环
          </div>
          <h1 className="text-[36px] xl:text-[42px] font-bold leading-[1.15] tracking-[-0.03em] text-[var(--ink-primary)]">
            找真买家、锁采购决策人、
            <br />
            <span className="text-[var(--clay-600)]">不烧发件域</span>的 B2B 作战系统
          </h1>
          <p className="text-[14.5px] leading-relaxed text-[var(--ink-secondary)]">
            围绕「配齐标尺与弹药 → 多入口发现真买家 → 采购决策人（DMU）四层验活 → 多轮触达与 IMAP
            回信硬熔断」构建，全部资产以人类与 Agent 均可直读的一企一夹沉淀在本地{" "}
            <code className="rounded bg-[var(--surface-card)] border border-[var(--border-strong)] px-1.5 py-0.5 font-mono-code text-[12.5px]">
              data/
            </code>
            。
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            {[
              { k: "硬退信红线", v: "< 2.5%", sub: "85/55 双闸门验活" },
              { k: "百站寻源成本", v: "≈ $0.14", sub: "三级缓存降本 88%" },
              { k: "展会扫码出片", v: "≤ 55s", sub: "一对一定制 PDF" },
            ].map((stat) => (
              <div
                key={stat.k}
                className="rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-3.5"
              >
                <div className="text-[11.5px] text-[var(--ink-muted)]">{stat.k}</div>
                <div className="mt-1 font-mono-code text-[22px] font-bold text-[var(--ink-primary)]">
                  {stat.v}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">{stat.sub}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-[var(--cobalt-600)]" />
            本地 data/ 文件库零运维
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--sage-600)]" />
            AES-256-GCM 凭证加密 + 录屏脱敏模式
          </span>
        </div>
      </div>

      {/* Right Sign-in Card */}
      <div className="lg:col-span-5 flex items-center justify-center p-8 xl:p-14">
        <div className="w-full max-w-[400px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-8 animate-reveal">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--clay-600)] mb-2">
            <Lock className="h-3.5 w-3.5" />
            工作区安全鉴权
          </div>
          <h2 className="text-[22px] font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
            登录作战总控台
          </h2>
          <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
            凭证经 HttpOnly JWT 与 AES-256-GCM 保护，仅在您的私有节点本地生效。
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="admin-password"
                className="block text-[12px] font-semibold text-[var(--ink-secondary)] mb-1.5"
              >
                管理员访问口令
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  id="admin-password"
                  type={showPwd ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入 FTA_LOGIN_PASSWORD 访问口令"
                  className="h-10 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-stage)] pl-9 pr-10 font-mono-code text-[13px] text-[var(--ink-primary)] focus:border-[var(--clay-500)] focus:bg-[var(--surface-card)] focus:outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                  aria-label={showPwd ? "隐藏口令" : "显示口令"}
                >
                  {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                <span>
                  {authRequired
                    ? "请输入生产环境 FTA_ADMIN_PASSWORD 访问口令（HttpOnly + Secure JWT 鉴权）"
                    : "本地开发环境可通过环境变量 FTA_ADMIN_PASSWORD 配置管理员口令"}
                </span>
              </div>
            </div>

            {error && (
              <div className="rounded-[7px] border border-[var(--crimson-border)] bg-[var(--crimson-tint)] px-3 py-2 text-[12px] text-[var(--crimson-600)]">
                {error}
              </div>
            )}

            <ActionButton
              type="submit"
              variant="primary"
              size="lg"
              disabled={loading}
              className="w-full justify-center"
            >
              {loading ? "正在建立安全会话…" : "进入作战台 · 配齐 S0 武器库"}
              <ArrowRight className="h-4 w-4" />
            </ActionButton>
          </form>

          <div className="mt-6 border-t border-[var(--border-hairline)] pt-4 space-y-2 text-[11.5px] text-[var(--ink-muted)]">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
              <span>支持 1440px / 1920px 桌面高密度录屏与一键隐私脱敏（⌘⇧M）</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--sage-600)] shrink-0" />
              <span>进入后可在左侧边栏 02/03 维护企业画像与 DMU 客群标尺</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
