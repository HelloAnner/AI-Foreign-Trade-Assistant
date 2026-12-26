import { z } from "zod";
import { ChannelTierSchema, TradeBlocSchema } from "./accounts.js";

/**
 * 页面 03 · 目标客群画像中心（S0-B）8 大专业外贸维度规范
 * 完整对应 PDF #1 (FJM9VELK) 表 3 与表 4
 */
export const IcpProfileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  templateId: z.string().optional(),
  // 1. 买方渠道层级
  channelTiers: z
    .object({
      positive: z.array(ChannelTierSchema).default([
        "brand_owner",
        "private_label_oem",
        "importer",
        "regional_distributor",
      ]),
      blacklist: z.array(ChannelTierSchema).default([
        "peer_factory",
        "trading_company",
        "freight_forwarder",
        "b2c_shop",
      ]),
    })
    .default({}),
  // 2. 贸易区与港口
  geoAndBlocs: z
    .object({
      targetBlocs: z.array(TradeBlocSchema).default(["DACH", "EU-27"]),
      targetCountries: z.array(z.string()).default(["DE", "AT", "CH"]),
      targetPorts: z.array(z.string()).default([]),
      preferredLanguages: z.array(z.string()).default(["de", "en"]),
      legalPageRules: z.record(z.string(), z.array(z.string())).default({
        DE: ["/impressum", "/kontakt", "/ueber-uns"],
        AT: ["/impressum", "/kontakt"],
        CH: ["/impressum", "/kontakt"],
        UK: ["/legal", "/contact", "/about"],
        FR: ["/mentions-legales", "/contact"],
      }),
    })
    .default({}),
  // 3. 税号与技术门槛
  hsAndTechSpecs: z
    .object({
      hsCodes: z.array(z.string()).default([]),
      taricHtsCodes: z.array(z.string()).default([]),
      technicalCoop: z.array(z.string()).default(["CAD/STEP", "BOM", "TDS/MSDS"]),
      requiredMaterialsOrSpecs: z.array(z.string()).default([]),
    })
    .default({}),
  // 4. 采购体量与柜量
  volumeAndFcl: z
    .object({
      annualImportUsdMin: z.number().nonnegative().optional(),
      annualImportUsdMax: z.number().nonnegative().optional(),
      moqPreference: z.string().default(""),
      shippingModes: z
        .array(z.enum(["LCL", "FCL", "FCL_20GP", "FCL_40HQ", "AIR", "EXPRESS"]))
        .default(["LCL", "FCL"]),
      reorderCadence: z.string().default("quarterly"),
    })
    .default({}),
  // 5. 贸易条款与账期
  incotermsAndPayment: z
    .object({
      incoterms: z.array(z.string()).default(["FOB", "CIF", "DDP"]),
      paymentTerms: z.array(z.string()).default(["T/T", "L/C at Sight"]),
    })
    .default({}),
  // 6. 合规与绿色壁垒
  complianceAndEsg: z
    .object({
      safetyCerts: z.array(z.string()).default(["CE", "RoHS", "REACH"]),
      auditStandards: z.array(z.string()).default(["ISO 9001"]),
      greenBarriers: z.array(z.string()).default([]),
    })
    .default({}),
  // 7. 决策单元（DMU）与高价值信号
  dmuAndSignals: z
    .object({
      targetDmuTitles: z.array(z.string()).default([
        "VP of Supply Chain",
        "Head of Procurement",
        "Category Manager",
        "Global Sourcing Specialist",
        "Einkaufsleiter",
      ]),
      buyingSignals: z.array(z.string()).default([
        "Dual Sourcing / China+1",
        "Public RFQ / RFP",
        "New SKU Line Launch",
        "Hiring Sourcing Role",
      ]),
    })
    .default({}),
  // 8. 评分权重与纠偏
  scoringAndRules: z
    .object({
      knockoutRules: z.array(z.string()).default([
        "Chinese domestic peer factory",
        "Dead website or parked domain",
        "Pure retail B2C store without wholesale",
      ]),
      boostRules: z.array(z.string()).default([
        "Active bill of lading imports from Asia",
        "Multi-country distributor network",
      ]),
      excludeKeywords: z.array(z.string()).default([
        "alibaba",
        "made-in-china",
        "amazon",
        "ebay",
        "wikipedia",
      ]),
      weights: z
        .object({
          categoryFit: z.number().min(0).max(100).default(35),
          oemPotential: z.number().min(0).max(100).default(25),
          volumeFit: z.number().min(0).max(100).default(20),
          dmuReachability: z.number().min(0).max(100).default(20),
        })
        .default({}),
    })
    .default({}),
  benchmarkUrls: z.array(z.string().url()).default([]),
  updatedAt: z.string().datetime(),
});
export type IcpProfile = z.infer<typeof IcpProfileSchema>;

export const FeedbackRuleSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  feedbackType: z.enum(["false_positive", "false_negative"]),
  userNote: z.string().min(1),
  proposedRule: z.string().min(1),
  ruleCategory: z.enum(["knockout", "boost", "exclude_keyword", "dmu_title"]).default("knockout"),
  accepted: z.boolean().default(false),
  createdAt: z.string().datetime(),
  acceptedAt: z.string().datetime().optional(),
});
export type FeedbackRule = z.infer<typeof FeedbackRuleSchema>;

export const FeedbackRulesFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rules: z.array(FeedbackRuleSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type FeedbackRulesFile = z.infer<typeof FeedbackRulesFileSchema>;
