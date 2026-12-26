import { z } from "zod";

// ============================================================================
// Common Enums & Provenance
// ============================================================================

export const EntityTypeSchema = z.enum([
  "source_factory",
  "industry_and_trade",
  "trading_company",
]);

export const BusinessModeSchema = z.enum(["OEM", "ODM", "OBM"]);

export const IncotermSchema = z.enum([
  "EXW",
  "FOB",
  "CIF",
  "CFR",
  "DAP",
  "DDP",
]);

export const PaymentTermSchema = z.enum([
  "T/T",
  "L/C at Sight",
  "D/P",
  "O/A 30-90d",
  "Sinosure",
  "VMI",
]);

export const CommunicationStyleSchema = z.enum([
  "engineering_consultant",
  "boss_direct",
  "account_director",
]);

export const FieldProvenanceSchema = z.object({
  source: z.enum(["manual", "pdf_extract", "url_extract", "csv_extract", "template"]),
  assetId: z.string().optional(),
  sourceFileName: z.string().optional(),
  sourcePage: z.number().int().positive().optional(),
  excerpt: z.string().max(400).optional(),
  confidence: z.number().min(0).max(1).optional(),
  updatedAt: z.string(),
});
export type FieldProvenance = z.infer<typeof FieldProvenanceSchema>;

// ============================================================================
// S0-A: Company Weaponry Profile (6 Supply Groups / 11 Structured Categories)
// ============================================================================

export const FactoryCapacitySchema = z.object({
  companyNameEn: z.string().default(""),
  companyNameZh: z.string().default(""),
  entityType: EntityTypeSchema.default("source_factory"),
  foundedYear: z.number().int().min(1900).max(2100).nullable().default(null),
  factoryAreaSqm: z.number().nonnegative().nullable().default(null),
  productionLines: z.number().int().nonnegative().nullable().default(null),
  employeeCount: z.number().int().nonnegative().nullable().default(null),
  monthlyCapacity: z.string().default(""),
  annualCapacity: z.string().default(""),
  industrialBelt: z.string().default(""),
  exportRatioPct: z.number().min(0).max(100).nullable().default(null),
});

export const CategoryProcessSchema = z.object({
  primaryCategories: z.array(z.string()).default([]),
  coreSubModels: z.array(z.string()).default([]),
  materialsAndSpecs: z.array(z.string()).default([]),
  tolerancesAndStandards: z.array(z.string()).default([]),
  hsCodes: z.array(z.string()).default([]),
  customizationCapabilities: z.array(z.string()).default([]),
});

export const TradeFlexibilitySchema = z.object({
  businessModes: z.array(BusinessModeSchema).default(["OEM", "ODM"]),
  moq: z.string().default(""),
  movUsd: z.number().nonnegative().nullable().default(null),
  sampleLeadDays: z.number().int().nonnegative().nullable().default(null),
  massProductionLeadDays: z.number().int().nonnegative().nullable().default(null),
  incoterms: z.array(IncotermSchema).default(["FOB", "CIF"]),
  paymentTerms: z.array(PaymentTermSchema).default(["T/T", "L/C at Sight"]),
  overseasWarehouses: z.array(z.string()).default([]),
});

export const CertificationsAuditSchema = z.object({
  productCertifications: z.array(z.string()).default([]),
  systemCertifications: z.array(z.string()).default([]),
  socialAudits: z.array(z.string()).default([]),
  benchmarkClients: z.array(z.string()).default([]),
  exportRegions: z.array(z.string()).default([]),
});

export const OutreachPersonaSchema = z.object({
  senderName: z.string().default(""),
  senderTitle: z.string().default(""),
  communicationStyle: CommunicationStyleSchema.default("engineering_consultant"),
  companyWebsite: z.string().default(""),
  contactEmail: z.string().default(""),
  whatsappNumber: z.string().default(""),
  whatsappQrAssetId: z.string().nullable().default(null),
  signatureNote: z.string().default(""),
});

export const ProductLineSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  skuCode: z.string().default(""),
  category: z.string().default(""),
  hsCode: z.string().default(""),
  materials: z.array(z.string()).default([]),
  specs: z.record(z.string(), z.string()).default({}),
  moq: z.string().default(""),
  unitPriceRangeUsd: z.string().default(""),
  leadTimeDays: z.number().int().nonnegative().nullable().default(null),
  certifications: z.array(z.string()).default([]),
  targetApplications: z.array(z.string()).default([]),
  sellingPoints: z.array(z.string()).default([]),
  boundAssetIds: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProductLine = z.infer<typeof ProductLineSchema>;

export const ProductLineInputSchema = ProductLineSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).partial({
  skuCode: true,
  category: true,
  hsCode: true,
  materials: true,
  specs: true,
  moq: true,
  unitPriceRangeUsd: true,
  leadTimeDays: true,
  certifications: true,
  targetApplications: true,
  sellingPoints: true,
  boundAssetIds: true,
});
export type ProductLineInput = z.infer<typeof ProductLineInputSchema>;

export const CompanyProfileSchema = z.object({
  version: z.literal(1).default(1),
  templateId: z.string().nullable().default(null),
  factory: FactoryCapacitySchema.default({}),
  process: CategoryProcessSchema.default({}),
  trade: TradeFlexibilitySchema.default({}),
  certifications: CertificationsAuditSchema.default({}),
  persona: OutreachPersonaSchema.default({}),
  products: z.array(ProductLineSchema).default([]),
  fieldProvenance: z.record(z.string(), FieldProvenanceSchema).default({}),
  updatedAt: z.string(),
});
export type CompanyProfile = z.infer<typeof CompanyProfileSchema>;

export const CompanyProfilePatchSchema = z.object({
  templateId: z.string().nullable().optional(),
  factory: FactoryCapacitySchema.partial().optional(),
  process: CategoryProcessSchema.partial().optional(),
  trade: TradeFlexibilitySchema.partial().optional(),
  certifications: CertificationsAuditSchema.partial().optional(),
  persona: OutreachPersonaSchema.partial().optional(),
  products: z.array(ProductLineSchema).optional(),
  fieldProvenance: z.record(z.string(), FieldProvenanceSchema).optional(),
});
export type CompanyProfilePatch = z.infer<typeof CompanyProfilePatchSchema>;

// ============================================================================
// PDF Weapon Bookshelf (data/company/assets/)
// ============================================================================

export const AssetCategorySchema = z.enum([
  "catalog",
  "brochure",
  "certification",
  "quotation",
  "test_report",
  "other",
]);

export const PdfAssetMetadataSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  originalFileName: z.string().min(1),
  storedFileName: z.string().min(1),
  mimeType: z.string().default("application/pdf"),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().min(16),
  pageCount: z.number().int().nonnegative().default(0),
  language: z.string().default("en"),
  category: AssetCategorySchema.default("catalog"),
  skuTags: z.array(z.string()).default([]),
  boundProductIds: z.array(z.string()).default([]),
  description: z.string().default(""),
  extractedTextPreview: z.string().default(""),
  hasExtractedPages: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PdfAssetMetadata = z.infer<typeof PdfAssetMetadataSchema>;

export const PdfAssetUpdateSchema = z.object({
  title: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
  category: AssetCategorySchema.optional(),
  skuTags: z.array(z.string()).optional(),
  boundProductIds: z.array(z.string()).optional(),
  description: z.string().optional(),
});
export type PdfAssetUpdate = z.infer<typeof PdfAssetUpdateSchema>;

export const PdfAssetBindSchema = z.object({
  productIds: z.array(z.string().min(1)).min(1),
});

// ============================================================================
// Company Profile Health Diagnostics ("AI 体检")
// ============================================================================

export const DiagnosticItemSchema = z.object({
  id: z.string(),
  dimension: z.string(),
  severity: z.enum(["critical", "recommended", "tip"]),
  title: z.string(),
  detail: z.string(),
  impactOnConversion: z.string(),
  suggestedAction: z.string(),
});
export type DiagnosticItem = z.infer<typeof DiagnosticItemSchema>;

export const CompanyDiagnosticsSchema = z.object({
  completenessScore: z.number().min(0).max(100),
  grade: z.enum(["A", "B", "C", "D"]),
  dimensionScores: z.object({
    factory: z.number().min(0).max(100),
    process: z.number().min(0).max(100),
    trade: z.number().min(0).max(100),
    certifications: z.number().min(0).max(100),
    productsAndAssets: z.number().min(0).max(100),
    persona: z.number().min(0).max(100),
  }),
  missingHighConversionProofs: z.array(DiagnosticItemSchema),
  strengths: z.array(z.string()),
  aiSummary: z.string(),
  generatedBy: z.enum(["deterministic", "llm"]),
  generatedAt: z.string(),
});
export type CompanyDiagnostics = z.infer<typeof CompanyDiagnosticsSchema>;

// ============================================================================
// S0-B: 8-Dimension Foreign-Trade ICP & DMU Rules Engine (data/icp/)
// ============================================================================

export const ChannelTierSchema = z.enum([
  "brand_owner",
  "private_label_oem_odm",
  "importer",
  "regional_distributor",
  "wholesaler_stockist",
  "tier1_tier2_manufacturer",
  "epc_contractor",
  "buying_office",
  "chain_retailer",
  "fba_dtc_seller",
  // Blacklist / non-target tiers
  "competitor_factory",
  "pure_trading_company",
  "freight_forwarder",
  "b2c_small_shop",
  "b2b_directory_marketplace",
]);
export type ChannelTier = z.infer<typeof ChannelTierSchema>;

export const TradeBlocSchema = z.enum([
  "DACH",
  "EU-27",
  "UK",
  "USMCA",
  "GCC",
  "LATAM",
  "ASEAN",
  "JP-KR",
  "ANZ",
  "OTHER",
]);

/**
 * DMU (Decision Making Unit / 采购决策人) target role specification.
 * Highlighted by user in Gate-0 Architecture PDF (p.14).
 */
export const DmuRoleSchema = z.object({
  titleEn: z.string().min(1),
  department: z.string().default("Procurement"),
  priorityWeight: z.number().int().min(1).max(100).default(85),
  localizedTitles: z
    .object({
      de: z.string().optional(),
      fr: z.string().optional(),
      es: z.string().optional(),
      it: z.string().optional(),
      ja: z.string().optional(),
      ar: z.string().optional(),
    })
    .default({}),
  outreachAngle: z.string().default(""),
});
export type DmuRole = z.infer<typeof DmuRoleSchema>;

export const IcpScoringWeightsSchema = z
  .object({
    categoryFit: z.number().min(0).max(100).default(35),
    oemPotential: z.number().min(0).max(100).default(25),
    volumeFit: z.number().min(0).max(100).default(20),
    dmuReachability: z.number().min(0).max(100).default(20),
  })
  .refine(
    (w) => Math.abs(w.categoryFit + w.oemPotential + w.volumeFit + w.dmuReachability - 100) <= 0.01,
    { message: "ICP four-dimension weights must sum to 100" },
  );
export type IcpScoringWeights = z.infer<typeof IcpScoringWeightsSchema>;

export const KnockoutRuleSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    "competitor_keyword",
    "excluded_channel_tier",
    "excluded_domain",
    "missing_mandatory_cert",
    "dead_website",
    "custom",
  ]),
  label: z.string().min(1),
  pattern: z.string().min(1),
  enabled: z.boolean().default(true),
  source: z.enum(["manual", "template", "reverse_icp", "feedback_patch"]).default("manual"),
});
export type KnockoutRule = z.infer<typeof KnockoutRuleSchema>;

export const BoostRuleSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  signal: z.string().min(1),
  points: z.number().min(1).max(30).default(8),
  enabled: z.boolean().default(true),
  source: z.enum(["manual", "template", "reverse_icp", "feedback_patch"]).default("manual"),
});
export type BoostRule = z.infer<typeof BoostRuleSchema>;

export const IcpProfileSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().default("默认目标客群画像"),
  industryTemplateId: z.string().nullable().default(null),

  // Dimension 1: Channel Tier
  channelTier: z
    .object({
      positiveTiers: z.array(ChannelTierSchema).default([
        "brand_owner",
        "importer",
        "regional_distributor",
        "wholesaler_stockist",
      ]),
      blacklistedTiers: z.array(ChannelTierSchema).default([
        "competitor_factory",
        "pure_trading_company",
        "freight_forwarder",
        "b2c_small_shop",
        "b2b_directory_marketplace",
      ]),
      competitorExclusionKeywords: z.array(z.string()).default([
        "china manufacturer",
        "oem factory china",
        "alibaba",
        "made-in-china",
        "freight forwarder",
        "logistics",
        "shipping agent",
      ]),
      positiveBuyerKeywords: z.array(z.string()).default([]),
    })
    .default({}),

  // Dimension 2: Geo & Trade Bloc
  geoBloc: z
    .object({
      targetBlocs: z.array(TradeBlocSchema).default(["DACH", "EU-27", "USMCA"]),
      targetCountries: z.array(z.string()).default(["DE", "US", "UK"]),
      preferredLanguages: z.array(z.string()).default(["en", "de"]),
      targetPorts: z.array(z.string()).default([]),
      statutoryPages: z.array(z.string()).default(["/impressum", "/legal", "/contact", "/about"]),
    })
    .default({}),

  // Dimension 3: HS & Technical Spec
  hsAndSpec: z
    .object({
      hsCodes: z.array(z.string()).default([]),
      taricOrHtsCodes: z.array(z.string()).default([]),
      technicalSignals: z.array(z.string()).default([]),
      productKeywords: z.array(z.string()).default([]),
      applicationScenarios: z.array(z.string()).default([]),
    })
    .default({}),

  // Dimension 4: Volume & FCL
  volumeAndFcl: z
    .object({
      annualImportSpendMinUsd: z.number().nonnegative().nullable().default(null),
      annualImportSpendMaxUsd: z.number().nonnegative().nullable().default(null),
      moqExpectation: z.string().default(""),
      movUsd: z.number().nonnegative().nullable().default(null),
      shippingModes: z.array(z.enum(["LCL", "FCL_20GP", "FCL_40HQ", "AIR"])).default(["LCL", "FCL_20GP"]),
      reorderCadence: z.string().default(""),
    })
    .default({}),

  // Dimension 5: Incoterms & Payment
  incotermsAndPay: z
    .object({
      preferredIncoterms: z.array(IncotermSchema).default(["FOB", "CIF", "DDP"]),
      paymentPreferences: z.array(PaymentTermSchema).default(["T/T", "L/C at Sight"]),
    })
    .default({}),

  // Dimension 6: Compliance & ESG
  complianceAndEsg: z
    .object({
      mandatoryCertifications: z.array(z.string()).default([]),
      systemAudits: z.array(z.string()).default([]),
      greenBarriers: z.array(z.string()).default([]),
    })
    .default({}),

  // Dimension 7: DMU (采购决策人) & Buying Signals
  dmuAndSignals: z
    .object({
      targetDmuRoles: z.array(DmuRoleSchema).default([
        {
          titleEn: "Head of Procurement",
          department: "Procurement",
          priorityWeight: 95,
          localizedTitles: {
            de: "Einkaufsleiter",
            fr: "Directeur des Achats",
            es: "Director de Compras",
          },
          outreachAngle: "Supply chain resilience, factory-direct cost & certified lead time",
        },
        {
          titleEn: "Category Manager",
          department: "Merchandising / Sourcing",
          priorityWeight: 90,
          localizedTitles: {
            de: "Category Manager / Produktmanager",
            fr: "Chef de Produit",
            es: "Gerente de Categoría",
          },
          outreachAngle: "Private-label OEM/ODM SKU expansion & rapid sampling",
        },
        {
          titleEn: "Global Sourcing Specialist",
          department: "Global Sourcing",
          priorityWeight: 82,
          localizedTitles: {
            de: "Strategischer Einkäufer",
            fr: "Acheteur International",
            es: "Especialista en Compras Globales",
          },
          outreachAngle: "Dual-sourcing backup factory & verifiable compliance certificates",
        },
      ]),
      highValueSignals: z.array(z.string()).default([
        "Dual Sourcing / China+1",
        "Public RFQ / RFP",
        "Active Consignee Bill of Lading",
        "New SKU Line Launch",
        "Hiring Sourcing Roles",
      ]),
      penalizeGenericInboxes: z.boolean().default(true),
      genericInboxPrefixes: z.array(z.string()).default([
        "info@",
        "sales@",
        "support@",
        "contact@",
        "office@",
        "admin@",
      ]),
    })
    .default({}),

  // Dimension 8: Scoring Weights, Knock-outs & Boosts
  scoring: z
    .object({
      weights: IcpScoringWeightsSchema.default({
        categoryFit: 35,
        oemPotential: 25,
        volumeFit: 20,
        dmuReachability: 20,
      }),
      knockoutRules: z.array(KnockoutRuleSchema).default([]),
      boostRules: z.array(BoostRuleSchema).default([]),
      gradeThresholds: z
        .object({
          A: z.number().min(50).max(100).default(80),
          B: z.number().min(30).max(95).default(60),
          C: z.number().min(10).max(80).default(40),
        })
        .default({ A: 80, B: 60, C: 40 }),
    })
    .default({}),

  benchmarkUrls: z.array(z.string()).default([]),
  multiLangSearchQueries: z
    .array(
      z.object({
        language: z.string(),
        country: z.string(),
        query: z.string(),
        negativeOperators: z.array(z.string()),
        fullQuery: z.string(),
      }),
    )
    .default([]),
  updatedAt: z.string(),
});
export type IcpProfile = z.infer<typeof IcpProfileSchema>;

// ============================================================================
// Self-Learning Feedback Rules (data/icp/feedback-rules.json)
// ============================================================================

export const FeedbackPatchActionSchema = z.enum([
  "add_exclusion_keyword",
  "remove_exclusion_keyword",
  "add_positive_keyword",
  "add_boost_signal",
  "add_dmu_title",
  "blacklist_domain",
]);

export const FeedbackRuleSchema = z.object({
  id: z.string().min(1),
  feedbackType: z.enum(["false_positive", "false_negative"]),
  domain: z.string().min(1),
  companyName: z.string().default(""),
  userReason: z.string().min(1),
  evidenceSnippet: z.string().default(""),
  proposedAction: FeedbackPatchActionSchema,
  proposedValue: z.string().min(1),
  rationale: z.string(),
  status: z.enum(["pending", "accepted", "rejected"]).default("pending"),
  createdAt: z.string(),
  appliedAt: z.string().nullable().default(null),
});
export type FeedbackRule = z.infer<typeof FeedbackRuleSchema>;

export const FeedbackSubmissionSchema = z.object({
  feedbackType: z.enum(["false_positive", "false_negative"]),
  domain: z.string().min(1),
  companyName: z.string().optional(),
  userReason: z.string().min(2),
  evidenceSnippet: z.string().optional(),
  autoAccept: z.boolean().optional().default(false),
});
export type FeedbackSubmission = z.infer<typeof FeedbackSubmissionSchema>;

// ============================================================================
// Reverse-ICP from Benchmark Customer URLs
// ============================================================================

export const ReverseIcpRequestSchema = z.object({
  urls: z
    .array(z.string().min(3))
    .min(1, "Provide at least 1 benchmark customer URL (2-3 recommended)")
    .max(5, "Maximum 5 benchmark URLs per reverse-ICP run"),
  apply: z.boolean().optional().default(false),
  stream: z.boolean().optional().default(false),
  hintIndustry: z.string().optional(),
  timeoutMs: z.number().int().min(5000).max(29000).optional().default(24000),
});
export type ReverseIcpRequest = z.infer<typeof ReverseIcpRequestSchema>;

export const BenchmarkUrlEvidenceSchema = z.object({
  inputUrl: z.string(),
  normalizedDomain: z.string(),
  companyName: z.string(),
  detectedCountry: z.string(),
  detectedLanguage: z.string(),
  inferredChannelTier: ChannelTierSchema,
  productsDetected: z.array(z.string()),
  certificationsDetected: z.array(z.string()),
  dmuClues: z.array(z.string()),
  pagesFetched: z.array(
    z.object({
      url: z.string(),
      pathType: z.enum(["home", "products", "about", "legal_or_contact"]),
      status: z.enum(["ok", "cached", "failed"]),
      provider: z.string(),
      chars: z.number().int().nonnegative(),
      latencyMs: z.number().nonnegative(),
    }),
  ),
  fetchError: z.string().optional(),
  summary: z.string(),
});
export type BenchmarkUrlEvidence = z.infer<typeof BenchmarkUrlEvidenceSchema>;

export const ReverseIcpResultSchema = z.object({
  runId: z.string(),
  durationMs: z.number().nonnegative(),
  mode: z.enum(["pi_agent_llm", "heuristic_fallback"]),
  appliedToIcp: z.boolean(),
  benchmarkEvidences: z.array(BenchmarkUrlEvidenceSchema),
  proposedIcp: IcpProfileSchema,
  competitorExclusionKeywords: z.array(z.string()),
  recommendedDmuRoles: z.array(DmuRoleSchema),
  multiLangSearchQueries: z.array(
    z.object({
      language: z.string(),
      country: z.string(),
      query: z.string(),
      negativeOperators: z.array(z.string()),
      fullQuery: z.string(),
    }),
  ),
  reasoningSummary: z.string(),
  traceSteps: z.array(
    z.object({
      step: z.number().int(),
      phase: z.string(),
      message: z.string(),
      elapsedMs: z.number().nonnegative(),
    }),
  ),
});
export type ReverseIcpResult = z.infer<typeof ReverseIcpResultSchema>;

// ============================================================================
// ICP Score Simulation ("实时试算")
// ============================================================================

export const ProspectSimulationInputSchema = z.object({
  domain: z.string().min(1),
  companyName: z.string().default(""),
  country: z.string().default(""),
  channelTier: ChannelTierSchema.optional(),
  websiteText: z.string().default(""),
  products: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  signals: z.array(z.string()).default([]),
  estimatedAnnualImportUsd: z.number().nonnegative().nullable().optional(),
  dmuContacts: z
    .array(
      z.object({
        name: z.string().optional(),
        title: z.string().default(""),
        email: z.string().default(""),
        verifiedConfidence: z.number().min(0).max(100).optional(),
      }),
    )
    .default([]),
});
export type ProspectSimulationInput = z.infer<typeof ProspectSimulationInputSchema>;

export const IcpSimulateRequestSchema = z.object({
  prospect: ProspectSimulationInputSchema.optional(),
  overrideWeights: IcpScoringWeightsSchema.optional(),
  includeQueryPreview: z.boolean().optional().default(true),
});

export const IcpSimulateResultSchema = z.object({
  score: z.number().min(0).max(100),
  grade: z.enum(["A", "B", "C", "D"]),
  knockedOut: z.boolean(),
  knockoutReasons: z.array(z.string()),
  boostApplied: z.array(z.object({ label: z.string(), points: z.number() })),
  feedbackRulesApplied: z.array(z.string()),
  dimensionBreakdown: z.object({
    categoryFit: z.object({ raw: z.number(), weight: z.number(), weighted: z.number(), reason: z.string() }),
    oemPotential: z.object({ raw: z.number(), weight: z.number(), weighted: z.number(), reason: z.string() }),
    volumeFit: z.object({ raw: z.number(), weight: z.number(), weighted: z.number(), reason: z.string() }),
    dmuReachability: z.object({ raw: z.number(), weight: z.number(), weighted: z.number(), reason: z.string() }),
  }),
  queryPreview: z
    .array(
      z.object({
        language: z.string(),
        country: z.string(),
        query: z.string(),
        negativeOperators: z.array(z.string()),
        fullQuery: z.string(),
      }),
    )
    .optional(),
});
export type IcpSimulateResult = z.infer<typeof IcpSimulateResultSchema>;

// ============================================================================
// Multi-Channel Connectivity Testing
// ============================================================================

export const ConnectivityChannelSchema = z.enum([
  "llm",
  "search",
  "fetch",
  "smtp",
  "imap",
  "feishu",
  "wecom",
]);
export type ConnectivityChannel = z.infer<typeof ConnectivityChannelSchema>;

export const SingleConnectivityTestSchema = z.object({
  channel: ConnectivityChannelSchema,
  provider: z.string().optional(),
  config: z.record(z.string(), z.unknown()).optional().default({}),
  dryRun: z.boolean().optional().default(false),
  timeoutMs: z.number().int().min(1000).max(20000).optional().default(10000),
});
export type SingleConnectivityTest = z.infer<typeof SingleConnectivityTestSchema>;

export const BatchConnectivityTestSchema = z.union([
  SingleConnectivityTestSchema,
  z.object({
    tests: z.array(SingleConnectivityTestSchema).min(1).max(12),
  }),
]);

export const ConnectivityDiagnosticResultSchema = z.object({
  channel: ConnectivityChannelSchema,
  provider: z.string(),
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  statusCode: z.number().int().nullable().default(null),
  message: z.string(),
  diagnostic: z.string(),
  suggestion: z.string().default(""),
  details: z.record(z.string(), z.unknown()).optional(),
  testedAt: z.string(),
});
export type ConnectivityDiagnosticResult = z.infer<typeof ConnectivityDiagnosticResultSchema>;
