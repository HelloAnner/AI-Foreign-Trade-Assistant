import { z } from "zod";

/**
 * 页面 02 · 我方企业画像中心（S0-A）6 组核心供给字段 + PDF 武器书架
 * 对应 PDF #1 (FJM9VELK) 表 2
 */
export const CompanyAssetSchema = z.object({
  id: z.string().min(1),
  filename: z.string().min(1),
  storedPath: z.string().min(1),
  mimeType: z.string().default("application/pdf"),
  sizeBytes: z.number().int().nonnegative().max(10 * 1024 * 1024), // <= 10MB email limit
  kind: z.enum(["product_catalog", "company_brochure", "test_report", "certification", "price_sheet", "other"]),
  language: z.string().default("en"),
  skuTags: z.array(z.string()).default([]),
  pageCount: z.number().int().nonnegative().optional(),
  extractedSummary: z.string().optional(),
  sha256: z.string().optional(),
  uploadedAt: z.string().datetime(),
});
export type CompanyAsset = z.infer<typeof CompanyAssetSchema>;

export const CompanyAssetsManifestSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  assets: z.array(CompanyAssetSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type CompanyAssetsManifest = z.infer<typeof CompanyAssetsManifestSchema>;

export const CompanyProfileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  // 1. 工厂与产能
  factoryCapacity: z
    .object({
      companyName: z.string().default(""),
      englishName: z.string().default(""),
      entityType: z.enum(["source_factory", "industry_and_trade", "trading_company"]).default("source_factory"),
      foundedYear: z.number().int().optional(),
      plantAreaSqm: z.number().nonnegative().optional(),
      productionLines: z.number().int().nonnegative().optional(),
      monthlyCapacity: z.string().default(""),
      industrialCluster: z.string().default(""),
      websiteUrl: z.string().optional(),
    })
    .default({}),
  // 2. 品类与工艺
  categoriesAndProcess: z
    .object({
      coreCategories: z.array(z.string()).default([]),
      flagshipModels: z.array(z.string()).default([]),
      materialsAndSpecs: z.array(z.string()).default([]),
      hsCodes: z.array(z.string()).default([]),
    })
    .default({}),
  // 3. 贸易与柔性
  tradeAndFlexibility: z
    .object({
      cooperationModes: z.array(z.enum(["OEM", "ODM", "OBM"])).default(["OEM", "ODM"]),
      moq: z.string().default(""),
      mov: z.string().default(""),
      sampleLeadTimeDays: z.number().int().nonnegative().optional(),
      bulkLeadTimeDays: z.number().int().nonnegative().optional(),
      supportedIncoterms: z.array(z.string()).default(["FOB", "CIF", "DDP"]),
      overseasWarehouses: z.array(z.string()).default([]),
    })
    .default({}),
  // 4. 认证与验厂
  certificationsAndAudits: z
    .object({
      productCerts: z.array(z.string()).default([]),
      managementSystems: z.array(z.string()).default([]),
      factoryAudits: z.array(z.string()).default([]),
      keyClientCases: z.array(z.string()).default([]),
    })
    .default({}),
  // 6. 外发人设
  senderPersona: z
    .object({
      senderName: z.string().default(""),
      senderTitle: z.string().default(""),
      communicationStyle: z.enum(["engineering_consultant", "factory_owner", "account_executive"]).default("engineering_consultant"),
      whatsappNumber: z.string().optional(),
      whatsappQrPath: z.string().optional(),
      signatureBlock: z.string().default(""),
    })
    .default({}),
  completenessScore: z.number().min(0).max(100).default(0),
  aiDiagnostics: z.array(z.string()).default([]),
  sourceProvenance: z.record(z.string(), z.string()).default({}),
  updatedAt: z.string().datetime(),
});
export type CompanyProfile = z.infer<typeof CompanyProfileSchema>;
