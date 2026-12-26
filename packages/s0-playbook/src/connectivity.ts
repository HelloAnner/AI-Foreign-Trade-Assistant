import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import {
  ConnectivityDiagnosticResultSchema,
  type ConnectivityDiagnosticResult,
  type SingleConnectivityTest,
} from "./schemas.js";
import type { S0FileStore } from "./store.js";
import { inferDefaultBaseUrl, inferDefaultModel, resolveLlmConfig } from "./pi-runtime.js";

function nowIso(): string {
  return new Date().toISOString();
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v.trim() : fallback;
}

function asNumber(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function asBoolean(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return fallback;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function diagnoseHttpFailure(status: number, body: string, channelLabel: string): {
  diagnostic: string;
  suggestion: string;
} {
  if (status === 401 || status === 403) {
    return {
      diagnostic: `${channelLabel} 鉴权失败 (HTTP ${status}): API Key 无效、已过期或权限不足。响应片段: ${body.slice(0, 160)}`,
      suggestion: "请核对 API Key 是否包含多余空格、是否已启用对应 API 权限或余额已耗尽。",
    };
  }
  if (status === 404) {
    return {
      diagnostic: `${channelLabel} 接口路径或模型名称不存在 (HTTP 404): ${body.slice(0, 160)}`,
      suggestion: "请检查 Base URL（是否漏写 /v1）与 Model 名称拼写是否正确。",
    };
  }
  if (status === 429) {
    return {
      diagnostic: `${channelLabel} 触发限流或额度不足 (HTTP 429): ${body.slice(0, 160)}`,
      suggestion: "请检查账户余额/配额限制，或在页面 10 配置备用 Provider 实现 429 自动故障切换。",
    };
  }
  if (status >= 500) {
    return {
      diagnostic: `${channelLabel} 上游服务暂时异常 (HTTP ${status}): ${body.slice(0, 160)}`,
      suggestion: "上游服务端故障，建议稍后重试或切换备选 Provider。",
    };
  }
  return {
    diagnostic: `${channelLabel} 请求失败 (HTTP ${status}): ${body.slice(0, 180)}`,
    suggestion: "请检查请求参数、Base URL 及网络连通性。",
  };
}

function diagnoseNetworkError(err: unknown, channelLabel: string): {
  diagnostic: string;
  suggestion: string;
} {
  const e = err as NodeJS.ErrnoException & { responseCode?: number; response?: string };
  const msg = e?.message || String(err);

  if (e?.name === "AbortError" || /aborted|timeout|ETIMEDOUT/i.test(msg)) {
    return {
      diagnostic: `${channelLabel} 连接超时 (${msg})`,
      suggestion: "请检查目标主机地址/端口是否可达、服务器防火墙或代理网络策略。",
    };
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return {
      diagnostic: `${channelLabel} DNS 解析失败 (${msg})`,
      suggestion: "请核对主机域名拼写是否正确。",
    };
  }
  if (/ECONNREFUSED/i.test(msg)) {
    return {
      diagnostic: `${channelLabel} 目标端口拒绝连接 (${msg})`,
      suggestion: "请核对端口号是否正确（如 SMTP 465/587、IMAP 993）及目标服务是否开启。",
    };
  }
  if (/535|auth|Authentication|Invalid login|LOGIN failed|credentials/i.test(msg)) {
    return {
      diagnostic: `${channelLabel} 账号密码/授权码认证被拒绝 (${msg.slice(0, 180)})`,
      suggestion: "QQ/163/Gmail/阿里企业邮等通常需在邮箱后台开启 SMTP/IMAP 服务并填写专用「客户端授权码」而非网页登录密码。",
    };
  }
  if (/SSL|TLS|wrong version number|certificate/i.test(msg)) {
    return {
      diagnostic: `${channelLabel} TLS/SSL 握手异常 (${msg.slice(0, 180)})`,
      suggestion: "请核对端口与 SSL 开关匹配关系：465/993 应开启 secure=true，587/143 应使用 STARTTLS (secure=false)。",
    };
  }
  return {
    diagnostic: `${channelLabel} 连通性检测失败: ${msg.slice(0, 200)}`,
    suggestion: "请核对配置参数与服务器出站网络。",
  };
}

export class ConnectivityTester {
  constructor(private readonly store: S0FileStore) {}

  async testOne(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    switch (input.channel) {
      case "llm":
        return this.testLlm(input);
      case "search":
        return this.testSearch(input);
      case "fetch":
        return this.testFetch(input);
      case "smtp":
        return this.testSmtp(input);
      case "imap":
        return this.testImap(input);
      case "feishu":
        return this.testFeishuWebhook(input);
      case "wecom":
        return this.testWeComWebhook(input);
    }
  }

  async testBatch(tests: SingleConnectivityTest[]): Promise<ConnectivityDiagnosticResult[]> {
    return Promise.all(tests.map((t) => this.testOne(t)));
  }

  // ---- 1. LLM Connectivity Test ----
  private async testLlm(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const explicitKey = asString(cfg.apiKey);
    const explicitProvider = input.provider || asString(cfg.provider);
    const explicitBaseUrl = asString(cfg.baseUrl);
    const explicitModel = asString(cfg.model);

    let resolved = explicitKey
      ? {
          provider: explicitProvider || "openai-compatible",
          baseUrl: (explicitBaseUrl || inferDefaultBaseUrl(explicitProvider || "openai")).replace(/\/+$/, ""),
          apiKey: explicitKey,
          model: explicitModel || inferDefaultModel(explicitProvider || "openai"),
          apiStyle:
            (explicitProvider || "").toLowerCase() === "anthropic" && !explicitBaseUrl.includes("/v1")
              ? ("anthropic" as const)
              : ("openai-completions" as const),
        }
      : await resolveLlmConfig(this.store);

    if (!resolved) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "llm",
        provider: explicitProvider || "unconfigured",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "未检测到 LLM API Key 配置",
        diagnostic: "请求参数、data/config/secrets.enc.json 与环境变量中均未找到可用的 LLM API Key。",
        suggestion: "请填写 apiKey、baseUrl 与 model（支持 OpenAI / DeepSeek / Claude / Gemini / OpenRouter / OpenAI-Compatible）。",
        testedAt: nowIso(),
      });
    }

    try {
      if (resolved.apiStyle === "anthropic") {
        const res = await fetchWithTimeout(
          `${resolved.baseUrl}/v1/messages`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": resolved.apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: resolved.model,
              max_tokens: 4,
              messages: [{ role: "user", content: "ping" }],
            }),
          },
          input.timeoutMs,
        );
        const latencyMs = Date.now() - start;
        if (!res.ok) {
          const text = await res.text();
          const diag = diagnoseHttpFailure(res.status, text, `LLM (${resolved.provider})`);
          return ConnectivityDiagnosticResultSchema.parse({
            channel: "llm",
            provider: resolved.provider,
            ok: false,
            latencyMs,
            statusCode: res.status,
            message: `Anthropic 测活失败 (HTTP ${res.status})`,
            diagnostic: diag.diagnostic,
            suggestion: diag.suggestion,
            testedAt: nowIso(),
          });
        }
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "llm",
          provider: resolved.provider,
          ok: true,
          latencyMs,
          statusCode: res.status,
          message: `LLM 连通成功 (${resolved.provider} / ${resolved.model})`,
          diagnostic: `Anthropic Messages 接口响应正常，模型 ${resolved.model} 可用，耗时 ${latencyMs}ms。`,
          suggestion: "",
          details: { model: resolved.model, baseUrl: resolved.baseUrl },
          testedAt: nowIso(),
        });
      }

      const endpoint = resolved.baseUrl.endsWith("/chat/completions")
        ? resolved.baseUrl
        : `${resolved.baseUrl}/chat/completions`;

      const res = await fetchWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${resolved.apiKey}`,
          },
          body: JSON.stringify({
            model: resolved.model,
            max_tokens: 4,
            temperature: 0,
            messages: [{ role: "user", content: "Reply with OK" }],
          }),
        },
        input.timeoutMs,
      );
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const text = await res.text();
        const diag = diagnoseHttpFailure(res.status, text, `LLM (${resolved.provider})`);
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "llm",
          provider: resolved.provider,
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `LLM 测活失败 (HTTP ${res.status})`,
          diagnostic: diag.diagnostic,
          suggestion: diag.suggestion,
          details: { model: resolved.model, baseUrl: resolved.baseUrl },
          testedAt: nowIso(),
        });
      }

      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
      };
      const reply = (data.choices?.[0]?.message?.content || "").trim();

      return ConnectivityDiagnosticResultSchema.parse({
        channel: "llm",
        provider: resolved.provider,
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: `LLM 连通成功 (${resolved.provider} / ${data.model || resolved.model})`,
        diagnostic: `对话补全接口实测通过，返回 "${reply.slice(0, 32) || "OK"}"，往返耗时 ${latencyMs}ms。`,
        suggestion: "",
        details: { model: data.model || resolved.model, baseUrl: resolved.baseUrl },
        testedAt: nowIso(),
      });
    } catch (err) {
      const diag = diagnoseNetworkError(err, `LLM (${resolved.provider})`);
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "llm",
        provider: resolved.provider,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: `LLM 连接异常 (${resolved.provider})`,
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        details: { model: resolved.model, baseUrl: resolved.baseUrl },
        testedAt: nowIso(),
      });
    }
  }

  // ---- 2. Search API Connectivity Test (TinySearch / Tavily / Serper / Exa / Brave) ----
  private async testSearch(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const provider = (input.provider || asString(cfg.provider) || "tavily").toLowerCase();
    const secrets = await this.store.readEncryptedSecrets();
    const savedSearch = (secrets.search as Record<string, unknown> | undefined) || {};

    const apiKey =
      asString(cfg.apiKey) ||
      asString(savedSearch.apiKey) ||
      (provider === "tinyfish"
        ? process.env.TINYFISH_API_KEY
        : provider === "tavily"
          ? process.env.TAVILY_API_KEY
          : provider === "serper"
            ? process.env.SERPER_API_KEY
            : provider === "exa"
              ? process.env.EXA_API_KEY
              : provider === "brave"
                ? process.env.BRAVE_API_KEY
                : "") ||
      "";

    if (!apiKey) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "search",
        provider,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: `未配置 ${provider} 搜索 API Key`,
        diagnostic: `缺少 ${provider} 所需的 apiKey，无法发起实时搜索测活。`,
        suggestion: "请在页面 10 或测试入参中填写 TinyFish / Tavily / Serper / Exa / Brave 的有效 API Key。",
        testedAt: nowIso(),
      });
    }

    try {
      let res: Response;
      if (provider === "serper") {
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || "https://google.serper.dev/search",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": apiKey },
            body: JSON.stringify({ q: "industrial ball valve germany", num: 1 }),
          },
          input.timeoutMs,
        );
      } else if (provider === "tavily") {
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || "https://api.tavily.com/search",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ api_key: apiKey, query: "industrial ball valve germany", max_results: 1 }),
          },
          input.timeoutMs,
        );
      } else if (provider === "brave") {
        res = await fetchWithTimeout(
          `${asString(cfg.baseUrl) || "https://api.search.brave.com/res/v1/web/search"}?q=industrial+valve&count=1`,
          {
            method: "GET",
            headers: { "x-subscription-token": apiKey, accept: "application/json" },
          },
          input.timeoutMs,
        );
      } else if (provider === "exa") {
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || "https://api.exa.ai/search",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": apiKey },
            body: JSON.stringify({ query: "industrial valve distributor germany", numResults: 1 }),
          },
          input.timeoutMs,
        );
      } else {
        // TinyFish TinySearch or generic bearer JSON search endpoint
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || process.env.TINYFISH_SEARCH_URL || "https://api.tinyfish.io/v1/search",
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ query: "industrial valve distributor germany", limit: 1 }),
          },
          input.timeoutMs,
        );
      }

      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const text = await res.text();
        const diag = diagnoseHttpFailure(res.status, text, `Search API (${provider})`);
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "search",
          provider,
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `搜索 API 测活失败 (${provider}, HTTP ${res.status})`,
          diagnostic: diag.diagnostic,
          suggestion: diag.suggestion,
          testedAt: nowIso(),
        });
      }

      return ConnectivityDiagnosticResultSchema.parse({
        channel: "search",
        provider,
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: `搜索 API 连通成功 (${provider})`,
        diagnostic: `${provider} 实时检索探针返回 HTTP ${res.status}，耗时 ${latencyMs}ms。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    } catch (err) {
      const diag = diagnoseNetworkError(err, `Search API (${provider})`);
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "search",
        provider,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: `搜索 API 连接异常 (${provider})`,
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        testedAt: nowIso(),
      });
    }
  }

  // ---- 3. Fetch API Connectivity Test (TinyFetch / Jina / Firecrawl / Direct HTTP) ----
  private async testFetch(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const provider = (input.provider || asString(cfg.provider) || "jina").toLowerCase();
    const testTargetUrl = asString(cfg.testUrl) || "https://example.com";

    try {
      let res: Response;
      if (provider === "tinyfish") {
        const apiKey = asString(cfg.apiKey) || process.env.TINYFISH_API_KEY || "";
        if (!apiKey) {
          return ConnectivityDiagnosticResultSchema.parse({
            channel: "fetch",
            provider,
            ok: false,
            latencyMs: Date.now() - start,
            statusCode: null,
            message: "未配置 TinyFish API Key",
            diagnostic: "TinyFetch 需要有效的 Bearer API Key。",
            suggestion: "请填写 TinyFish API Key 或切换至 Jina Reader / 直连清洗抓取。",
            testedAt: nowIso(),
          });
        }
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || process.env.TINYFISH_FETCH_URL || "https://api.tinyfish.io/v1/fetch",
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ url: testTargetUrl, format: "markdown" }),
          },
          input.timeoutMs,
        );
      } else if (provider === "firecrawl") {
        const apiKey = asString(cfg.apiKey) || process.env.FIRECRAWL_API_KEY || "";
        if (!apiKey) {
          return ConnectivityDiagnosticResultSchema.parse({
            channel: "fetch",
            provider,
            ok: false,
            latencyMs: Date.now() - start,
            statusCode: null,
            message: "未配置 Firecrawl API Key",
            diagnostic: "Firecrawl 需要有效的 Bearer API Key。",
            suggestion: "请填写 Firecrawl API Key。",
            testedAt: nowIso(),
          });
        }
        res = await fetchWithTimeout(
          asString(cfg.baseUrl) || "https://api.firecrawl.dev/v1/scrape",
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ url: testTargetUrl, formats: ["markdown"] }),
          },
          input.timeoutMs,
        );
      } else if (provider === "http-clean" || provider === "direct") {
        res = await fetchWithTimeout(testTargetUrl, { method: "GET" }, input.timeoutMs);
      } else {
        const headers: Record<string, string> = { accept: "text/markdown" };
        const jinaKey = asString(cfg.apiKey) || process.env.JINA_API_KEY;
        if (jinaKey) headers.authorization = `Bearer ${jinaKey}`;
        res = await fetchWithTimeout(`https://r.jina.ai/${testTargetUrl}`, { headers }, input.timeoutMs);
      }

      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const text = await res.text();
        const diag = diagnoseHttpFailure(res.status, text, `Fetch API (${provider})`);
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "fetch",
          provider,
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `网页抓取通道测活失败 (${provider}, HTTP ${res.status})`,
          diagnostic: diag.diagnostic,
          suggestion: diag.suggestion,
          testedAt: nowIso(),
        });
      }

      const bodyText = await res.text();
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "fetch",
        provider,
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: `网页抓取通道连通成功 (${provider})`,
        diagnostic: `成功抓取测试页 ${testTargetUrl}（返回 ${bodyText.length} 字符），耗时 ${latencyMs}ms。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    } catch (err) {
      const diag = diagnoseNetworkError(err, `Fetch API (${provider})`);
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "fetch",
        provider,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: `网页抓取通道连接异常 (${provider})`,
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        testedAt: nowIso(),
      });
    }
  }

  // ---- 4. SMTP Connectivity Test (real nodemailer.verify()) ----
  private async testSmtp(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const secrets = await this.store.readEncryptedSecrets();
    const savedSmtp = (secrets.smtp as Record<string, unknown> | undefined) || {};

    const host = asString(cfg.host) || asString(savedSmtp.host) || process.env.SMTP_HOST || "";
    const port = asNumber(cfg.port ?? savedSmtp.port ?? process.env.SMTP_PORT, 465);
    const secure = asBoolean(cfg.secure ?? savedSmtp.secure, port === 465);
    const user = asString(cfg.user) || asString(savedSmtp.user) || process.env.SMTP_USER || "";
    const pass = asString(cfg.pass) || asString(savedSmtp.pass) || process.env.SMTP_PASS || "";

    if (!host || !user || !pass) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "smtp",
        provider: host || "smtp",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "SMTP 配置不完整",
        diagnostic: `缺少必填字段: ${[!host && "host", !user && "user", !pass && "pass"].filter(Boolean).join(", ")}。`,
        suggestion: "请填写完整的 SMTP 服务器地址（如 smtp.exmail.qq.com / smtp.gmail.com）、端口（465/587）、发件箱账号与授权码。",
        testedAt: nowIso(),
      });
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: input.timeoutMs,
      greetingTimeout: input.timeoutMs,
      socketTimeout: input.timeoutMs,
      tls: {
        rejectUnauthorized: asBoolean(cfg.rejectUnauthorized, true),
      },
    });

    try {
      await transporter.verify();
      const latencyMs = Date.now() - start;
      transporter.close();
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "smtp",
        provider: `${host}:${port}`,
        ok: true,
        latencyMs,
        statusCode: 250,
        message: `SMTP 发信通道认证通过 (${host}:${port})`,
        diagnostic: `TCP/${secure ? "SSL" : "STARTTLS"} 握手与 AUTH 登录均成功，账号 ${user} 可正常发信，耗时 ${latencyMs}ms。`,
        suggestion: "",
        details: { host, port, secure, user },
        testedAt: nowIso(),
      });
    } catch (err) {
      transporter.close();
      const diag = diagnoseNetworkError(err, `SMTP (${host}:${port})`);
      const errCode = (err as { responseCode?: number })?.responseCode ?? null;
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "smtp",
        provider: `${host}:${port}`,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: typeof errCode === "number" ? errCode : null,
        message: `SMTP 连通测试失败 (${host}:${port})`,
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        details: { host, port, secure, user },
        testedAt: nowIso(),
      });
    }
  }

  // ---- 5. IMAP Connectivity Test (real ImapFlow connect + INBOX status + logout) ----
  private async testImap(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const secrets = await this.store.readEncryptedSecrets();
    const savedImap = (secrets.imap as Record<string, unknown> | undefined) || {};

    const host = asString(cfg.host) || asString(savedImap.host) || process.env.IMAP_HOST || "";
    const port = asNumber(cfg.port ?? savedImap.port ?? process.env.IMAP_PORT, 993);
    const secure = asBoolean(cfg.secure ?? savedImap.secure, port === 993);
    const user = asString(cfg.user) || asString(savedImap.user) || process.env.IMAP_USER || "";
    const pass = asString(cfg.pass) || asString(savedImap.pass) || process.env.IMAP_PASS || "";

    if (!host || !user || !pass) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "imap",
        provider: host || "imap",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "IMAP 配置不完整",
        diagnostic: `缺少必填字段: ${[!host && "host", !user && "user", !pass && "pass"].filter(Boolean).join(", ")}。`,
        suggestion: "请填写完整的 IMAP 服务器地址（如 imap.exmail.qq.com / imap.gmail.com）、端口（993）、收件箱账号与授权码，用于自动回信熔断。",
        testedAt: nowIso(),
      });
    }

    const client = new ImapFlow({
      host,
      port,
      secure,
      auth: { user, pass },
      logger: false,
      connectionTimeout: input.timeoutMs,
      greetingTimeout: input.timeoutMs,
      socketTimeout: input.timeoutMs,
      tls: {
        rejectUnauthorized: asBoolean(cfg.rejectUnauthorized, true),
      },
    });

    try {
      await client.connect();
      const status = await client.status("INBOX", { messages: true, unseen: true });
      await client.logout();
      const latencyMs = Date.now() - start;

      return ConnectivityDiagnosticResultSchema.parse({
        channel: "imap",
        provider: `${host}:${port}`,
        ok: true,
        latencyMs,
        statusCode: 200,
        message: `IMAP 收信与回信熔断通道连通成功 (${host}:${port})`,
        diagnostic: `IMAP 登录并读取 INBOX 成功（总邮件 ${status.messages ?? 0} 封，未读 ${status.unseen ?? 0} 封），耗时 ${latencyMs}ms。`,
        suggestion: "",
        details: {
          host,
          port,
          secure,
          user,
          inboxMessages: status.messages ?? 0,
          inboxUnseen: status.unseen ?? 0,
        },
        testedAt: nowIso(),
      });
    } catch (err) {
      client.close();
      const diag = diagnoseNetworkError(err, `IMAP (${host}:${port})`);
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "imap",
        provider: `${host}:${port}`,
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: `IMAP 连通测试失败 (${host}:${port})`,
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        details: { host, port, secure, user },
        testedAt: nowIso(),
      });
    }
  }

  // ---- 6. Feishu Webhook Connectivity Test ----
  private async testFeishuWebhook(
    input: SingleConnectivityTest,
  ): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const secrets = await this.store.readEncryptedSecrets();
    const savedWebhook = (secrets.feishu as Record<string, unknown> | undefined) || {};

    const webhookUrl =
      asString(cfg.webhookUrl) ||
      asString(cfg.url) ||
      asString(savedWebhook.webhookUrl) ||
      process.env.FEISHU_WEBHOOK_URL ||
      "";
    const signSecret =
      asString(cfg.secret) ||
      asString(savedWebhook.secret) ||
      process.env.FEISHU_WEBHOOK_SECRET ||
      "";

    if (!webhookUrl) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "未配置飞书机器人 Webhook 地址",
        diagnostic: "缺少 webhookUrl 参数。",
        suggestion: "请在飞书群设置 -> 群机器人 -> 添加自定义机器人后复制 https://open.feishu.cn/open-apis/bot/v2/hook/... 地址。",
        testedAt: nowIso(),
      });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(webhookUrl);
    } catch {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "飞书 Webhook URL 格式无效",
        diagnostic: `无法解析 URL: ${webhookUrl}`,
        suggestion: "请粘贴完整的 https:// 飞书自定义机器人 Webhook 地址。",
        testedAt: nowIso(),
      });
    }

    const isFeishuHost =
      /^(open\.feishu\.cn|open\.larksuite\.com|localhost|127\.0\.0\.1)$/i.test(parsedUrl.hostname);
    if (!isFeishuHost && !asBoolean(cfg.allowCustomHost, false)) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "非飞书官方 Webhook 域名",
        diagnostic: `检测到主机名 ${parsedUrl.hostname}，标准飞书/Lark 机器人域名应为 open.feishu.cn 或 open.larksuite.com。`,
        suggestion: "请检查是否误填了企业微信或普通网页链接（若使用内网代理可传 allowCustomHost: true）。",
        testedAt: nowIso(),
      });
    }

    if (input.dryRun) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: true,
        latencyMs: Date.now() - start,
        statusCode: 200,
        message: "飞书 Webhook 格式与签名配置校验通过（Dry-Run）",
        diagnostic: `URL 结构合法 (${parsedUrl.hostname})，${signSecret ? "已启用 HMAC-SHA256 签名" : "未配置签名密钥"}。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    }

    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload: Record<string, unknown> = {
      msg_type: "text",
      content: {
        text: asString(cfg.testMessage) || "[AI 外贸获客系统] 飞书告警通道连通性测试成功（S0 Connectivity Probe）",
      },
    };
    if (signSecret) {
      const stringToSign = `${timestamp}\n${signSecret}`;
      const sign = crypto.createHmac("sha256", stringToSign).update("").digest("base64");
      payload.timestamp = timestamp;
      payload.sign = sign;
    }

    try {
      const res = await fetchWithTimeout(
        webhookUrl,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
        input.timeoutMs,
      );
      const latencyMs = Date.now() - start;
      const bodyText = await res.text();
      let parsedBody: Record<string, unknown> = {};
      try {
        parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        // non-JSON response
      }

      const code = typeof parsedBody.code === "number" ? parsedBody.code : typeof parsedBody.StatusCode === "number" ? parsedBody.StatusCode : null;
      const ok = res.ok && (code === null || code === 0);

      if (!ok) {
        let suggestion = "请核对 Webhook Token 是否已失效或机器人是否被移出群聊。";
        if (code === 19021) suggestion = "飞书签名校验失败（code=19021），请核对「签名校验密钥」与机器人后台是否完全一致。";
        if (code === 19024) suggestion = "飞书关键词校验未通过（code=19024），请在机器人安全设置添加关键词「外贸」或在 testMessage 中包含安全关键词。";
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "feishu",
          provider: "feishu-webhook",
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `飞书 Webhook 推送失败 (HTTP ${res.status}${code !== null ? `, code=${code}` : ""})`,
          diagnostic: `飞书接口返回: ${bodyText.slice(0, 200)}`,
          suggestion,
          testedAt: nowIso(),
        });
      }

      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: "飞书机器人 Webhook 测通成功",
        diagnostic: `飞书群已成功接收测试告警消息（code=0），往返耗时 ${latencyMs}ms。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    } catch (err) {
      const diag = diagnoseNetworkError(err, "飞书 Webhook");
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "feishu",
        provider: "feishu-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "飞书 Webhook 连接异常",
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        testedAt: nowIso(),
      });
    }
  }

  // ---- 7. WeCom (企业微信) Webhook Connectivity Test ----
  private async testWeComWebhook(
    input: SingleConnectivityTest,
  ): Promise<ConnectivityDiagnosticResult> {
    const start = Date.now();
    const cfg = input.config || {};
    const secrets = await this.store.readEncryptedSecrets();
    const savedWeCom = (secrets.wecom as Record<string, unknown> | undefined) || {};

    const webhookUrl =
      asString(cfg.webhookUrl) ||
      asString(cfg.url) ||
      asString(savedWeCom.webhookUrl) ||
      process.env.WECOM_WEBHOOK_URL ||
      "";

    if (!webhookUrl) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "未配置企业微信群机器人 Webhook 地址",
        diagnostic: "缺少 webhookUrl 参数。",
        suggestion: "请在企业微信群中添加群机器人并复制 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=... 地址。",
        testedAt: nowIso(),
      });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(webhookUrl);
    } catch {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "企业微信 Webhook URL 格式无效",
        diagnostic: `无法解析 URL: ${webhookUrl}`,
        suggestion: "请粘贴完整的 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=... 地址。",
        testedAt: nowIso(),
      });
    }

    const isWeComHost = /^(qyapi\.weixin\.qq\.com|localhost|127\.0\.0\.1)$/i.test(parsedUrl.hostname);
    if (!isWeComHost && !asBoolean(cfg.allowCustomHost, false)) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "非企业微信官方 Webhook 域名",
        diagnostic: `检测到主机名 ${parsedUrl.hostname}，企业微信群机器人域名应为 qyapi.weixin.qq.com。`,
        suggestion: "请核对是否误填了飞书或其他地址。",
        testedAt: nowIso(),
      });
    }

    if (input.dryRun) {
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: true,
        latencyMs: Date.now() - start,
        statusCode: 200,
        message: "企业微信 Webhook 格式校验通过（Dry-Run）",
        diagnostic: `URL 结构合法 (${parsedUrl.hostname})。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    }

    try {
      const res = await fetchWithTimeout(
        webhookUrl,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            msgtype: "text",
            text: {
              content:
                asString(cfg.testMessage) ||
                "[AI 外贸获客系统] 企业微信机器人通道连通性测试成功（S0 Connectivity Probe）",
            },
          }),
        },
        input.timeoutMs,
      );
      const latencyMs = Date.now() - start;
      const bodyText = await res.text();
      let parsedBody: Record<string, unknown> = {};
      try {
        parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        // non-JSON
      }

      const errcode = typeof parsedBody.errcode === "number" ? parsedBody.errcode : null;
      const ok = res.ok && (errcode === null || errcode === 0);

      if (!ok) {
        let suggestion = "请核对企微机器人 key 参数是否有效，或机器人是否被删除。";
        if (errcode === 93000) suggestion = "企业微信 Webhook key 无效（errcode=93000），请重新复制机器人 Webhook URL。";
        return ConnectivityDiagnosticResultSchema.parse({
          channel: "wecom",
          provider: "wecom-webhook",
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `企业微信 Webhook 推送失败 (HTTP ${res.status}${errcode !== null ? `, errcode=${errcode}` : ""})`,
          diagnostic: `企业微信接口返回: ${bodyText.slice(0, 200)}`,
          suggestion,
          testedAt: nowIso(),
        });
      }

      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: "企业微信机器人 Webhook 测通成功",
        diagnostic: `企业微信群已成功接收测试消息（errcode=0），往返耗时 ${latencyMs}ms。`,
        suggestion: "",
        testedAt: nowIso(),
      });
    } catch (err) {
      const diag = diagnoseNetworkError(err, "企业微信 Webhook");
      return ConnectivityDiagnosticResultSchema.parse({
        channel: "wecom",
        provider: "wecom-webhook",
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: null,
        message: "企业微信 Webhook 连接异常",
        diagnostic: diag.diagnostic,
        suggestion: diag.suggestion,
        testedAt: nowIso(),
      });
    }
  }
}
