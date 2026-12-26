import type {
  DmuRolePriority,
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
   Typed REST Client for TradePilot (Pure TS Full-Stack)
   - Connects directly to live Next.js App Router backend APIs:
     /api/auth/*, /api/s0/* (@fta/s0-playbook), /api/providers/* (@fta/core)
   - Maps rich UI domain models cleanly onto local file-DB schemas under data/
   ========================================================================== */

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

let liveBackendEnabled = true;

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

async function safeRawFetch<T>(
  path: string,
  init?: RequestInit
): Promise<{ ok: true; raw: T } | { ok: false; status: number; error: string }> {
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
      ...(token && token !== "logged_out" ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    };
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      credentials: "include",
      cache: "no-store",
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const errMsg =
        json && typeof json === "object" && "error" in json
          ? String((json as { error: unknown }).error)
          : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: errMsg };
    }
    return { ok: true, raw: json as T };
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

/* ==========================================================================
   Schema Adapters: Backend (@fta/s0-playbook) <-> Frontend UI Models
   ========================================================================== */

interface BackendPdfAsset {
  id: string;
  title?: string;
  originalFileName: string;
  storedFileName: string;
  sizeBytes: number;
  pageCount: number;
  language: string;
  category: string;
  skuTags?: string[];
  createdAt: string;
}

function mapBackendAssetToUi(a: BackendPdfAsset, idx = 0): PdfAsset {
  const langUpper = (a.language || "EN").toUpperCase();
  const validLangs: PdfAsset["language"][] = ["EN", "DE", "FR", "ES", "ZH", "MULTI"];
  const language = validLangs.includes(langUpper as PdfAsset["language"])
    ? (langUpper as PdfAsset["language"])
    : "EN";

  const typeMap: Record<string, PdfAsset["assetType"]> = {
    catalog: "catalog",
    brochure: "company_deck",
    certification: "test_report",
    test_report: "test_report",
    quotation: "price_sheet",
  };
  const assetType: PdfAsset["assetType"] = typeMap[a.category] ?? "catalog";

  return {
    id: a.id,
    filename: a.originalFileName || a.title || a.storedFileName,
    storagePath: `data/company/assets/${a.storedFileName}`,
    sizeBytes: a.sizeBytes,
    pageCount: a.pageCount || 1,
    language,
    assetType,
    skuTags: a.skuTags && a.skuTags.length > 0 ? a.skuTags : ["Catalog PDF"],
    isDefaultPitch: idx === 0,
    uploadedAt: a.createdAt,
    previewUrl: `${API_BASE}/api/s0/assets/${encodeURIComponent(a.id)}/preview`,
  };
}

function mapUiAssetTypeToBackendCategory(
  assetType: PdfAsset["assetType"]
): "catalog" | "brochure" | "test_report" | "quotation" {
  switch (assetType) {
    case "company_deck":
      return "brochure";
    case "test_report":
      return "test_report";
    case "price_sheet":
      return "quotation";
    default:
      return "catalog";
  }
}

interface BackendCompanyProfile {
  templateId?: string | null;
  factory?: {
    companyNameEn?: string;
    companyNameZh?: string;
    entityType?: string;
    foundedYear?: number | null;
    factoryAreaSqm?: number | null;
    productionLines?: number | null;
    monthlyCapacity?: string;
    industrialBelt?: string;
  };
  process?: {
    primaryCategories?: string[];
    coreSubModels?: string[];
    materialsAndSpecs?: string[];
    hsCodes?: string[];
  };
  trade?: {
    businessModes?: string[];
    moq?: string;
    movUsd?: number | null;
    sampleLeadDays?: number | null;
    massProductionLeadDays?: number | null;
    incoterms?: string[];
    overseasWarehouses?: string[];
  };
  certifications?: {
    productCertifications?: string[];
    systemCertifications?: string[];
    socialAudits?: string[];
    benchmarkClients?: string[];
  };
  persona?: {
    senderName?: string;
    senderTitle?: string;
    communicationStyle?: string;
    companyWebsite?: string;
    contactEmail?: string;
    whatsappNumber?: string;
    signatureNote?: string;
  };
  updatedAt?: string;
}

function mapUiSupplierToBackendCompany(p: SupplierProfile): Record<string, unknown> {
  const entityMap: Record<SupplierProfile["entityType"], string> = {
    oem_factory: "source_factory",
    industry_trade: "industry_and_trade",
    brand_manufacturer: "source_factory",
  };
  const styleMap: Record<SupplierProfile["communicationStyle"], string> = {
    engineering_consultant: "engineering_consultant",
    founder_direct: "boss_direct",
    supply_chain_partner: "account_director",
  };
  const validIncoterms = new Set(["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"]);
  const movMatch = p.mov.replace(/,/g, "").match(/\d+/);
  const verifiedCerts = p.certifications.filter((c) => c.verified);

  return {
    version: 1,
    factory: {
      companyNameEn: p.companyNameEn,
      companyNameZh: p.companyName,
      entityType: entityMap[p.entityType] ?? "source_factory",
      foundedYear: p.foundedYear || null,
      factoryAreaSqm: p.factoryAreaSqm || null,
      productionLines: p.productionLines || null,
      monthlyCapacity: p.monthlyCapacity,
      industrialBelt: p.industryBelt,
    },
    process: {
      primaryCategories: p.coreCategories,
      coreSubModels: p.flagshipModels,
      materialsAndSpecs: p.materialsAndSpecs,
      hsCodes: p.hsCodes,
    },
    trade: {
      businessModes: p.tradeModes,
      moq: p.moq,
      movUsd: movMatch ? Number(movMatch[0]) : null,
      sampleLeadDays: p.sampleLeadTimeDays || null,
      massProductionLeadDays: p.bulkLeadTimeDays || null,
      incoterms: p.supportedIncoterms.filter((t) => validIncoterms.has(t)),
      overseasWarehouses: p.overseasWarehouse ? [p.overseasWarehouse] : [],
    },
    certifications: {
      productCertifications: verifiedCerts
        .filter((c) => c.category === "safety" || c.category === "green")
        .map((c) => c.code),
      systemCertifications: verifiedCerts
        .filter((c) => c.category === "system")
        .map((c) => c.code),
      socialAudits: verifiedCerts
        .filter((c) => c.category === "audit")
        .map((c) => c.code),
      benchmarkClients: p.benchmarkCases,
    },
    persona: {
      senderName: p.senderNameEn,
      senderTitle: p.senderTitleEn,
      communicationStyle: styleMap[p.communicationStyle] ?? "engineering_consultant",
      companyWebsite: p.websiteUrl,
      contactEmail: p.senderEmail,
      whatsappNumber: p.senderWhatsapp,
      signatureNote: p.signatureNote,
    },
    updatedAt: p.updatedAt || new Date().toISOString(),
  };
}

function mergeBackendCompanyIntoUi(
  base: SupplierProfile,
  backend: BackendCompanyProfile | undefined,
  backendAssets: BackendPdfAsset[] | undefined
): SupplierProfile {
  const assets =
    backendAssets && backendAssets.length > 0
      ? backendAssets.map((a, i) => mapBackendAssetToUi(a, i))
      : base.assets;

  if (!backend || (!backend.factory?.companyNameZh && !backend.factory?.companyNameEn)) {
    return { ...base, assets };
  }

  return {
    ...base,
    companyName: backend.factory?.companyNameZh || base.companyName,
    companyNameEn: backend.factory?.companyNameEn || base.companyNameEn,
    foundedYear: backend.factory?.foundedYear ?? base.foundedYear,
    factoryAreaSqm: backend.factory?.factoryAreaSqm ?? base.factoryAreaSqm,
    productionLines: backend.factory?.productionLines ?? base.productionLines,
    monthlyCapacity: backend.factory?.monthlyCapacity || base.monthlyCapacity,
    industryBelt: backend.factory?.industrialBelt || base.industryBelt,
    websiteUrl: backend.persona?.companyWebsite || base.websiteUrl,
    coreCategories: backend.process?.primaryCategories?.length
      ? backend.process.primaryCategories
      : base.coreCategories,
    materialsAndSpecs: backend.process?.materialsAndSpecs?.length
      ? backend.process.materialsAndSpecs
      : base.materialsAndSpecs,
    hsCodes: backend.process?.hsCodes?.length ? backend.process.hsCodes : base.hsCodes,
    flagshipModels: backend.process?.coreSubModels?.length
      ? backend.process.coreSubModels
      : base.flagshipModels,
    moq: backend.trade?.moq || base.moq,
    sampleLeadTimeDays: backend.trade?.sampleLeadDays ?? base.sampleLeadTimeDays,
    bulkLeadTimeDays: backend.trade?.massProductionLeadDays ?? base.bulkLeadTimeDays,
    supportedIncoterms: backend.trade?.incoterms?.length
      ? backend.trade.incoterms
      : base.supportedIncoterms,
    overseasWarehouse: backend.trade?.overseasWarehouses?.[0] || base.overseasWarehouse,
    senderNameEn: backend.persona?.senderName || base.senderNameEn,
    senderTitleEn: backend.persona?.senderTitle || base.senderTitleEn,
    senderEmail: backend.persona?.contactEmail || base.senderEmail,
    senderWhatsapp: backend.persona?.whatsappNumber || base.senderWhatsapp,
    signatureNote: backend.persona?.signatureNote || base.signatureNote,
    assets,
    updatedAt: backend.updatedAt || base.updatedAt,
  };
}

const CHANNEL_TIER_LABEL_MAP: Record<string, string> = {
  brand_owner: "Brand Owner 品牌商",
  private_label_oem_odm: "Private Label / OEM·ODM 贴牌商",
  importer: "Importer 进口商",
  regional_distributor: "Regional Distributor 区域总代",
  wholesaler_stockist: "Wholesaler / Stockist 现货批发商",
  tier1_tier2_manufacturer: "Tier-1/2 配套厂",
  epc_contractor: "EPC 工程总包",
  buying_office: "Buying Office 采购办",
  chain_retailer: "Chain Retailer 连锁商超",
  fba_dtc_seller: "FBA / DTC 跨境大卖",
  competitor_factory: "同行 Factory",
  pure_trading_company: "纯倒手 Trading Co.",
  freight_forwarder: "货代 Forwarder",
  b2c_small_shop: "B2C 散单小店",
};

const BLOC_LABEL_MAP: Record<string, string> = {
  DACH: "DACH 德语区",
  "EU-27": "EU-27",
  UK: "UK",
  USMCA: "USMCA 北美",
  GCC: "GCC 中东海湾",
  LATAM: "LATAM 拉美",
  ASEAN: "ASEAN 东盟",
};

function mapUiIcpToBackendIcp(icp: IcpProfile): Record<string, unknown> {
  const reverseTier = (label: string): string | null => {
    const found = Object.entries(CHANNEL_TIER_LABEL_MAP).find(([, v]) => v === label);
    return found ? found[0] : null;
  };
  const reverseBloc = (label: string): string => {
    const found = Object.entries(BLOC_LABEL_MAP).find(([, v]) => v === label);
    return found ? found[0] : "OTHER";
  };

  const sum =
    icp.weights.categoryFit +
    icp.weights.oemPotential +
    icp.weights.volumeScale +
    icp.weights.dmuReachability;
  const norm = sum > 0 ? 100 / sum : 1;
  const wCat = Math.round(icp.weights.categoryFit * norm);
  const wOem = Math.round(icp.weights.oemPotential * norm);
  const wVol = Math.round(icp.weights.volumeScale * norm);
  const wDmu = 100 - wCat - wOem - wVol;

  return {
    version: 1,
    name: "外贸目标客群画像",
    industryTemplateId: icp.templateId ?? null,
    channelTier: {
      positiveTiers: icp.targetChannelTiers
        .map(reverseTier)
        .filter((x): x is string => Boolean(x)),
      blacklistedTiers: icp.blacklistChannelTiers
        .map(reverseTier)
        .filter((x): x is string => Boolean(x)),
      competitorExclusionKeywords: icp.excludeSearchOperators.map((op) =>
        op.replace(/^-/, "")
      ),
      positiveBuyerKeywords: icp.targetHsCodes,
    },
    geoBloc: {
      targetBlocs: icp.targetBlocs.map(reverseBloc),
      targetCountries: ["DE", "US", "UK"],
      preferredLanguages: icp.nativeLanguages.map((l) => l.toLowerCase()),
      targetPorts: icp.targetPorts,
      statutoryPages: icp.legalPageRules,
    },
    hsAndSpec: {
      hsCodes: icp.targetHsCodes,
      taricOrHtsCodes: icp.taricOrHtsCodes,
      technicalSignals: icp.technicalReadiness,
      productKeywords: icp.targetHsCodes,
      applicationScenarios: [],
    },
    complianceAndEsg: {
      mandatoryCertifications: icp.requiredCompliance,
      systemAudits: [],
      greenBarriers: icp.esgRequirements,
    },
    dmuAndSignals: {
      targetDmuRoles: icp.dmuRoles
        .filter((r) => r.enabled && r.priority !== "AVOID_GATEKEEPER")
        .map((r) => ({
          titleEn: r.titleEn,
          department: r.titleZh || "Procurement",
          priorityWeight: Math.max(1, Math.min(100, r.weightScore || 85)),
          localizedTitles: {
            de: r.localizedAliases[0],
            fr: r.localizedAliases[1],
            es: r.localizedAliases[2],
          },
          outreachAngle: r.titleZh,
        })),
      highValueSignals: icp.buyingSignals,
      penalizeGenericInboxes: true,
    },
    scoring: {
      weights: {
        categoryFit: wCat,
        oemPotential: wOem,
        volumeFit: wVol,
        dmuReachability: wDmu,
      },
    },
    benchmarkUrls: icp.benchmarkUrls,
    updatedAt: icp.updatedAt || new Date().toISOString(),
  };
}

/* --- Auth API --- */
export async function loginAdmin(password: string): Promise<{
  ok: boolean;
  token?: string;
  mode: ConnectionMode;
  error?: string;
}> {
  const res = await safeRawFetch<{ ok: boolean; token?: string; user?: { username: string } }>(
    "/api/auth/login",
    {
      method: "POST",
      body: JSON.stringify({ username: "admin", password }),
    }
  );
  if (res.ok && res.raw?.ok) {
    const tok = res.raw.token || `session-${Date.now()}`;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEYS.authToken, tok);
    }
    return { ok: true, token: tok, mode: "backend" };
  }
  if (!res.ok && !liveBackendEnabled && (res.status === 404 || res.status === 0)) {
    if (password.trim().length < 4) {
      return { ok: false, mode: "local_adapter", error: "访问口令长度至少 4 位" };
    }
    const localToken = `local-jwt-${Date.now()}`;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEYS.authToken, localToken);
    }
    return { ok: true, token: localToken, mode: "local_adapter" };
  }
  return {
    ok: false,
    mode: "backend",
    error: !res.ok && res.status === 401 ? "管理员访问口令错误，请检查 FTA_ADMIN_PASSWORD 后重试" : "访问口令校验失败，请检查后重试",
  };
}

export async function logoutAdmin(): Promise<void> {
  await safeRawFetch("/api/auth/logout", { method: "POST" });
}

/* --- S0-A Supplier Profile API --- */
export async function fetchSupplierProfile(): Promise<{
  data: SupplierProfile;
  mode: ConnectionMode;
}> {
  const localBase = readLocal(STORAGE_KEYS.supplier, DEFAULT_SUPPLIER_PROFILE);
  const res = await safeRawFetch<{
    ok: boolean;
    profile?: BackendCompanyProfile;
    assets?: BackendPdfAsset[];
  }>("/api/s0/company");
  if (res.ok && res.raw?.ok) {
    const merged = mergeBackendCompanyIntoUi(localBase, res.raw.profile, res.raw.assets);
    writeLocal(STORAGE_KEYS.supplier, merged);
    return { data: merged, mode: "backend" };
  }
  return { data: localBase, mode: "local_adapter" };
}

export async function saveSupplierProfile(
  profile: SupplierProfile
): Promise<{ data: SupplierProfile; mode: ConnectionMode }> {
  const stamped = { ...profile, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.supplier, stamped);
  const payload = mapUiSupplierToBackendCompany(stamped);
  const res = await safeRawFetch<{ ok: boolean }>("/api/s0/company", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (res.ok && res.raw?.ok) {
    return { data: stamped, mode: "backend" };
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
  form.append("title", file.name.replace(/\.pdf$/i, ""));
  form.append("language", meta.language.toLowerCase());
  form.append("category", mapUiAssetTypeToBackendCategory(meta.assetType));
  form.append("skuTags", JSON.stringify(meta.skuTags));

  const res = await safeRawFetch<{ ok: boolean; asset?: BackendPdfAsset; pageCount?: number }>(
    "/api/s0/assets",
    {
      method: "POST",
      body: form,
    }
  );
  if (res.ok && res.raw?.ok && res.raw.asset) {
    const mapped = mapBackendAssetToUi(res.raw.asset, 1);
    return { asset: { ...mapped, language: meta.language, assetType: meta.assetType }, mode: "backend" };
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
  onStep("正在上传文档并调用 @fta/s0-playbook 文档抽取引擎…", 35, "monthlyCapacity");

  const form = new FormData();
  if (input.file) form.append("file", input.file);
  if (input.websiteUrl && !input.file) {
    form.append("text", `Company website: ${input.websiteUrl}`);
  }
  form.append("autoSaveAsset", "false");
  form.append("mergeIntoProfile", "true");

  const res = await safeRawFetch<{
    ok: boolean;
    extracted?: {
      factory?: { monthlyCapacity?: string; companyNameEn?: string };
      process?: { hsCodes?: string[]; materialsAndSpecs?: string[]; primaryCategories?: string[] };
      trade?: { sampleLeadDays?: number | null; moq?: string };
    };
    provenance?: Record<
      string,
      { sourceFileName?: string; sourcePage?: number; excerpt?: string; updatedAt?: string }
    >;
  }>("/api/s0/company/extract", {
    method: "POST",
    body: form,
  });

  if (res.ok && res.raw?.ok) {
    onStep("已完成文档建档抽取并落盘 data/company/profile.json", 100, "certifications");
    const ext = res.raw.extracted;
    const provOut: SupplierProfile["fieldProvenance"] = {};
    if (res.raw.provenance) {
      for (const [k, v] of Object.entries(res.raw.provenance)) {
        provOut[k] = {
          sourceFile: v.sourceFileName || input.file?.name || "catalog.pdf",
          page: v.sourcePage,
          snippet: v.excerpt,
          extractedAt: v.updatedAt || new Date().toISOString(),
        };
      }
    }
    const patch: Partial<SupplierProfile> = {
      ...(ext?.factory?.monthlyCapacity ? { monthlyCapacity: ext.factory.monthlyCapacity } : {}),
      ...(ext?.trade?.sampleLeadDays ? { sampleLeadTimeDays: ext.trade.sampleLeadDays } : {}),
      ...(ext?.trade?.moq ? { moq: ext.trade.moq } : {}),
      ...(ext?.process?.hsCodes?.length ? { hsCodes: ext.process.hsCodes } : {}),
      ...(Object.keys(provOut).length ? { fieldProvenance: provOut } : {}),
    };
    return { patch, mode: "backend" };
  }

  onStep("未能连接后端抽取服务，已使用本地基础回填", 100);
  return { mode: "local_adapter", patch: {} };
}

/* --- S0-B Target ICP Profile & Reverse-ICP API --- */
export async function fetchIcpProfile(): Promise<{
  data: IcpProfile;
  mode: ConnectionMode;
}> {
  const localBase = readLocal(STORAGE_KEYS.icp, DEFAULT_ICP_PROFILE);
  const res = await safeRawFetch<{ ok: boolean; icp?: { benchmarkUrls?: string[]; updatedAt?: string } }>(
    "/api/s0/icp"
  );
  if (res.ok && res.raw?.ok && res.raw.icp) {
    const merged: IcpProfile = {
      ...localBase,
      benchmarkUrls: res.raw.icp.benchmarkUrls?.length
        ? res.raw.icp.benchmarkUrls
        : localBase.benchmarkUrls,
      updatedAt: res.raw.icp.updatedAt || localBase.updatedAt,
    };
    writeLocal(STORAGE_KEYS.icp, merged);
    return { data: merged, mode: "backend" };
  }
  return { data: localBase, mode: "local_adapter" };
}

export async function saveIcpProfile(
  icp: IcpProfile
): Promise<{ data: IcpProfile; mode: ConnectionMode }> {
  const stamped = { ...icp, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.icp, stamped);
  const payload = mapUiIcpToBackendIcp(stamped);
  const res = await safeRawFetch<{ ok: boolean }>("/api/s0/icp", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (res.ok && res.raw?.ok) {
    return { data: stamped, mode: "backend" };
  }
  return { data: stamped, mode: "local_adapter" };
}

interface BackendReverseIcpResponse {
  ok: boolean;
  runId: string;
  durationMs: number;
  mode: "pi_agent_llm" | "heuristic_fallback";
  benchmarkEvidences: Array<{
    inputUrl: string;
    normalizedDomain: string;
    companyName: string;
    detectedCountry: string;
    detectedLanguage: string;
    inferredChannelTier: string;
    productsDetected: string[];
    certificationsDetected: string[];
    dmuClues: string[];
    pagesFetched: Array<{ url: string; status: string; provider: string; chars: number; latencyMs: number }>;
    summary: string;
  }>;
  proposedIcp: {
    channelTier?: { positiveTiers?: string[] };
    geoBloc?: { targetBlocs?: string[]; preferredLanguages?: string[] };
    hsAndSpec?: { hsCodes?: string[]; technicalSignals?: string[] };
    complianceAndEsg?: { mandatoryCertifications?: string[] };
    dmuAndSignals?: { highValueSignals?: string[] };
  };
  competitorExclusionKeywords: string[];
  recommendedDmuRoles: Array<{
    titleEn: string;
    department?: string;
    priorityWeight?: number;
    localizedTitles?: Record<string, string | undefined>;
  }>;
  multiLangSearchQueries: Array<{
    language: string;
    country: string;
    query: string;
    fullQuery: string;
  }>;
  reasoningSummary: string;
  traceSteps: Array<{ step: number; phase: string; message: string; elapsedMs: number }>;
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
      label: "检查本地 data/cache/pages/ 网页缓存与域名归一",
      detail: `校验 ${cleanUrls.length} 个海外标杆老客官网`,
      status: "running",
    },
    {
      id: "step-1",
      stage: "Step 1",
      label: "多源网页读取首页 /products /about /impressum",
      detail: "零 Playwright · 直接抓取真实海外官网文本与认证信号",
      status: "running",
    },
    {
      id: "step-2",
      stage: "Step 2",
      label: "Pi Agent / 规则引擎提炼 8 维外贸 ICP 与采购决策人（DMU）",
      detail: "提取买方渠道角色、认证壁垒、同行排除词与目标 DMU 头衔",
      status: "pending",
    },
    {
      id: "step-3",
      stage: "Step 3",
      label: "生成多语种母语搜索词并归档至 data/icp/reverse-runs/",
      detail: "可一键采纳合并入当前 8 维 ICP 配置",
      status: "pending",
    },
  ];
  onProgress(initialSteps);

  const res = await safeRawFetch<BackendReverseIcpResponse>("/api/s0/icp/reverse", {
    method: "POST",
    body: JSON.stringify({ urls: cleanUrls, apply: false, stream: false }),
  });

  if (res.ok && res.raw?.ok) {
    const raw = res.raw;
    const anyCached = raw.benchmarkEvidences.some((ev) =>
      ev.pagesFetched.some((p) => p.status === "cached")
    );
    const totalPages = raw.benchmarkEvidences.reduce(
      (sum, ev) => sum + ev.pagesFetched.filter((p) => p.status !== "failed").length,
      0
    );

    onProgress([
      {
        ...initialSteps[0]!,
        status: "done",
        cacheHit: anyCached,
        detail: anyCached ? "命中本地 data/cache/pages/ 缓存" : `已校验 ${raw.benchmarkEvidences.length} 个主域`,
      },
      {
        ...initialSteps[1]!,
        status: "done",
        durationMs: raw.durationMs,
        detail: `成功抓取 ${totalPages} 个真实官网页面（${raw.benchmarkEvidences.map((e) => e.normalizedDomain).join(" / ")}）`,
      },
      {
        ...initialSteps[2]!,
        status: "done",
        detail: `模式：${raw.mode === "pi_agent_llm" ? "Pi Agent LLM 深度归纳" : "实时实证提取引擎"} · 识别 ${raw.recommendedDmuRoles.length} 类 DMU 角色`,
      },
      {
        ...initialSteps[3]!,
        status: "done",
        durationMs: raw.durationMs,
        detail: `已生成 ${raw.multiLangSearchQueries.length} 条多语种检索式并留存运行记录 ${raw.runId}`,
      },
    ]);

    const analyzedUrls = raw.benchmarkEvidences.map((ev) => ({
      url: ev.inputUrl,
      domain: ev.normalizedDomain,
      detectedCountry: `${ev.detectedCountry} (${ev.detectedLanguage.toUpperCase()})`,
      detectedRole: CHANNEL_TIER_LABEL_MAP[ev.inferredChannelTier] || ev.inferredChannelTier,
      evidenceSnippet:
        ev.summary ||
        `已抓取 ${ev.pagesFetched.filter((p) => p.status !== "failed").length} 页；识别产品：${ev.productsDetected.slice(0, 4).join(", ") || "工业/B2B 买家"}`,
      dmuSignalsFound: [
        ...ev.dmuClues.slice(0, 3),
        ...ev.certificationsDetected.slice(0, 2),
      ].slice(0, 5),
    }));

    const mappedTiers = (raw.proposedIcp.channelTier?.positiveTiers || [])
      .map((t) => CHANNEL_TIER_LABEL_MAP[t] || t)
      .filter(Boolean);
    const mappedBlocs = (raw.proposedIcp.geoBloc?.targetBlocs || [])
      .map((b) => BLOC_LABEL_MAP[b] || b)
      .filter(Boolean);
    const mappedDmu: DmuRolePriority[] = raw.recommendedDmuRoles.map((r, i) => ({
      id: `dmu-rev-${i}`,
      titleEn: r.titleEn,
      titleZh: r.department || "采购决策人",
      localizedAliases: Object.values(r.localizedTitles || {}).filter((x): x is string => Boolean(x)),
      priority: i === 0 ? "P0_PRIMARY" : i === 1 ? "P1_TECHNICAL" : "P2_EXEC",
      weightScore: r.priorityWeight ?? 85,
      enabled: true,
    }));

    return {
      mode: "backend",
      result: {
        analyzedUrls,
        suggestedIcpPatch: {
          ...(mappedTiers.length ? { targetChannelTiers: mappedTiers } : {}),
          ...(mappedBlocs.length ? { targetBlocs: mappedBlocs } : {}),
          ...(raw.proposedIcp.hsAndSpec?.hsCodes?.length
            ? { targetHsCodes: raw.proposedIcp.hsAndSpec.hsCodes }
            : {}),
          ...(raw.proposedIcp.complianceAndEsg?.mandatoryCertifications?.length
            ? { requiredCompliance: raw.proposedIcp.complianceAndEsg.mandatoryCertifications }
            : {}),
          ...(raw.proposedIcp.dmuAndSignals?.highValueSignals?.length
            ? { buyingSignals: raw.proposedIcp.dmuAndSignals.highValueSignals }
            : {}),
          ...(mappedDmu.length ? { dmuRoles: mappedDmu } : {}),
          excludeSearchOperators: raw.competitorExclusionKeywords
            .slice(0, 10)
            .map((k) => (k.startsWith("-") ? k : `-${k.replace(/\s+/g, "-")}`)),
          benchmarkUrls: cleanUrls,
        },
        generatedQueries: raw.multiLangSearchQueries.map((q) => ({
          lang: q.language.toUpperCase(),
          query: q.fullQuery || q.query,
        })),
        elapsedMs: raw.durationMs || Date.now() - started,
      },
    };
  }

  onProgress(initialSteps.map((s) => ({ ...s, status: "error" })));
  throw new Error(!res.ok ? res.error : "Reverse-ICP API failed");
}

/* --- Page 10: Provider Hub & Connectivity Test API --- */
export async function fetchProviderHub(): Promise<{
  data: ProviderHubConfig;
  mode: ConnectionMode;
}> {
  const localBase = readLocal(STORAGE_KEYS.providers, DEFAULT_PROVIDER_HUB);
  const res = await safeRawFetch<{ ok: boolean; hub?: ProviderHubConfig | null }>("/api/providers");
  if (res.ok && res.raw?.ok) {
    if (res.raw.hub && res.raw.hub.providers?.length) {
      writeLocal(STORAGE_KEYS.providers, res.raw.hub);
      return { data: res.raw.hub, mode: "backend" };
    }
    return { data: localBase, mode: "backend" };
  }
  return { data: localBase, mode: "local_adapter" };
}

export async function saveProviderHub(
  config: ProviderHubConfig
): Promise<{ data: ProviderHubConfig; mode: ConnectionMode }> {
  const stamped = { ...config, updatedAt: new Date().toISOString() };
  writeLocal(STORAGE_KEYS.providers, stamped);
  const res = await safeRawFetch<{ ok: boolean; hub?: ProviderHubConfig }>("/api/providers", {
    method: "PUT",
    body: JSON.stringify(stamped),
  });
  if (res.ok && res.raw?.ok) {
    const saved = res.raw.hub || stamped;
    writeLocal(STORAGE_KEYS.providers, saved);
    return { data: saved, mode: "backend" };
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
  const res = await safeRawFetch<{
    ok: boolean;
    result?: {
      ok?: boolean;
      latencyMs?: number;
      message?: string;
      status?: ProviderEndpoint["status"];
    };
  }>("/api/providers/test", {
    method: "POST",
    body: JSON.stringify({
      category: categoryMap[provider.category],
      slotId: provider.id,
      provider,
    }),
  });
  if (res.ok && res.raw?.result) {
    const inner = res.raw.result;
    return {
      status: inner.status || (inner.ok ? "connected" : "error"),
      latencyMs: inner.latencyMs ?? 0,
      diagnostic: inner.message || "后端连通性测试完成",
      mode: "backend",
    };
  }
  return {
    status: "error",
    latencyMs: 0,
    diagnostic: !res.ok ? `后端测试接口报错：${res.error}` : "后端测试接口返回异常",
    mode: "local_adapter",
  };
}
