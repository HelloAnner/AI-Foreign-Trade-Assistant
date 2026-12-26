import crypto from "node:crypto";
import type { ProviderService } from "@fta/core";
import {
  ReplyNotificationDeliverySchema,
  type ReplyNotificationDelivery,
  type UnifiedReplyInboxItem,
} from "./schemas.js";

export interface ResolvedReplyWebhookTarget {
  slotId: string;
  kind: "feishu" | "wecom";
  label: string;
  url: string;
  signSecret?: string;
}

export interface ReplyPushOptions {
  appBaseUrl?: string;
  dryRun?: boolean;
  channels?: Array<"feishu" | "wecom">;
  explicitTargets?: ResolvedReplyWebhookTarget[];
  retryDelaysMs?: number[];
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

const MATCH_METHOD_LABEL_ZH: Record<UnifiedReplyInboxItem["matchMethod"], string> = {
  rfc_headers: "RFC 会话头精确匹配 (In-Reply-To / References)",
  contact_email: "原联系人邮箱直回匹配",
  company_domain: "同域同事跨人转接匹配 (防社死熔断)",
};

function computeFeishuSignature(timestampSec: string, secret: string): string {
  return crypto
    .createHmac("sha256", `${timestampSec}\n${secret}`)
    .update("")
    .digest("base64");
}

function buildAbsoluteUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${baseUrl.replace(/\/+$/, "")}${pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`}`;
}

function sanitizeWebhookError(text: string): string {
  return text
    .replace(/key=[a-zA-Z0-9_-]+/gi, "key=***")
    .replace(/hook\/[a-zA-Z0-9_-]+/gi, "hook/***")
    .replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer ***")
    .slice(0, 220);
}

/**
 * Builds Feishu Interactive Card JSON 2.0 for High-Intent RFQ (`positive_rfq`)
 * or Internal Referral (`referral`) replies with ready-to-use AI reply draft (VDGS9D6Q §5.2 & D5.1 DoD #4).
 */
export function buildHotReplyFeishuCardPayload(
  item: UnifiedReplyInboxItem,
  options?: { appBaseUrl?: string; signSecret?: string; timestampSec?: string },
): Record<string, unknown> {
  const appBaseUrl = options?.appBaseUrl ?? process.env.FTA_PUBLIC_BASE_URL ?? "http://localhost:3000";
  const inboxUrl = buildAbsoluteUrl(
    appBaseUrl,
    `/outreach?view=inbox&domain=${encodeURIComponent(item.rootDomain)}&threadId=${encodeURIComponent(`thr_live_${item.id}`)}&replyId=${encodeURIComponent(item.id)}`,
  );
  const companyUrl = buildAbsoluteUrl(
    appBaseUrl,
    `/customers?domain=${encodeURIComponent(item.rootDomain)}`,
  );

  const isReferral = item.intent === "referral";
  const template = isReferral ? "blue" : "green";
  const badge = isReferral ? "内部转介 · 新接口人" : "高意向询盘 · 立即抢单";
  const title = `[${badge}] ${item.companyName} (${item.countryCode} · ${item.accountGrade}级)`;

  const cancelledLabel =
    item.cancelledStepKeys.length > 0
      ? `已原子熔断后续待发步：${item.cancelledStepKeys.join(" / ")}（零追发社死风险）`
      : "序列已锁定熔断状态（零追发风险）";

  const detailLines: string[] = [
    `**回信人**：${item.fromName ? `${item.fromName} ` : ""}\`${item.fromEmail}\` · **归属公司**：\`${item.rootDomain}\``,
    `**会话关联方式**：${MATCH_METHOD_LABEL_ZH[item.matchMethod]}`,
    `**自动熔断状态**：${cancelledLabel}`,
    `**AI 意向研判**：${item.intentSummaryZh}（置信度 ${Math.round(item.intentConfidence * 100)}%）`,
  ];

  if (item.referredContact) {
    detailLines.push(
      `**自动抽取转介同事**：${item.referredContact.fullName} \`${item.referredContact.email}\`${item.referredContact.title ? `（${item.referredContact.title}）` : ""} — 已自动写入 \`dmu-contacts.json\``,
    );
  }

  detailLines.push(
    `**客户回信原文**：\n> **${item.subject || "(无主题)"}**\n> ${item.cleanReplyText.replace(/\s+/g, " ").trim().slice(0, 320)}`,
  );

  const draftLines: string[] = [
    `**AI 回复建议草稿（已结合 S0-A 认证/MOQ/交期生成，可一键采纳）**`,
    `**建议主题**：${item.suggestedReplySubject}`,
    `> ${item.suggestedReplyDraft.replace(/\n+/g, "\n> ").slice(0, 900)}`,
  ];

  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      schema: "2.0",
      config: { wide_screen_mode: true, enable_forward: true },
      header: {
        template,
        title: { tag: "plain_text", content: title },
        subtitle: {
          tag: "plain_text",
          content: `A6 IMAP 回信熔断引擎 · 意图=${item.intent} · 请及时回复转化`,
        },
      },
      body: {
        elements: [
          { tag: "markdown", content: detailLines.join("\n") },
          { tag: "hr" },
          { tag: "markdown", content: draftLines.join("\n") },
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
                    text: { tag: "plain_text", content: "打开收件箱一键采纳草稿" },
                    behaviors: [{ type: "open_url", default_url: inboxUrl }],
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
                    text: { tag: "plain_text", content: "查看客户 360° 档案" },
                    behaviors: [{ type: "open_url", default_url: companyUrl }],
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

export function buildHotReplyWeComPayload(
  item: UnifiedReplyInboxItem,
  options?: { appBaseUrl?: string },
): Record<string, unknown> {
  const appBaseUrl = options?.appBaseUrl ?? process.env.FTA_PUBLIC_BASE_URL ?? "http://localhost:3000";
  const inboxUrl = buildAbsoluteUrl(
    appBaseUrl,
    `/outreach?view=inbox&domain=${encodeURIComponent(item.rootDomain)}&threadId=${encodeURIComponent(`thr_live_${item.id}`)}&replyId=${encodeURIComponent(item.id)}`,
  );
  const badge =
    item.intent === "referral"
      ? `<font color="info">【内部转介 · 新接口人】</font>`
      : `<font color="info">【高意向询盘 · 立即抢单】</font>`;

  const lines = [
    `${badge} **${item.companyName}**（${item.countryCode} · ${item.accountGrade}级）`,
    `> **回信人**：${item.fromEmail}（${MATCH_METHOD_LABEL_ZH[item.matchMethod]}）`,
    `> **熔断状态**：已自动取消后续待发步 ${item.cancelledStepKeys.join("/") || "全部"}`,
    `> **回信摘要**：${item.intentSummaryZh}`,
    ...(item.referredContact
      ? [`> **转介同事**：${item.referredContact.fullName} (${item.referredContact.email})`]
      : []),
    `> **客户原文**：${item.cleanReplyText.replace(/\s+/g, " ").trim().slice(0, 220)}`,
    `**AI 回复建议草稿**：\n> ${item.suggestedReplyDraft.replace(/\s+/g, " ").trim().slice(0, 280)}`,
    `[打开统一收件箱采纳回复](${inboxUrl})`,
  ];

  return {
    msgtype: "markdown",
    markdown: { content: lines.join("\n") },
  };
}

export async function resolveReplyWebhookTargets(
  providers: ProviderService,
  channels?: Array<"feishu" | "wecom">,
): Promise<ResolvedReplyWebhookTarget[]> {
  const allowSet = channels && channels.length > 0 ? new Set(channels) : null;
  const targets: ResolvedReplyWebhookTarget[] = [];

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
    // env fallback
  }

  if (!targets.some((t) => t.kind === "feishu") && (!allowSet || allowSet.has("feishu")) && process.env.FEISHU_WEBHOOK_URL) {
    targets.push({
      slotId: "env-feishu",
      kind: "feishu",
      label: "飞书机器人 (ENV)",
      url: process.env.FEISHU_WEBHOOK_URL.trim(),
      signSecret: process.env.FEISHU_WEBHOOK_SECRET?.trim() || undefined,
    });
  }

  if (!targets.some((t) => t.kind === "wecom") && (!allowSet || allowSet.has("wecom")) && process.env.WECOM_WEBHOOK_URL) {
    targets.push({
      slotId: "env-wecom",
      kind: "wecom",
      label: "企业微信机器人 (ENV)",
      url: process.env.WECOM_WEBHOOK_URL.trim(),
    });
  }

  return targets;
}

export async function pushHotReplyCards(
  item: UnifiedReplyInboxItem,
  providers: ProviderService,
  options?: ReplyPushOptions,
): Promise<ReplyNotificationDelivery[]> {
  const targets =
    options?.explicitTargets ?? (await resolveReplyWebhookTargets(providers, options?.channels));
  if (targets.length === 0) return [];

  const retryDelaysMs = options?.retryDelaysMs ?? [1_500, 4_000];
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const fetchImpl = options?.fetchFn ?? fetch;

  return Promise.all(
    targets.map(async (target) => {
      const started = Date.now();
      const payload =
        target.kind === "feishu"
          ? buildHotReplyFeishuCardPayload(item, {
              appBaseUrl: options?.appBaseUrl,
              signSecret: target.signSecret,
            })
          : buildHotReplyWeComPayload(item, {
              appBaseUrl: options?.appBaseUrl,
            });

      if (options?.dryRun) {
        return ReplyNotificationDeliverySchema.parse({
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
      const maxAttempts = 1 + retryDelaysMs.length;

      for (let i = 0; i < maxAttempts; i++) {
        attempts += 1;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetchImpl(target.url, {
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
            // ignore
          }
          if (target.kind === "feishu") {
            const code =
              typeof parsed.code === "number"
                ? parsed.code
                : typeof parsed.StatusCode === "number"
                  ? parsed.StatusCode
                  : null;
            if (res.ok && (code === null || code === 0)) {
              return ReplyNotificationDeliverySchema.parse({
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
            lastError = `Feishu HTTP ${res.status}: ${sanitizeWebhookError(bodyText)}`;
          } else {
            const errcode = typeof parsed.errcode === "number" ? parsed.errcode : null;
            if (res.ok && (errcode === null || errcode === 0)) {
              return ReplyNotificationDeliverySchema.parse({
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
            lastError = `WeCom HTTP ${res.status}: ${sanitizeWebhookError(bodyText)}`;
          }
        } catch (err) {
          lastError = sanitizeWebhookError((err as Error).message || String(err));
        } finally {
          clearTimeout(timer);
        }

        const delay = retryDelaysMs[i];
        if (delay !== undefined && i < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, delay));
        }
      }

      return ReplyNotificationDeliverySchema.parse({
        channel: target.kind,
        slotId: target.slotId,
        label: target.label,
        ok: false,
        dryRun: false,
        statusCode: lastStatusCode,
        attempts,
        latencyMs: Date.now() - started,
        error: lastError.slice(0, 220),
        deliveredAt: new Date().toISOString(),
      });
    }),
  );
}
