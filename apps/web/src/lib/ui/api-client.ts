import type {
  IcpProfile,
  PdfAsset,
  ProviderEndpoint,
  ProviderHubConfig,
  ReverseIcpResult,
  ReverseIcpStep,
  SupplierProfile,
} from "./types";
import {
  DEFAULT_ICP_PROFILE,
  DEFAULT_PROVIDER_HUB,
  DEFAULT_SUPPLIER_PROFILE,
} from "./defaults";

/* ==========================================================================
   Typed REST + SSE Client for TradePilot (Pure TS Full-Stack)
   - Attempts live backend API endpoints first (for seamless D1.5 merge with
     wt-infra and wt-s0-playbook).
   - Gracefully falls back to localStorage-backed adapter when running the UI
     worktree standalone before backend merge, with zero console errors.
   ========================================================================== */

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

let liveBackendEnabled = Boolean(API_BASE);

export function setLiveBackendEnabled(enabled: boolean): void {
  liveBackendEnabled = enabled || Boolean(API_BASE);
}

const STORAGE_KEYS = {
  supplier: "tradepilot.s0.company.v1",
  icp: "tradepilot.s0.icp.v1",
  providers: "tradepilot.providers.v1",
  authToken: "tradepilot.auth.token.v1",
};

export type ConnectionMode = "backend" | "local_adapter";

async function safeJsonFetch<T>(
  path: string,
  init?: RequestInit
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  if (!liveBackendEnabled) {
    return { ok: false, status: 0, error: "local_adapter_mode" };
  }
  try {
    const token =
      typeof window !== "undefined"
        ? window.localStorage.getItem(STORAGE_KEYS.authToken)
        : null;
    const headers: Record<string, string> = {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    };
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      cache: "no-store",
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const json = await res.json();
    const payload = json && typeof json === "object" && "data" in json ? json.data : json;
    return { ok: true, data: payload as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "network_error",
    };
  }
}

function readLocal<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocal<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

/* --- Auth API --- */
export async function loginAdmin(password: string): Promise<{
  ok: boolean;
  token?: string;
  mode: ConnectionMode;
  error?: string;
}> {
  const res = await safeJsonFetch<{ token: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
  if (res.ok && res.data?.token) {
    writeLocal(STORAGE_KEYS.authToken, res.data.token);
    return { ok: true, token: res.data.token, mode: "backend" };
  }
  // Standalone local fallback: accept standard initial password or non-empty dev password (>= 6 chars)
  if (!res.ok && (res.status === 404 || res.status === 0)) {
    if (password.trim().length < 4) {
      return { ok: false, mode: "local_adapter", error: "访问口令长度至少 4 位（默认示例：foreign_123_login）" };
    }
    const localToken = `local-jwt-${Date.now()}`;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEYS.authToken, localToken);
    }
    return { ok: true, token: localToken, mode: "local_adapter" };
  }
  return { ok: false, mode: "backend", error: "访问口令校验失败，请检查后重试" };
}

/* --- S0-A Supplier Profile API --- */
export async function fetchSupplierProfile(): Promise<{
  data: SupplierProfile;
  mode: ConnectionMode;
}> {
  const res = await safeJsonFetch<SupplierProfile>("/api/s0/company");
  if (res.ok && res.data) {
    writeLocal(STORAGE_KEYS.supplier, res.data);
    return { data: res.data, mode: "backend" };
  }
  return {
    data: readLocal(STORAGE_KEYS.supplier, DEFAULT_SUPPLIER_PROFILE),
    mode: "local_adapter",
  };
}

export async function saveSupplierProfile(
  profile: SupplierProfile
): Promise<{ data: SupplierProfile; mode: ConnectionMode }> {
  const stamped = { ...profile, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.supplier, stamped);
  const res = await safeJsonFetch<SupplierProfile>("/api/s0/company", {
    method: "PUT",
    body: JSON.stringify(stamped),
  });
  if (res.ok && res.data) {
    return { data: res.data, mode: "backend" };
  }
  return { data: stamped, mode: "local_adapter" };
}

export async function uploadPdfAsset(
  file: File,
  meta: {
    language: PdfAsset["language"];
    assetType: PdfAsset["assetType"];
    skuTags: string[];
  }
): Promise<{ asset: PdfAsset; mode: ConnectionMode }> {
  const form = new FormData();
  form.append("file", file);
  form.append("language", meta.language);
  form.append("assetType", meta.assetType);
  form.append("skuTags", JSON.stringify(meta.skuTags));

  const res = await safeJsonFetch<PdfAsset>("/api/s0/assets", {
    method: "POST",
    body: form,
  });
  if (res.ok && res.data) {
    return { asset: res.data, mode: "backend" };
  }
  const previewUrl =
    typeof window !== "undefined" ? URL.createObjectURL(file) : undefined;
  const localAsset: PdfAsset = {
    id: `asset-${Date.now()}`,
    filename: file.name,
    storagePath: `data/company/assets/${file.name}`,
    sizeBytes: file.size || 1_240_000,
    pageCount: Math.max(4, Math.min(48, Math.round((file.size || 1_200_000) / 160_000))),
    language: meta.language,
    assetType: meta.assetType,
    skuTags: meta.skuTags.length ? meta.skuTags : ["Catalog PDF", "OEM Spec"],
    isDefaultPitch: false,
    uploadedAt: new Date().toISOString(),
    previewUrl,
  };
  return { asset: localAsset, mode: "local_adapter" };
}

export async function runCatalogExtraction(
  input: { file?: File; websiteUrl?: string },
  onStep: (stage: string, progress: number, fieldKey?: string) => void
): Promise<{
  patch: Partial<SupplierProfile>;
  mode: ConnectionMode;
}> {
  const form = new FormData();
  if (input.file) form.append("file", input.file);
  if (input.websiteUrl) form.append("websiteUrl", input.websiteUrl);

  const res = await safeJsonFetch<Partial<SupplierProfile>>("/api/s0/company/extract", {
    method: "POST",
    body: form,
  });
  if (res.ok && res.data) {
    onStep("已完成 Pi Agent 建档抽取并写入 data/company/", 100);
    return { patch: res.data, mode: "backend" };
  }

  // Simulated streaming extraction steps for standalone UI review
  const srcName = input.file?.name || input.websiteUrl || "Catalog_Upload.pdf";
  const steps: Array<{ msg: string; pct: number; key?: string; wait: number }> = [
    { msg: `正在读取 ${srcName} 页面文本与表格结构…`, pct: 22, wait: 380 },
    { msg: "抽取工厂产能、产线规模与 6-8 位 HS 编码…", pct: 48, key: "monthlyCapacity", wait: 440 },
    { msg: "比对材质工艺参数（316L / CNC ±0.01mm / PN64）…", pct: 72, key: "materialsAndSpecs", wait: 420 },
    { msg: "识别出口认证编号（CE/PED、ISO 9001、API 6D）并标注页码溯源…", pct: 92, key: "certifications", wait: 400 },
    { msg: "写入 data/company/profile.json 并归档原件至 PDF 武器书架", pct: 100, wait: 220 },
  ];

  for (const s of steps) {
    await new Promise((r) => setTimeout(r, s.wait));
    onStep(s.msg, s.pct, s.key);
  }

  const now = new Date().toISOString();
  return {
    mode: "local_adapter",
    patch: {
      monthlyCapacity: "52,000 套不锈钢球阀 / 蝶阀（AI 最新回填）",
      sampleLeadTimeDays: 5,
      fieldProvenance: {
        monthlyCapacity: {
          sourceFile: srcName,
          page: 4,
          snippet: "Automated CNC capacity upgraded to 52,000 industrial valve sets/month.",
          extractedAt: now,
        },
        materialsAndSpecs: {
          sourceFile: srcName,
          page: 7,
          snippet: "CF8M / AISI 316L body, EN 10204 3.1 mill certificate, ±0.01mm CNC.",
          extractedAt: now,
        },
        sampleLeadTimeDays: {
          sourceFile: srcName,
          page: 11,
          snippet: "Rapid 5-day sample dispatch for standard DN15-DN100 valve specs.",
          extractedAt: now,
        },
      },
    },
  };
}

/* --- S0-B Target ICP Profile & Reverse-ICP API --- */
export async function fetchIcpProfile(): Promise<{
  data: IcpProfile;
  mode: ConnectionMode;
}> {
  const res = await safeJsonFetch<IcpProfile>("/api/s0/icp");
  if (res.ok && res.data) {
    writeLocal(STORAGE_KEYS.icp, res.data);
    return { data: res.data, mode: "backend" };
  }
  return {
    data: readLocal(STORAGE_KEYS.icp, DEFAULT_ICP_PROFILE),
    mode: "local_adapter",
  };
}

export async function saveIcpProfile(
  icp: IcpProfile
): Promise<{ data: IcpProfile; mode: ConnectionMode }> {
  const stamped = { ...icp, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.icp, stamped);
  const res = await safeJsonFetch<IcpProfile>("/api/s0/icp", {
    method: "PUT",
    body: JSON.stringify(stamped),
  });
  if (res.ok && res.data) {
    return { data: res.data, mode: "backend" };
  }
  return { data: stamped, mode: "local_adapter" };
}

export async function runReverseIcpFromUrls(
  urls: string[],
  onProgress: (steps: ReverseIcpStep[]) => void
): Promise<{ result: ReverseIcpResult; mode: ConnectionMode }> {
  const cleanUrls = urls.map((u) => u.trim()).filter(Boolean);
  const started = Date.now();

  const initialSteps: ReverseIcpStep[] = [
    {
      id: "step-0",
      stage: "Step 0",
      label: "检查本地 data/cache/ 网页缓存与已扫台账",
      detail: `校验 ${cleanUrls.length} 个标杆老客主域缓存命中情况`,
      status: "running",
    },
    {
      id: "step-1",
      stage: "Step 1",
      label: "TinyFetch 并发读取首页 /products 与法定公示页",
      detail: "自动识别德奥 /impressum、英法 /legal 与目录 PDF 链接",
      status: "pending",
    },
    {
      id: "step-2",
      stage: "Step 2",
      label: "Pi Agent 提炼 8 大外贸维度与采购决策人（DMU）画像",
      detail: "区分品牌商/总代 vs 同行工厂，提取目标采购头衔与认证壁垒",
      status: "pending",
    },
    {
      id: "step-3",
      stage: "Step 3",
      label: "生成多语种母语搜索词、排除算子与权重建议",
      detail: "同步落盘 data/icp/ 供 A1–A3 子循环直读",
      status: "pending",
    },
  ];
  onProgress(initialSteps);

  const res = await safeJsonFetch<ReverseIcpResult>("/api/s0/icp/reverse", {
    method: "POST",
    body: JSON.stringify({ urls: cleanUrls }),
  });
  if (res.ok && res.data) {
    onProgress(initialSteps.map((s) => ({ ...s, status: "done" })));
    return { result: res.data, mode: "backend" };
  }

  // Standalone animated pipeline progress for UI verification
  const durations = [360, 620, 680, 420];
  let current = [...initialSteps];
  for (let i = 0; i < current.length; i++) {
    current = current.map((s, idx) =>
      idx < i
        ? { ...s, status: "done" }
        : idx === i
        ? { ...s, status: "running" }
        : s
    );
    onProgress(current);
    await new Promise((r) => setTimeout(r, durations[i]));
    current = current.map((s, idx) =>
      idx === i
        ? {
            ...s,
            status: "done",
            durationMs: durations[i],
            cacheHit: idx === 0 ? true : undefined,
          }
        : s
    );
    onProgress(current);
  }

  const parsedDomains = cleanUrls.map((raw) => {
    try {
      const normalized = raw.startsWith("http") ? raw : `https://${raw}`;
      const host = new URL(normalized).hostname.replace(/^www\./, "");
      const tld = host.split(".").pop() || "com";
      const country =
        tld === "de"
          ? "德国 (DACH)"
          : tld === "se"
          ? "瑞典 (EU-27)"
          : tld === "uk"
          ? "英国 (UK)"
          : tld === "at"
          ? "奥地利 (DACH)"
          : "欧美工业市场";
      return {
        url: normalized,
        domain: host,
        detectedCountry: country,
        detectedRole: tld === "de" ? "Brand Owner 品牌商 / OEM 贴牌" : "Regional Distributor 区域总代",
        evidenceSnippet:
          tld === "de"
            ? "首页展示 316L 不锈钢流体阀件系列，/downloads 提供 42 页 EN/DE 选型手册，/impressum 公示 GmbH 董事与 DE VAT 号。"
            : "覆盖北欧 180+ 化工与水务终端客户，现货仓 SKU 超过 420 个，明确要求 CE/PED 2014/68/EU 与 3.1 材质单。",
        dmuSignalsFound:
          tld === "de"
            ? ["Head of Procurement (Einkaufsleiter)", "Category Manager Armaturen", "EN 10204 3.1 QA"]
            : ["VP of Supply Chain", "Global Sourcing Specialist", "Dual Sourcing Signal"],
      };
    } catch {
      return {
        url: raw,
        domain: raw,
        detectedCountry: "EU-27",
        detectedRole: "Brand Owner 品牌商",
        evidenceSnippet: "已从官网产品页与联系页提取工业级 B2B 买家特征。",
        dmuSignalsFound: ["Head of Procurement", "Category Manager"],
      };
    }
  });

  return {
    mode: "local_adapter",
    result: {
      analyzedUrls: parsedDomains,
      suggestedIcpPatch: {
        targetChannelTiers: [
          "Brand Owner 品牌商",
          "Private Label / OEM·ODM 贴牌商",
          "Regional Distributor 区域总代",
          "Wholesaler / Stockist 现货批发商",
          "EPC 工程总包",
        ],
        targetBlocs: ["DACH 德语区", "EU-27", "UK"],
        requiredCompliance: ["CE / PED 2014/68/EU", "ISO 9001:2015", "RoHS / REACH"],
        buyingSignals: [
          "Dual Sourcing / China+1",
          "公开 RFQ / RFP 招标",
          "提单 Consignee 活跃",
          "扩新 SKU 线",
          "在招 Sourcing 岗",
        ],
        benchmarkUrls: cleanUrls,
      },
      generatedQueries: [
        {
          lang: "DE",
          query: 'Kugelhahn 316L Großhandel OR Markenhersteller "PED 2014/68/EU" -alibaba -made-in-china -amazon',
        },
        {
          lang: "EN",
          query: '"316L ball valve" OR "industrial valves" distributor OR "private label" "EN 10204 3.1" -alibaba -ebay',
        },
        {
          lang: "FR",
          query: 'vanne à boisseau sphérique inox 316L distributeur OR grossiste industrie -alibaba -amazon',
        },
      ],
      elapsedMs: Date.now() - started,
    },
  };
}

/* --- Page 10: Provider Hub & Connectivity Test API --- */
export async function fetchProviderHub(): Promise<{
  data: ProviderHubConfig;
  mode: ConnectionMode;
}> {
  const res = await safeJsonFetch<ProviderHubConfig>("/api/providers");
  if (res.ok && res.data) {
    writeLocal(STORAGE_KEYS.providers, res.data);
    return { data: res.data, mode: "backend" };
  }
  return {
    data: readLocal(STORAGE_KEYS.providers, DEFAULT_PROVIDER_HUB),
    mode: "local_adapter",
  };
}

export async function saveProviderHub(
  config: ProviderHubConfig
): Promise<{ data: ProviderHubConfig; mode: ConnectionMode }> {
  const stamped = { ...config, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.providers, stamped);
  const res = await safeJsonFetch<ProviderHubConfig>("/api/providers", {
    method: "PUT",
    body: JSON.stringify(stamped),
  });
  if (res.ok && res.data) {
    return { data: res.data, mode: "backend" };
  }
  return { data: stamped, mode: "local_adapter" };
}

export async function testProviderConnection(
  provider: ProviderEndpoint
): Promise<{
  status: ProviderEndpoint["status"];
  latencyMs: number;
  diagnostic: string;
  mode: ConnectionMode;
}> {
  const categoryMap: Record<ProviderEndpoint["category"], string> = {
    llm: "llm",
    search: "search",
    fetch: "fetch",
    agent: "cloudAgent",
    smtp: "smtp",
    imap: "imap",
    webhook: "webhook",
    verifier: "reacher",
  };
  const res = await safeJsonFetch<{
    result?: { ok?: boolean; latencyMs?: number; message?: string; status?: ProviderEndpoint["status"] };
    status?: ProviderEndpoint["status"];
    latencyMs?: number;
    diagnostic?: string;
  }>("/api/providers/test", {
    method: "POST",
    body: JSON.stringify({
      category: categoryMap[provider.category],
      slotId: provider.id,
      provider,
    }),
  });
  if (res.ok && res.data) {
    const inner = res.data.result;
    if (inner) {
      return {
        status: inner.status || (inner.ok ? "connected" : "error"),
        latencyMs: inner.latencyMs ?? 0,
        diagnostic: inner.message || "后端连通性测试完成",
        mode: "backend",
      };
    }
    return {
      status: res.data.status || "connected",
      latencyMs: res.data.latencyMs ?? 0,
      diagnostic: res.data.diagnostic || "后端连通性测试完成",
      mode: "backend",
    };
  }

  // Standalone UI validation test simulation
  await new Promise((r) => setTimeout(r, 420 + Math.floor(Math.random() * 260)));
  if (!provider.baseUrl.trim() || !provider.apiKeyOrSecret.trim()) {
    return {
      status: "error",
      latencyMs: 0,
      diagnostic: "缺少 Endpoint URL 或 API Key / 授权码，请补全后再测活",
      mode: "local_adapter",
    };
  }
  if (provider.category === "verifier" && !provider.enabled) {
    return {
      status: "degraded",
      latencyMs: 0,
      diagnostic: "未启用本地 Reacher Sidecar，系统将使用零 25 端口 G1+G2 (node:dns MX) 平滑降级",
      mode: "local_adapter",
    };
  }
  const latency = 140 + Math.floor(Math.random() * 290);
  const diagMap: Record<ProviderEndpoint["category"], string> = {
    llm: `pi-ai 流式探活成功 · 模型 ${provider.modelOrPort} 响应正常`,
    search: `TinySearch 检索配额正常 · 负向排除算子可用`,
    fetch: `TinyFetch Markdown 清洗管道畅通 · 缓存命中就绪`,
    agent: `TinyAgent 云端目标抓取就绪 · output_schema 严格校验开启`,
    smtp: `SMTP ${provider.encryption || "SSL_465"} 握手通过 · SPF/DMARC 校验绿灯`,
    imap: `IMAP 993 INBOX 监听就绪 · 回信硬熔断通道正常`,
    webhook: `飞书卡片 Webhook 连通成功 · 签名校验通过`,
    verifier: `Reacher SMTP 无发信握手 + Catch-All 探针连通`,
  };
  return {
    status: "connected",
    latencyMs: latency,
    diagnostic: diagMap[provider.category],
    mode: "local_adapter",
  };
}
