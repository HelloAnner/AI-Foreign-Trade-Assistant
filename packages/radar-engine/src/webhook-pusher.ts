import crypto from "node:crypto";
import {
  RadarCardDeliveryResultSchema,
  type NotificationWebhookSlot,
  type RadarAlertRecord,
  type RadarCardDeliveryResult,
  type RadarSignalType,
} from "@fta/shared";
import type { ProviderService } from "@fta/core";

export interface ResolvedWebhookTarget {
  slotId: string;
  kind: "feishu" | "wecom";
  label: string;
  url: string;
  signSecret?: string;
}

export interface WebhookPushOptions {
  appBaseUrl?: string;
  dryRun?: boolean;
  channels?: Array<"feishu" | "wecom">;
  explicitTargets?: ResolvedWebhookTarget[];
  retryDelaysMs?: number[];
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

const SIGNAL_LABEL_ZH: Record<RadarSignalType, string> = {
  new_product_line: "新品线发布",
  factory_expansion: "扩产 / 建新厂",
  hiring_sourcing: "招采购 / 供应链岗",
  executive_change: "高管 / 采购换人",
  rfq_tender: "公开招标 RFQ",
  dual_sourcing: "供应链双源 / 替代",
  trade_show_announcement: "国际参展预告",
  competitor_anomaly: "同行竞品异常",
  other: "官网关键动态",
};

const COUNTRY_NAME_ZH: Record<string, string> = {
  DE: "德国",
  US: "美国",
  UK: "英国",
  GB: "英国",
  FR: "法国",
  IT: "意大利",
  ES: "西班牙",
  NL: "荷兰",
  BE: "比利时",
  AT: "奥地利",
  CH: "瑞士",
  JP: "日本",
  KR: "韩国",
  AE: "阿联酋",
  SA: "沙特",
  AU: "澳大利亚",
  CA: "加拿大",
  MX: "墨西哥",
  BR: "巴西",
  SG: "新加坡",
  TR: "土耳其",
};

export function getSignalLabelZh(signalType: RadarSignalType): string {
  return SIGNAL_LABEL_ZH[signalType] ?? "官网关键动态";
}

/**
 * Computes standard Feishu Custom Bot HMAC-SHA256 Base64 signature:
 * sign = Base64(HMAC-SHA256(key = `${timestamp}\n${secret}`, message = ""))
 */
export function computeFeishuSignature(timestampSec: string, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac("sha256", stringToSign).update("").digest("base64");
}

function buildAbsoluteUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${cleanBase}${cleanPath}`;
}

/**
 * Builds a Feishu Interactive Card JSON 2.0 payload (VDGS9D6Q §3.2)
 * - Header template: red (high severity) / orange (medium/low severity)
 * - Body 4 sections:
 *   1) Signal badge + Company / Country / Grade or Competitor tag
 *   2) Before/After Diff evidence + Historical expo/CRM notes
 *   3) Auto-drafted "今日切入开发信" preview (subject + hook)
 *   4) Dual action buttons: primary Deep-Link `/outreach?draftId=<id>&source=radar` + source URL
 */
export function buildFeishuInteractiveCardPayload(
  alert: RadarAlertRecord,
  options?: {
    appBaseUrl?: string;
    signSecret?: string;
    timestampSec?: string;
  },
): Record<string, unknown> {
  const appBaseUrl = options?.appBaseUrl ?? process.env.FTA_PUBLIC_BASE_URL ?? "http://localhost:3000";
  const reviewUrl = buildAbsoluteUrl(appBaseUrl, alert.reviewDeepLink);
  const template = alert.severity === "high" ? "red" : "orange";
  const badgePrefix = alert.severity === "high" ? "红标商机" : "橙标动态";
  const signalLabel = getSignalLabelZh(alert.primarySignalType);
  const countryLabel = COUNTRY_NAME_ZH[alert.countryCode.toUpperCase()] ?? alert.countryCode;
  const roleTag =
    alert.targetType === "competitor"
      ? "重点同行竞品"
      : alert.accountGrade
        ? `${alert.accountGrade}级大买家`
        : "重点大买家";

  const title = `[${badgePrefix} · ${signalLabel}] ${alert.companyName} (${countryLabel} · ${roleTag})`;

  const cleanMd = (s: string, maxLen = 220) =>
    s
      .replace(/^#+\s*/gm, "")
      .replace(/\s*\|\s*#+\s*/g, " — ")
      .replace(/\s*\|\s*/g, " · ")
      .replace(/>\s*/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);

  const dedupHistory = (raw: string) => {
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const seg of raw.split(/[\n；;]+/)) {
      const t = seg.trim();
      if (!t) continue;
      const norm = t.replace(/^[^：:]+[：:]/, "").trim();
      if (seen.has(t) || (norm.length >= 8 && seen.has(norm))) continue;
      seen.add(t);
      if (norm.length >= 8) seen.add(norm);
      parts.push(t);
    }
    return parts.slice(0, 2).join("；");
  };

  const evidenceLines: string[] = [
    `**商机研判**：${alert.severity === "high" ? "高优先级（红标立即跟进）" : "中优先级（橙标关注）"} · **信号**：${signalLabel} · **官网**：\`${alert.rootDomain}\``,
    `**刚捕获的官网动态**：${cleanMd(alert.diffSummary, 220)}`,
  ];
  if (alert.signals.length > 1) {
    evidenceLines.push(
      `**同企聚合信号（共 ${alert.signals.length} 项）**：\n${alert.signals
        .slice(0, 4)
        .map((s, idx) => `${idx + 1}. [${getSignalLabelZh(s.signalType)}] ${cleanMd(s.diffSummary, 140)}`)
        .join("\n")}`,
    );
  }
  if (alert.beforeExcerpt) {
    evidenceLines.push(`**变更前原貌**：${cleanMd(alert.beforeExcerpt, 160)}`);
  }
  if (alert.afterExcerpt) {
    evidenceLines.push(`**变更后新增**：${cleanMd(alert.afterExcerpt, 220)}`);
  }
  if (alert.historicalContext) {
    const cleanHist = dedupHistory(alert.historicalContext);
    if (cleanHist) {
      evidenceLines.push(`**历史交情 / 展会备注**：${cleanHist}`);
    }
  }
  if (alert.suggestedOutreachAngle) {
    evidenceLines.push(`**助理建议打法**：${alert.suggestedOutreachAngle}`);
  }

  const draftLines: string[] = [
    `**今日切入开发信预览（草稿 \`${alert.draftId}\` 已备，点下方 2 步审核即可入队）**`,
    `**主旨**：${alert.draftSubject || alert.suggestedOutreachAngle}`,
    `> ${cleanMd(alert.draftPreview || alert.suggestedOutreachAngle || "已结合历史备注与我方认证优势生成针对性切入信，点击下方按钮 2 步审核发信。", 260)}`,
  ];

  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      schema: "2.0",
      config: {
        wide_screen_mode: true,
        enable_forward: true,
      },
      header: {
        template,
        title: {
          tag: "plain_text",
          content: title,
        },
        subtitle: {
          tag: "plain_text",
          content: `A5 监控雷达 · ${alert.targetType === "competitor" ? "同行异动抢单" : "大客户商机触发"} · 14天防刷屏已登记`,
        },
      },
      body: {
        elements: [
          {
            tag: "markdown",
            content: evidenceLines.join("\n"),
          },
          {
            tag: "hr",
          },
          {
            tag: "markdown",
            content: draftLines.join("\n"),
          },
          {
            tag: "column_set",
            flex_mode: "none",
            columns: [
              {
                tag: "column",
                width: "weighted",
                weight: 1,
                elements: [
                  {
                    tag: "button",
                    type: "primary",
                    text: {
                      tag: "plain_text",
                      content: "2步审核并入队发信",
                    },
                    behaviors: [
                      {
                        type: "open_url",
                        default_url: reviewUrl,
                      },
                    ],
                  },
                ],
              },
              {
                tag: "column",
                width: "weighted",
                weight: 1,
                elements: [
                  {
                    tag: "button",
                    type: "default",
                    text: {
                      tag: "plain_text",
                      content: "查看原文变化",
                    },
                    behaviors: [
                      {
                        type: "open_url",
                        default_url: alert.sourceUrl,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };

  if (options?.signSecret) {
    const ts = options.timestampSec ?? String(Math.floor(Date.now() / 1000));
    payload.timestamp = ts;
    payload.sign = computeFeishuSignature(ts, options.signSecret);
  }

  return payload;
}

/**
 * Builds a WeCom (企业微信) Markdown alert card payload from the exact same RadarAlertRecord (VDGS9D6Q §3.2)
 */
export function buildWeComMarkdownCardPayload(
  alert: RadarAlertRecord,
  options?: { appBaseUrl?: string },
): Record<string, unknown> {
  const appBaseUrl = options?.appBaseUrl ?? process.env.FTA_PUBLIC_BASE_URL ?? "http://localhost:3000";
  const reviewUrl = buildAbsoluteUrl(appBaseUrl, alert.reviewDeepLink);
  const signalLabel = getSignalLabelZh(alert.primarySignalType);
  const countryLabel = COUNTRY_NAME_ZH[alert.countryCode.toUpperCase()] ?? alert.countryCode;
  const roleTag =
    alert.targetType === "competitor"
      ? "重点同行竞品"
      : alert.accountGrade
        ? `${alert.accountGrade}级大买家`
        : "重点大买家";
  const levelTag =
    alert.severity === "high"
      ? `<font color="warning">【红标商机 · ${signalLabel}】</font>`
      : `<font color="info">【橙标动态 · ${signalLabel}】</font>`;

  const lines: string[] = [
    `${levelTag} **${alert.companyName}**（${countryLabel} · ${roleTag}）`,
    `> **变更证据**：${alert.diffSummary}`,
  ];

  if (alert.afterExcerpt) {
    lines.push(`> **新增原文**：${alert.afterExcerpt.slice(0, 220)}`);
  }
  if (alert.historicalContext) {
    lines.push(`> **历史备注**：${alert.historicalContext.slice(0, 200)}`);
  }
  if (alert.signals.length > 1) {
    lines.push(`> **同企聚合**：本次巡检共捕获 ${alert.signals.length} 条有效动态（已合并推送）`);
  }
  lines.push(
    `**今日切入开发信**（草稿 \`${alert.draftId}\`）：`,
    `> 主旨：${alert.draftSubject || alert.suggestedOutreachAngle}`,
    `> ${(alert.draftPreview || alert.suggestedOutreachAngle || "").slice(0, 240)}`,
    `[2步审核并入队发信](${reviewUrl})  |  [查看原文变化](${alert.sourceUrl})`,
  );

  return {
    msgtype: "markdown",
    markdown: {
      content: lines.join("\n"),
    },
  };
}

/**
 * Resolves active Feishu & WeCom webhook targets from ProviderService encrypted vault + env fallbacks.
 * Never exposes decrypted webhook URLs or signing secrets in return metadata or error strings.
 */
export async function resolveWebhookTargets(
  providers: ProviderService,
  channels?: Array<"feishu" | "wecom">,
): Promise<ResolvedWebhookTarget[]> {
  const allowSet = channels && channels.length > 0 ? new Set(channels) : null;
  const targets: ResolvedWebhookTarget[] = [];

  try {
    const config = await providers.getRawConfig();
    for (const slot of config.webhooks) {
      if (!slot.enabled) continue;
      if (allowSet && !allowSet.has(slot.kind)) continue;
      const url = await providers.vault.getSecret(slot.secretRef);
      if (!url || !url.trim()) continue;
      let signSecret: string | undefined;
      if (slot.kind === "feishu") {
        const signRef = slot.signSecretRef ?? `${slot.secretRef}.signSecret`;
        const s =
          (await providers.vault.getSecret(signRef)) ??
          (await providers.vault.getSecret(`${slot.secretRef}_secret`)) ??
          (await providers.vault.getSecret("feishu.signSecret"));
        if (s && s.trim()) signSecret = s.trim();
      }
      targets.push({
        slotId: slot.id,
        kind: slot.kind,
        label: slot.label,
        url: url.trim(),
        signSecret,
      });
    }
  } catch {
    // Fall through to env fallbacks
  }

  // Env fallbacks when no vault slots configured for that channel
  const hasFeishu = targets.some((t) => t.kind === "feishu");
  if (!hasFeishu && (!allowSet || allowSet.has("feishu")) && process.env.FEISHU_WEBHOOK_URL) {
    targets.push({
      slotId: "env-feishu",
      kind: "feishu",
      label: "飞书机器人 (ENV)",
      url: process.env.FEISHU_WEBHOOK_URL.trim(),
      signSecret: process.env.FEISHU_WEBHOOK_SECRET?.trim() || undefined,
    });
  }

  const hasWeCom = targets.some((t) => t.kind === "wecom");
  if (!hasWeCom && (!allowSet || allowSet.has("wecom")) && process.env.WECOM_WEBHOOK_URL) {
    targets.push({
      slotId: "env-wecom",
      kind: "wecom",
      label: "企业微信机器人 (ENV)",
      url: process.env.WECOM_WEBHOOK_URL.trim(),
    });
  }

  return targets;
}

/**
 * Pushes a RadarAlertRecord to all resolved Feishu/WeCom webhook targets with
 * exponential backoff retry (default 2 retries: 2s / 6s per VDGS9D6Q §3.2).
 */
export async function pushRadarAlertCards(
  alert: RadarAlertRecord,
  providers: ProviderService,
  options?: WebhookPushOptions,
): Promise<RadarCardDeliveryResult[]> {
  const targets =
    options?.explicitTargets ?? (await resolveWebhookTargets(providers, options?.channels));
  const retryDelaysMs = options?.retryDelaysMs ?? [2_000, 6_000];
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const fetchImpl = options?.fetchFn ?? fetch;

  if (targets.length === 0) {
    return [];
  }

  const results = await Promise.all(
    targets.map((target) =>
      deliverToSingleWebhook(alert, target, {
        appBaseUrl: options?.appBaseUrl,
        dryRun: options?.dryRun ?? false,
        retryDelaysMs,
        timeoutMs,
        fetchImpl,
      }),
    ),
  );

  return results;
}

async function deliverToSingleWebhook(
  alert: RadarAlertRecord,
  target: ResolvedWebhookTarget,
  cfg: {
    appBaseUrl?: string;
    dryRun: boolean;
    retryDelaysMs: number[];
    timeoutMs: number;
    fetchImpl: typeof fetch;
  },
): Promise<RadarCardDeliveryResult> {
  const started = Date.now();
  const payload =
    target.kind === "feishu"
      ? buildFeishuInteractiveCardPayload(alert, {
          appBaseUrl: cfg.appBaseUrl,
          signSecret: target.signSecret,
        })
      : buildWeComMarkdownCardPayload(alert, {
          appBaseUrl: cfg.appBaseUrl,
        });

  if (cfg.dryRun) {
    return RadarCardDeliveryResultSchema.parse({
      channel: target.kind,
      slotId: target.slotId,
      label: target.label,
      ok: true,
      dryRun: true,
      statusCode: 200,
      attempts: 1,
      latencyMs: Date.now() - started,
      deliveredAt: new Date().toISOString(),
    });
  }

  let attempts = 0;
  let lastStatusCode: number | null = null;
  let lastError = "";
  const maxAttempts = 1 + cfg.retryDelaysMs.length;

  for (let i = 0; i < maxAttempts; i++) {
    attempts += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const res = await cfg.fetchImpl(target.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      lastStatusCode = res.status;
      const bodyText = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        // non-JSON response
      }

      if (target.kind === "feishu") {
        const code =
          typeof parsed.code === "number"
            ? parsed.code
            : typeof parsed.StatusCode === "number"
              ? parsed.StatusCode
              : null;
        if (res.ok && (code === null || code === 0)) {
          return RadarCardDeliveryResultSchema.parse({
            channel: "feishu",
            slotId: target.slotId,
            label: target.label,
            ok: true,
            dryRun: false,
            statusCode: res.status,
            attempts,
            latencyMs: Date.now() - started,
            deliveredAt: new Date().toISOString(),
          });
        }
        lastError = `Feishu HTTP ${res.status}${code !== null ? ` code=${code}` : ""}: ${sanitizeErrorText(bodyText)}`;
      } else {
        const errcode = typeof parsed.errcode === "number" ? parsed.errcode : null;
        if (res.ok && (errcode === null || errcode === 0)) {
          return RadarCardDeliveryResultSchema.parse({
            channel: "wecom",
            slotId: target.slotId,
            label: target.label,
            ok: true,
            dryRun: false,
            statusCode: res.status,
            attempts,
            latencyMs: Date.now() - started,
            deliveredAt: new Date().toISOString(),
          });
        }
        lastError = `WeCom HTTP ${res.status}${errcode !== null ? ` errcode=${errcode}` : ""}: ${sanitizeErrorText(bodyText)}`;
      }
    } catch (err) {
      lastError = sanitizeErrorText((err as Error).message || String(err));
    } finally {
      clearTimeout(timer);
    }

    const delay = cfg.retryDelaysMs[i];
    if (delay !== undefined && i < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  return RadarCardDeliveryResultSchema.parse({
    channel: target.kind,
    slotId: target.slotId,
    label: target.label,
    ok: false,
    dryRun: false,
    statusCode: lastStatusCode,
    attempts,
    latencyMs: Date.now() - started,
    error: lastError.slice(0, 240),
    deliveredAt: new Date().toISOString(),
  });
}

function sanitizeErrorText(text: string): string {
  // Never leak webhook tokens/keys/secrets into alert logs
  return text
    .replace(/key=[a-zA-Z0-9_-]+/gi, "key=***")
    .replace(/hook\/[a-zA-Z0-9_-]+/gi, "hook/***")
    .replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer ***")
    .slice(0, 200);
}

export type { NotificationWebhookSlot };
