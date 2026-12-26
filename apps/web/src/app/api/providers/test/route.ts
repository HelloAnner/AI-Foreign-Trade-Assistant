import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { jsonError, jsonOk } from "@/lib/http";
import { getS0Service } from "@/app/api/s0/_lib";

export const dynamic = "force-dynamic";

const UiProviderInlineSchema = z.object({
  id: z.string().min(1),
  category: z.enum(["llm", "search", "fetch", "agent", "smtp", "imap", "webhook", "verifier"]),
  name: z.string().optional(),
  providerKey: z.string().optional(),
  baseUrl: z.string().default(""),
  apiKeyOrSecret: z.string().default(""),
  modelOrPort: z.string().default(""),
  encryption: z.enum(["SSL_465", "STARTTLS_587"]).optional(),
  enabled: z.boolean().default(true),
});

const TestProviderBodySchema = z.object({
  category: z.enum(["llm", "search", "fetch", "cloudAgent", "smtp", "imap", "webhook", "reacher"]),
  slotId: z.string().min(1),
  dryRun: z.boolean().optional(),
  provider: UiProviderInlineSchema.optional(),
});

function isMasked(val: string): boolean {
  return !val.trim() || val.includes("****") || val.includes("••••");
}

function isLocalEndpoint(hostOrUrl: string): boolean {
  return /(^|\/\/)(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(hostOrUrl.trim());
}

function parseUserPass(secret: string, fallbackUser: string): { user: string; pass: string } {
  const idx = secret.indexOf(":");
  if (idx > 0 && idx < secret.length - 1 && !secret.startsWith("http")) {
    return {
      user: secret.slice(0, idx).trim(),
      pass: secret.slice(idx + 1).trim(),
    };
  }
  return { user: fallbackUser, pass: secret };
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = TestProviderBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const { category, slotId, dryRun, provider } = parsed.data;

  // When Page 10 UI submits an inline provider card, run real connectivity probe via S0 ConnectivityTester
  if (provider) {
    const started = Date.now();
    const s0 = getS0Service();
    const rawSecret = isMasked(provider.apiKeyOrSecret)
      ? (await runtime.vault.getSecret(`hub.${provider.id}`)) ?? ""
      : provider.apiKeyOrSecret.trim();

    if (provider.category === "verifier") {
      if (!provider.enabled) {
        return jsonOk({
          ok: true,
          result: {
            ok: true,
            status: "degraded",
            latencyMs: 0,
            message: "未启用本地 Reacher Sidecar，系统自动使用 G1+G2 (node:dns MX) 平滑降级",
          },
        });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(provider.baseUrl, { method: "GET", signal: controller.signal });
        return jsonOk({
          ok: true,
          result: {
            ok: res.status < 500,
            status: res.status < 500 ? "connected" : "error",
            latencyMs: Date.now() - started,
            message: `Reacher Sidecar 响应 HTTP ${res.status}`,
          },
        });
      } catch (err) {
        return jsonOk({
          ok: true,
          result: {
            ok: false,
            status: "error",
            latencyMs: Date.now() - started,
            message: `Reacher Sidecar 连接失败: ${(err as Error).message}`,
          },
        });
      } finally {
        clearTimeout(timer);
      }
    }

    if (provider.category === "agent") {
      if (!provider.baseUrl.trim() || !rawSecret) {
        return jsonOk({
          ok: true,
          result: {
            ok: false,
            status: "error",
            latencyMs: Date.now() - started,
            message: "缺少 Cloud Agent Endpoint URL 或 API Key",
          },
        });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(provider.baseUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${rawSecret}`,
          },
          body: JSON.stringify({ url: "https://example.com", goal: "health-check", dryRun: true }),
          signal: controller.signal,
        });
        const ok = res.ok;
        return jsonOk({
          ok: true,
          result: {
            ok,
            status: ok ? "connected" : "error",
            latencyMs: Date.now() - started,
            message: ok
              ? `Cloud Agent 连通成功 (${provider.providerKey ?? "tinyfish"} · HTTP ${res.status})`
              : `Cloud Agent 测活失败 (HTTP ${res.status})`,
          },
        });
      } catch (err) {
        return jsonOk({
          ok: true,
          result: {
            ok: false,
            status: "error",
            latencyMs: Date.now() - started,
            message: `Cloud Agent 连接异常: ${(err as Error).message}`,
          },
        });
      } finally {
        clearTimeout(timer);
      }
    }

    if (provider.category === "llm") {
      const diag = await s0.testConnectivity({
        channel: "llm",
        provider: provider.providerKey || "openai-compatible",
        config: {
          baseUrl: provider.baseUrl,
          apiKey: rawSecret,
          model: provider.modelOrPort,
        },
        timeoutMs: 8000,
        dryRun: Boolean(dryRun),
      });
      return jsonOk({
        ok: true,
        result: {
          ok: diag.ok,
          status: diag.ok ? "connected" : "error",
          latencyMs: diag.latencyMs,
          message: diag.ok ? diag.diagnostic : `${diag.message} · ${diag.diagnostic}`,
        },
      });
    }

    if (provider.category === "search") {
      const pKey = (provider.providerKey || "tinyfish").toLowerCase().replace(/-search$/, "");
      const diag = await s0.testConnectivity({
        channel: "search",
        provider: pKey,
        config: {
          baseUrl: provider.baseUrl,
          apiKey: rawSecret,
        },
        timeoutMs: 8000,
        dryRun: Boolean(dryRun),
      });
      return jsonOk({
        ok: true,
        result: {
          ok: diag.ok,
          status: diag.ok ? "connected" : "error",
          latencyMs: diag.latencyMs,
          message: diag.ok ? diag.diagnostic : `${diag.message} · ${diag.diagnostic}`,
        },
      });
    }

    if (provider.category === "fetch") {
      const pKey = (provider.providerKey || "tinyfish").toLowerCase().replace(/-fetch$/, "");
      const diag = await s0.testConnectivity({
        channel: "fetch",
        provider: pKey,
        config: {
          baseUrl: provider.baseUrl,
          apiKey: rawSecret,
        },
        timeoutMs: 8000,
        dryRun: Boolean(dryRun),
      });
      return jsonOk({
        ok: true,
        result: {
          ok: diag.ok,
          status: diag.ok ? "connected" : "error",
          latencyMs: diag.latencyMs,
          message: diag.ok ? diag.diagnostic : `${diag.message} · ${diag.diagnostic}`,
        },
      });
    }

    if (provider.category === "smtp" || provider.category === "imap") {
      const company = await s0.getCompanyProfile();
      const fallbackUser =
        process.env.SMTP_USER ||
        company.profile.persona.contactEmail ||
        "ops@tradepilot.local";
      const { user, pass } = parseUserPass(rawSecret, fallbackUser);
      const port = Number(provider.modelOrPort) || (provider.category === "smtp" ? 465 : 993);
      const local = isLocalEndpoint(provider.baseUrl);
      const secure =
        provider.category === "smtp"
          ? provider.encryption === "STARTTLS_587"
            ? false
            : port === 465
          : port === 993;

      const diag = await s0.testConnectivity({
        channel: provider.category,
        provider: provider.baseUrl,
        config: {
          host: provider.baseUrl.trim(),
          port,
          secure,
          user,
          pass,
          rejectUnauthorized: !local,
        },
        timeoutMs: 8000,
        dryRun: Boolean(dryRun),
      });
      return jsonOk({
        ok: true,
        result: {
          ok: diag.ok,
          status: diag.ok ? "connected" : "error",
          latencyMs: diag.latencyMs,
          message: diag.ok ? diag.diagnostic : `${diag.message} · ${diag.diagnostic}`,
        },
      });
    }

    if (provider.category === "webhook") {
      const isWeCom = /qyapi\.weixin\.qq\.com/i.test(provider.baseUrl) || (provider.providerKey || "").includes("wecom");
      const diag = await s0.testConnectivity({
        channel: isWeCom ? "wecom" : "feishu",
        provider: provider.providerKey || (isWeCom ? "wecom-bot" : "feishu-bot"),
        config: {
          webhookUrl: provider.baseUrl.trim(),
          secret: rawSecret && !rawSecret.startsWith("http") ? rawSecret : "",
          allowCustomHost: isLocalEndpoint(provider.baseUrl),
        },
        timeoutMs: 8000,
        dryRun: Boolean(dryRun),
      });
      return jsonOk({
        ok: true,
        result: {
          ok: diag.ok,
          status: diag.ok ? "connected" : "error",
          latencyMs: diag.latencyMs,
          message: diag.ok ? diag.diagnostic : `${diag.message} · ${diag.diagnostic}`,
        },
      });
    }
  }

  // Standard wt-infra slot test against data/config/providers.json + secrets.enc.json
  const result = await runtime.providers.testConnectivity({ category, slotId, dryRun });
  return jsonOk({ ok: true, result });
}
