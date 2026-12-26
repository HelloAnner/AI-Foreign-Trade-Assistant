import { z } from "zod";

export const TradeBlocSchema = z.enum([
  "DACH",
  "EU-27",
  "UK",
  "USMCA",
  "GCC",
  "LATAM",
  "ASEAN",
  "OTHER",
]);
export type TradeBloc = z.infer<typeof TradeBlocSchema>;

export const ChannelTierSchema = z.enum([
  "brand_owner",
  "private_label_oem",
  "importer",
  "regional_distributor",
  "wholesaler_stockist",
  "tier1_2_oem",
  "epc_contractor",
  "buying_office",
  "chain_retailer",
  "fba_dtc",
  "peer_factory",
  "trading_company",
  "freight_forwarder",
  "b2c_shop",
  "unknown",
]);
export type ChannelTier = z.infer<typeof ChannelTierSchema>;

export const AccountGradeSchema = z.enum(["A", "B", "C", "D"]);
export type AccountGrade = z.infer<typeof AccountGradeSchema>;

export const AccountSourceSchema = z.enum([
  "keyword_search",
  "expo_booth_qr",
  "expo_batch_ocr",
  "expo_batch_card",
  "expo_exhibitor",
  "csv_revival",
  "radar_watchlist",
  "manual",
]);
export type AccountSource = z.infer<typeof AccountSourceSchema>;

export const AccountStatusSchema = z.enum([
  "discovered",
  "qualified",
  "disqualified",
  "active_outreach",
  "replied",
  "won",
  "archived",
]);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const AccountScoreSchema = z.object({
  total: z.number().min(0).max(100),
  categoryFit: z.number().min(0).max(100),
  oemPotential: z.number().min(0).max(100),
  volumeFit: z.number().min(0).max(100),
  dmuReachability: z.number().min(0).max(100),
});
export type AccountScore = z.infer<typeof AccountScoreSchema>;

export const RegistryVerificationSchema = z.object({
  verified: z.boolean().default(false),
  source: z
    .enum([
      "gleif",
      "eu_vies",
      "uk_companies_house",
      "fr_inpi_sirene",
      "de_handelsregister",
      "opencorporates",
      "impressum",
      "none",
    ])
    .default("none"),
  registrationId: z.string().optional(),
  vatNumber: z.string().optional(),
  entityStatus: z.enum(["active", "inactive", "dissolved", "unknown"]).default("unknown"),
  legalOfficers: z.array(z.string()).default([]),
  verifiedAt: z.string().datetime().optional(),
});
export type RegistryVerification = z.infer<typeof RegistryVerificationSchema>;

export const AccountProfileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  legalName: z.string().optional(),
  websiteUrl: z.string().url(),
  countryCode: z.string().min(2).max(3).default("UN"),
  tradeBloc: TradeBlocSchema.default("OTHER"),
  city: z.string().optional(),
  preferredLanguage: z.string().default("en"),
  timezone: z.string().default("UTC"),
  channelTier: ChannelTierSchema.default("unknown"),
  grade: AccountGradeSchema.default("C"),
  score: AccountScoreSchema.default({
    total: 0,
    categoryFit: 0,
    oemPotential: 0,
    volumeFit: 0,
    dmuReachability: 0,
  }),
  sources: z.array(AccountSourceSchema).default([]),
  status: AccountStatusSchema.default("discovered"),
  summary: z.string().default(""),
  icebreakerReason: z.string().default(""),
  productCategories: z.array(z.string()).default([]),
  hsCodes: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  incotermsPreference: z.array(z.string()).default([]),
  shippingMode: z.enum(["LCL", "FCL", "BOTH", "UNKNOWN"]).default("UNKNOWN"),
  estimatedAnnualVolumeUsd: z.string().optional(),
  registryVerification: RegistryVerificationSchema.default({}),
  disqualifyReason: z.string().optional(),
  tags: z.array(z.string()).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AccountProfile = z.infer<typeof AccountProfileSchema>;

export const AccountIndexEntrySchema = z.object({
  rootDomain: z.string(),
  companyName: z.string(),
  countryCode: z.string(),
  tradeBloc: TradeBlocSchema,
  channelTier: ChannelTierSchema,
  grade: AccountGradeSchema,
  totalScore: z.number(),
  status: AccountStatusSchema,
  sources: z.array(AccountSourceSchema),
  dmuCount: z.number().int().nonnegative().default(0),
  verifiedDmuCount: z.number().int().nonnegative().default(0),
  topDmuConfidence: z.number().min(0).max(100).default(0),
  outreachStatus: z.string().default("none"),
  updatedAt: z.string().datetime(),
});
export type AccountIndexEntry = z.infer<typeof AccountIndexEntrySchema>;
