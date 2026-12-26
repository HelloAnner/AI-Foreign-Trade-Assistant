import { z } from "zod";

/* ==========================================================================
   Core Domain Types & Zod Schemas for S0-A, S0-B (8-Dim ICP + DMU),
   PDF Weaponry Shelf, Reverse-ICP Pipeline, and Multi-Provider Hub
   Aligned with FJM9VELK v4 (Pure TypeScript + data/ File Database)
   ========================================================================== */

export const ProvenanceSchema = z.object({
  sourceFile: z.string(),
  page: z.number().optional(),
  snippet: z.string().optional(),
  extractedAt: z.string(),
});

export type Provenance = z.infer<typeof ProvenanceSchema>;

/* --- Page 02: S0-A 我方企业画像中心 (data/company/) --- */

export const CertificationItemSchema = z.object({
  id: z.string(),
  code: z.string(), // CE, UL, PED 2014/68/EU, ISO 9001, API 6D...
  category: z.enum(["safety", "system", "audit", "green"]),
  verified: z.boolean(),
  certNumber: z.string().optional(),
  issuer: z.string().optional(),
  provenance: ProvenanceSchema.optional(),
});

export type CertificationItem = z.infer<typeof CertificationItemSchema>;

export const PdfAssetSchema = z.object({
  id: z.string(),
  filename: z.string(),
  storagePath: z.string(), // data/company/assets/...
  sizeBytes: z.number(),
  pageCount: z.number(),
  language: z.enum(["EN", "DE", "FR", "ES", "ZH", "MULTI"]),
  assetType: z.enum(["catalog", "company_deck", "test_report", "price_sheet"]),
  skuTags: z.array(z.string()),
  isDefaultPitch: z.boolean(),
  uploadedAt: z.string(),
  previewUrl: z.string().optional(),
});

export type PdfAsset = z.infer<typeof PdfAssetSchema>;

export const SupplierProfileSchema = z.object({
  // 1. 工厂与产能
  companyName: z.string(),
  companyNameEn: z.string(),
  entityType: z.enum(["oem_factory", "industry_trade", "brand_manufacturer"]),
  foundedYear: z.number(),
  factoryAreaSqm: z.number(),
  productionLines: z.number(),
  monthlyCapacity: z.string(),
  industryBelt: z.string(), // e.g., 浙江温州龙湾阀门产业带
  websiteUrl: z.string(),

  // 2. 品类与工艺
  coreCategories: z.array(z.string()),
  materialsAndSpecs: z.array(z.string()), // 304/316L, CNC ±0.01mm, IP68, PN40
  hsCodes: z.array(z.string()), // 8481.80, 8481.90
  flagshipModels: z.array(z.string()),

  // 3. 贸易与柔性
  tradeModes: z.array(z.enum(["OEM", "ODM", "OBM"])),
  moq: z.string(),
  mov: z.string(),
  sampleLeadTimeDays: z.number(),
  bulkLeadTimeDays: z.number(),
  supportedIncoterms: z.array(z.string()), // FOB, CIF, DDP, DAP, EXW
  overseasWarehouse: z.string(),

  // 4. 认证与验厂
  certifications: z.array(CertificationItemSchema),
  benchmarkCases: z.array(z.string()),

  // 5. PDF 武器书架
  assets: z.array(PdfAssetSchema),

  // 6. 外发人设
  senderNameEn: z.string(),
  senderTitleEn: z.string(),
  senderEmail: z.string(),
  senderWhatsapp: z.string(),
  communicationStyle: z.enum(["engineering_consultant", "founder_direct", "supply_chain_partner"]),
  signatureNote: z.string(),

  // Provenance map for AI-backfilled fields
  fieldProvenance: z.record(z.string(), ProvenanceSchema).optional(),
  updatedAt: z.string(),
});

export type SupplierProfile = z.infer<typeof SupplierProfileSchema>;

/* --- Page 03: S0-B 目标客群画像中心 (data/icp/) --- */

export const DmuRolePrioritySchema = z.object({
  id: z.string(),
  titleEn: z.string(),
  titleZh: z.string(),
  localizedAliases: z.array(z.string()), // e.g., Einkaufsleiter, Responsable Achats
  priority: z.enum(["P0_PRIMARY", "P1_TECHNICAL", "P2_EXEC", "AVOID_GATEKEEPER"]),
  weightScore: z.number().min(0).max(100),
  enabled: z.boolean(),
});

export type DmuRolePriority = z.infer<typeof DmuRolePrioritySchema>;

export const FeedbackRulePatchSchema = z.object({
  id: z.string(),
  type: z.enum(["false_positive_fix", "false_negative_fix"]),
  sourceDomain: z.string(),
  ruleSummary: z.string(),
  pattern: z.string(),
  status: z.enum(["pending", "adopted", "dismissed"]),
  createdAt: z.string(),
});

export type FeedbackRulePatch = z.infer<typeof FeedbackRulePatchSchema>;

export const IcpProfileSchema = z.object({
  templateId: z.string().optional(),
  // 1. 买方渠道层级
  targetChannelTiers: z.array(z.string()),
  blacklistChannelTiers: z.array(z.string()),

  // 2. 贸易区与港口
  targetBlocs: z.array(z.string()), // DACH, EU-27, UK, USMCA, GCC, LATAM, ASEAN
  targetPorts: z.array(z.string()),
  nativeLanguages: z.array(z.string()), // DE, EN, FR, ES, AR, JA
  legalPageRules: z.array(z.string()), // /impressum, /legal, /contact

  // 3. 税号与技术门槛
  targetHsCodes: z.array(z.string()),
  taricOrHtsCodes: z.array(z.string()),
  technicalReadiness: z.array(z.string()), // CAD/STEP, BOM, PPAP, TDS/MSDS, Tooling

  // 4. 采购体量与柜量
  annualImportSpend: z.string(),
  preferredShipment: z.array(z.enum(["LCL", "FCL_20GP", "FCL_40HQ"])),
  reorderCadence: z.string(),
  minSkuBreadth: z.number(),

  // 5. 贸易条款与账期
  buyerIncoterms: z.array(z.string()),
  paymentTerms: z.array(z.string()),

  // 6. 合规与绿色壁垒
  requiredCompliance: z.array(z.string()),
  esgRequirements: z.array(z.string()), // CBAM, EUDR, FSC, GRS

  // 7. 采购决策人（DMU）与换供信号 — User Highlighted Focus
  dmuRoles: z.array(DmuRolePrioritySchema),
  buyingSignals: z.array(z.string()),
  dmuConfidenceDirectThreshold: z.number().default(85),
  dmuConfidenceReviewThreshold: z.number().default(55),

  // 8. 评分权重与纠偏
  knockoutRules: z.array(z.string()),
  boostRules: z.array(z.string()),
  weights: z.object({
    categoryFit: z.number(),
    oemPotential: z.number(),
    volumeScale: z.number(),
    dmuReachability: z.number(),
  }),
  excludeSearchOperators: z.array(z.string()),
  feedbackPatches: z.array(FeedbackRulePatchSchema),
  benchmarkUrls: z.array(z.string()),
  updatedAt: z.string(),
});

export type IcpProfile = z.infer<typeof IcpProfileSchema>;

/* --- Reverse-ICP Streaming Pipeline Event --- */

export interface ReverseIcpStep {
  id: string;
  stage: string;
  label: string;
  detail: string;
  status: "pending" | "running" | "done" | "error";
  durationMs?: number;
  cacheHit?: boolean;
}

export interface ReverseIcpResult {
  analyzedUrls: Array<{
    url: string;
    domain: string;
    detectedCountry: string;
    detectedRole: string;
    evidenceSnippet: string;
    dmuSignalsFound: string[];
  }>;
  suggestedIcpPatch: Partial<IcpProfile>;
  generatedQueries: Array<{
    lang: string;
    query: string;
  }>;
  elapsedMs: number;
}

/* --- Page 10: Multi-Provider Hub & Channel Connectivity --- */

export type ProviderStatus = "untested" | "testing" | "connected" | "degraded" | "error";

export interface ProviderEndpoint {
  id: string;
  category: "llm" | "search" | "fetch" | "agent" | "smtp" | "imap" | "webhook" | "verifier";
  name: string;
  providerKey: string;
  roleAssignment?: string; // e.g. "A1/A2 快筛模型" or "A2/A4/A6 强推理模型"
  baseUrl: string;
  apiKeyOrSecret: string;
  modelOrPort: string;
  encryption?: "SSL_465" | "STARTTLS_587";
  enabled: boolean;
  dailyBudgetUsd?: number;
  dailyUsedUsd?: number;
  status: ProviderStatus;
  latencyMs?: number;
  diagnostic?: string;
  lastTestedAt?: string;
}

export interface ProviderHubConfig {
  providers: ProviderEndpoint[];
  llmFallbackOn429: boolean;
  smtpDailyLimitPerBox: number;
  smtpJitterMinSec: number;
  smtpJitterMaxSec: number;
  imapPollIntervalSec: number;
  searchDailyBudgetCapUsd: number;
  updatedAt: string;
}

/* --- Navigation & Shell State --- */

export interface SidebarNavItem {
  num: string;
  id: string;
  label: string;
  shortDesc: string;
  href: string;
  group: "overview" | "s0" | "discovery" | "crm" | "system";
  badgeText?: string;
  badgeTone?: "neutral" | "clay" | "cobalt" | "sage" | "amber";
  accent?: "clay" | "cobalt";
}
