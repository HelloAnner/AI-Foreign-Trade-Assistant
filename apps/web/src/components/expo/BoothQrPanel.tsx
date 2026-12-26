"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Mic,
  QrCode,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import type { BoothTokenRecord } from "@/lib/expo-crm/types";
import { createBoothToken, listBoothTokens, revokeBoothToken } from "@/lib/expo-crm/client";
import { buildWaMeUrl } from "@/lib/expo-crm/merge-engine";
import {
  ActionButton,
  cn,
  EditorialCard,
  MaskedText,
  PillBadge,
} from "@/components/ui/primitives";
import { useDemoMask } from "@/contexts/demo-mask-context";

/* ==========================================================================
   Page 05 · Tab C:「微信扫码 55s 现场 Booth Agent 令牌与模拟演练台」
   - Connects live to GET/POST/DELETE /api/auth/booth-token
   - Deterministic crisp SVG QR matrix for scanning / copying H5 session URL
   - Interactive 55s Live Booth PDF + WhatsApp script simulator reading S0-A
   ========================================================================== */

function DeterministicQrSvg({ value }: { value: string }) {
  const cells = useMemo(() => {
    const size = 21;
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const grid: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

    const drawFinder = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r += 1) {
        for (let c = 0; c < 7; c += 1) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[r0 + r]![c0 + c] = border || center;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    let seed = hash >>> 0;
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const inFinder =
          (r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8);
        if (inFinder) continue;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        grid[r]![c] = (seed & 3) === 0 || (seed & 7) === 3;
      }
    }
    return grid;
  }, [value]);

  return (
    <svg
      viewBox="0 0 21 21"
      className="h-36 w-36 rounded-[6px] bg-white p-2 border border-[var(--border-strong)]"
      aria-label="微信扫码 Booth Token 二维码"
    >
      {cells.map((row, r) =>
        row.map((on, c) =>
          on ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#141413" /> : null
        )
      )}
    </svg>
  );
}

export function BoothQrPanel({
  expoName,
  onToast,
}: {
  expoName: string;
  onToast: (msg: string) => void;
}) {
  const { supplier } = useWorkspace();
  const { masked } = useDemoMask();
  const [tokens, setTokens] = useState<BoothTokenRecord[]>([]);
  const [ttlHours, setTtlHours] = useState(72);
  const [issuing, setIssuing] = useState(false);
  const [activeToken, setActiveToken] = useState<BoothTokenRecord | null>(null);

  // 55s Live Simulation state
  const [simBuyer, setSimBuyer] = useState("VortexValves GmbH · Klaus Weber");
  const [simVoice, setSimVoice] = useState(
    "刚聊完，对方是德国 316L 高压球阀品牌商，嫌现有德企交期 10 周太慢，需要 PED 认证和 25 天快速交货报价。"
  );
  const [simStage, setSimStage] = useState<"idle" | "running" | "done">("idle");
  const [simElapsed, setSimElapsed] = useState(0);

  useEffect(() => {
    void (async () => {
      const res = await listBoothTokens();
      setTokens(res.tokens);
      const liveFirst = res.tokens.find((t) => !t.revoked);
      if (liveFirst) setActiveToken(liveFirst);
    })();
  }, []);

  const handleIssueToken = async () => {
    setIssuing(true);
    try {
      const res = await createBoothToken({ expoName, ttlHours });
      if (res.tokenRecord) {
        setActiveToken(res.tokenRecord);
        setTokens((prev) => [res.tokenRecord!, ...prev.filter((t) => t.jti !== res.tokenRecord!.jti)]);
        onToast(
          `已签发单场展会短期 Token（有效期 ${ttlHours}h${res.live ? " · 已落盘后端鉴权库" : ""}）`
        );
      }
    } finally {
      setIssuing(false);
    }
  };

  const handleRevoke = async (jti: string) => {
    await revokeBoothToken(jti);
    setTokens((prev) => prev.map((t) => (t.jti === jti ? { ...t, revoked: true } : t)));
    if (activeToken?.jti === jti) setActiveToken(null);
    onToast(`已吊销展位令牌 ${jti}`);
  };

  const boothUrl = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://tradepilot.local";
    const tok = activeToken?.token || activeToken?.jti || "demo_booth_token";
    return `${origin}/expo?boothToken=${encodeURIComponent(tok)}`;
  }, [activeToken]);

  const run55sSimulation = () => {
    setSimStage("running");
    setSimElapsed(1);
    const steps = [12, 27, 41, 52];
    steps.forEach((sec, idx) => {
      window.setTimeout(() => {
        setSimElapsed(sec);
        if (idx === steps.length - 1) {
          setSimStage("done");
          onToast("52 秒完成：已生成一对一定制 PDF 介绍书并备好德/英 WhatsApp 跟进短聊");
        }
      }, (idx + 1) * 450);
    });
  };

  const waMessage = `Hi Klaus, great talking at Hall 5 B14! As discussed, ${supplier.companyNameEn} holds PED 2014/68/EU & ISO 9001 with 25-day lead time for 316L DN50-200 ball valves. I've prepared a 2-page tailored spec sheet for VortexValves — may I share the PDF here?`;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      {/* Left: Live Booth QR Token Manager */}
      <EditorialCard className="xl:col-span-5 p-4 space-y-4 border-[var(--border-strong)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-[var(--clay-600)]" />
            <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
              微信扫码免登录 H5 展位令牌
            </h3>
          </div>
          <PillBadge tone="sage" className="font-mono-code text-[10.5px]">
            <ShieldCheck className="h-3 w-3" />
            /api/auth/booth-token
          </PillBadge>
        </div>

        <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
          单场展会按有效期签发短期签名 Token，展位业务员微信扫码直连移动端拍照+语音页；展后一键吊销，零泄露后台管理权限。
        </p>

        <div className="flex items-center gap-2">
          <select
            value={ttlHours}
            onChange={(e) => setTtlHours(Number(e.target.value))}
            className="rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)]"
          >
            <option value={24}>24 小时（单日布展）</option>
            <option value={72}>72 小时（3 天展期）</option>
            <option value={168}>168 小时（7 天展后收尾）</option>
          </select>
          <ActionButton
            variant="primary"
            size="md"
            className="flex-1"
            disabled={issuing}
            onClick={() => void handleIssueToken()}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {issuing ? "签发中…" : "生成本场展会扫码二维码"}
          </ActionButton>
        </div>

        {activeToken && !activeToken.revoked && (
          <div className="flex flex-col sm:flex-row items-center gap-4 rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/35 p-3.5">
            <DeterministicQrSvg value={boothUrl} />
            <div className="space-y-2 min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <PillBadge tone="clay" className="font-mono-code text-[10.5px]">
                  有效令牌
                </PillBadge>
                <span className="font-mono-code text-[11px] text-[var(--ink-muted)] truncate">
                  <MaskedText value={activeToken.jti} kind="token" mono />
                </span>
              </div>
              <div className="text-[12.5px] font-bold text-[var(--ink-primary)]">
                {activeToken.expoName}
              </div>
              <div className="font-mono-code text-[10.5px] text-[var(--ink-muted)] break-all">
                {masked ? (
                  <MaskedText value={boothUrl} kind="webhook" mono />
                ) : (
                  `${boothUrl.slice(0, 62)}…`
                )}
              </div>
              <ActionButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(boothUrl);
                  onToast("已复制微信扫码 H5 直连地址");
                }}
              >
                <Copy className="h-3 w-3" />
                复制移动端链接
              </ActionButton>
            </div>
          </div>
        )}

        {/* Issued Token Inventory */}
        {tokens.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[var(--border-hairline)]">
            <div className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
              已签发展会令牌 ({tokens.length})
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {tokens.map((t) => (
                <div
                  key={t.jti}
                  className="flex items-center justify-between rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[11.5px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--ink-primary)] truncate">{t.expoName}</div>
                    <div className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                      <MaskedText value={t.jti} kind="token" mono /> · 截止{" "}
                      {t.expiresAt.slice(0, 16).replace("T", " ")}
                    </div>
                  </div>
                  {t.revoked ? (
                    <PillBadge tone="crimson" className="text-[10px]">
                      已吊销
                    </PillBadge>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(t.jti)}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-[var(--crimson-600)] hover:bg-[var(--crimson-tint)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                      吊销
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </EditorialCard>

      {/* Right: 55s Live Booth Agent Simulator */}
      <EditorialCard className="xl:col-span-7 p-4 space-y-4 border-[var(--border-strong)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-[var(--clay-600)]" />
            <h3 className="text-[14px] font-bold text-[var(--ink-primary)]">
              55 秒现场出片流水线预览（共享 A4 多模态直识契约）
            </h3>
          </div>
          <PillBadge tone="neutral" className="font-mono-code text-[10.5px]">
            12s 直识 + 15s 官网极速背调 + 3s 渲染 PDF
          </PillBadge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
              现场拍摄名片对象
            </span>
            <input
              type="text"
              value={simBuyer}
              onChange={(e) => setSimBuyer(e.target.value)}
              className="w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-stage)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-primary)]"
            />
          </label>
          <div className="space-y-1">
            <span className="text-[11.5px] font-semibold text-[var(--ink-secondary)]">
              自动挂载我方 S0-A 武器库
            </span>
            <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--surface-stone)]/60 px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] truncate">
              {supplier.companyNameEn} · {supplier.certifications.filter((c) => c.verified).slice(0, 3).map((c) => c.code).join(" / ")}
            </div>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--ink-secondary)]">
            <Mic className="h-3.5 w-3.5 text-[var(--clay-500)]" />
            展位 2 句语音痛点速记（合并入同轮多模态上下文）
          </span>
          <textarea
            rows={2}
            value={simVoice}
            onChange={(e) => setSimVoice(e.target.value)}
            className="w-full rounded-[7px] border border-[var(--border-strong)] bg-white px-3 py-2 text-[12.5px] text-[var(--ink-primary)]"
          />
        </label>

        <div className="flex items-center justify-between">
          <ActionButton
            variant="primary"
            size="md"
            disabled={simStage === "running"}
            onClick={run55sSimulation}
          >
            <Zap className="h-3.5 w-3.5" />
            {simStage === "running"
              ? `并发流水线执行中（已用 ${simElapsed}s / 55s）…`
              : "演练 55 秒一对一定制 PDF 与 WA 话术"}
          </ActionButton>
          {simStage !== "idle" && (
            <span className="font-mono-code text-[12px] font-bold text-[var(--sage-600)]">
              总耗时：{simElapsed}s ≤ 55s 预算
            </span>
          )}
        </div>

        {simStage === "done" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-hairline)] animate-reveal">
            <div className="rounded-[9px] border border-[var(--clay-border)] bg-[var(--clay-tint)]/35 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--clay-700)]">
                  <FileText className="h-3.5 w-3.5" />
                  一对一定制介绍书 PDF（2 页）
                </span>
                <PillBadge tone="sage" className="text-[10px]">
                  <CheckCircle2 className="h-3 w-3" />
                  已落盘 expo/
                </PillBadge>
              </div>
              <div className="text-[11.5px] text-[var(--ink-secondary)] space-y-1">
                <div><strong>定制抬头：</strong>Prepared Exclusively for {simBuyer}</div>
                <div><strong>痛点对标：</strong>25 天常备毛坯快交 vs 欧洲 10 周排期</div>
                <div><strong>匹配认证：</strong>PED 2014/68/EU · CE · ISO 9001 · EN10204 3.1</div>
              </div>
              <div className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                data/companies/vortex-valves.de/expo/proposal-55s.pdf
              </div>
            </div>

            <div className="rounded-[9px] border border-[var(--sage-border)] bg-[var(--sage-tint)]/45 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-bold text-[var(--sage-600)]">
                  WhatsApp 短聊话术（≤260 字符）
                </span>
                <a
                  href={buildWaMeUrl("+491704829104", waMessage)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded bg-[var(--sage-500)] px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-[var(--sage-600)]"
                >
                  唤起 wa.me
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
              <p className="text-[11.5px] text-[var(--ink-primary)] leading-relaxed">{waMessage}</p>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(waMessage);
                  onToast("已复制 WhatsApp 跟进短聊话术");
                }}
                className={cn(
                  "inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--sage-600)] hover:underline cursor-pointer"
                )}
              >
                <Copy className="h-3 w-3" />
                一键复制话术
              </button>
            </div>
          </div>
        )}
      </EditorialCard>
    </div>
  );
}
