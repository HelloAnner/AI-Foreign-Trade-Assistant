import { z } from "zod";
import {
  AccountGradeSchema,
  AccountIndexEntrySchema,
  AccountProfileSchema,
  AccountSourceSchema,
  AccountStatusSchema,
  AgentTraceEntrySchema,
  ChannelTierSchema,
  DmuContactsFileSchema,
  EvidenceFileSchema,
  OutreachMessageSchema,
  OutreachSequenceSchema,
  RadarSnapshotSchema,
  RadarWatchlistItemSchema,
  TradeBlocSchema,
} from "@fta/shared";

// ============================================================================
// Entry ③ · Customs Data / Google Maps CSV & Excel Revival Schemas
// ============================================================================

export const CsvImportSourceKindSchema = z.enum([
  "customs_bol",
  "google_maps",
  "expo_list",
  "generic_csv",
]);
export type CsvImportSourceKind = z.infer<typeof CsvImportSourceKindSchema>;

export const CsvCanonicalFieldSchema = z.enum([
  "companyName",
  "website",
  "email",
  "contactName",
  "contactTitle",
  "phone",
  "country",
  "city",
  "address",
  "hsCode",
  "productDescription",
  "shipmentCount",
  "fobUsd",
  "weightKg",
  "teu",
  "containerType",
  "originPort",
  "destPort",
  "shipmentDate",
  "category",
  "rating",
  "reviewCount",
  "notes",
  "ignore",
]);
export type CsvCanonicalField = z.infer<typeof CsvCanonicalFieldSchema>;

export const ColumnMappingEntrySchema = z.object({
  sourceColumn: z.string().min(1),
  canonicalField: CsvCanonicalFieldSchema,
  confidence: z.number().min(0).max(100),
  sampleValues: z.array(z.string()).default([]),
  mappedBy: z.enum(["heuristic", "llm", "user"]).default("heuristic"),
  reason: z.string().default(""),
});
export type ColumnMappingEntry = z.infer<typeof ColumnMappingEntrySchema>;

export const CustomsVolumeSignalSchema = z.object({
  shipmentCount: z.number().int().nonnegative().default(0),
  totalFobUsd: z.number().nonnegative().default(0),
  totalWeightKg: z.number().nonnegative().default(0),
  teuCount: z.number().nonnegative().default(0),
  fclCount: z.number().int().nonnegative().default(0),
  lclCount: z.number().int().nonnegative().default(0),
  hsCodes: z.array(z.string()).default([]),
  originPorts: z.array(z.string()).default([]),
  destPorts: z.array(z.string()).default([]),
  lastShipmentDate: z.string().optional(),
  googleMapsRating: z.number().min(0).max(5).optional(),
  googleMapsReviews: z.number().int().nonnegative().optional(),
  score: z.number().min(0).max(100).default(50),
  summary: z.string().default(""),
});
export type CustomsVolumeSignal = z.infer<typeof CustomsVolumeSignalSchema>;

export const ImportPreviewResultSchema = z.object({
  fileName: z.string(),
  fileFormat: z.enum(["csv", "tsv", "xlsx"]),
  detectedEncoding: z.string(),
  detectedDelimiter: z.string().optional(),
  detectedSourceKind: CsvImportSourceKindSchema,
  sheetNames: z.array(z.string()).default([]),
  selectedSheet: z.string().optional(),
  headers: z.array(z.string()),
  totalRows: z.number().int().nonnegative(),
  sampleRows: z.array(z.record(z.string(), z.string())),
  mappings: z.array(ColumnMappingEntrySchema),
  estimatedUniqueDomains: z.number().int().nonnegative(),
  estimatedDuplicateRows: z.number().int().nonnegative(),
  rowsWithoutDomain: z.number().int().nonnegative(),
  warnings: z.array(z.string()).default([]),
});
export type ImportPreviewResult = z.infer<typeof ImportPreviewResultSchema>;

export const CsvRowDispositionSchema = z.enum([
  "pending",
  "revived_new",
  "revived_merged",
  "cache_skipped",
  "eliminated_dead",
  "eliminated_noise",
  "unresolved_no_domain",
  "failed",
]);
export type CsvRowDisposition = z.infer<typeof CsvRowDispositionSchema>;

export const CsvImportContactHintSchema = z.object({
  fullName: z.string().optional(),
  title: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
});
export type CsvImportContactHint = z.infer<typeof CsvImportContactHintSchema>;

export const CsvImportCompanyRecordSchema = z.object({
  id: z.string().min(1),
  aggregateKey: z.string().min(1),
  rootDomain: z.string().nullable(),
  domainSource: z.enum(["website_col", "email_col", "unresolved"]).default("unresolved"),
  companyName: z.string().min(1),
  websiteUrl: z.string().optional(),
  countryCode: z.string().default("UN"),
  city: z.string().optional(),
  categoryHint: z.string().optional(),
  productHints: z.array(z.string()).default([]),
  notes: z.array(z.string()).default([]),
  rawRowNumbers: z.array(z.number().int().positive()).default([]),
  contactHints: z.array(CsvImportContactHintSchema).default([]),
  volumeSignal: CustomsVolumeSignalSchema.default({}),
  disposition: CsvRowDispositionSchema.default("pending"),
  cacheHit: z.boolean().default(false),
  mergedExisting: z.boolean().default(false),
  previousGrade: AccountGradeSchema.optional(),
  finalGrade: AccountGradeSchema.optional(),
  finalScore: z.number().min(0).max(100).optional(),
  gradeUpgraded: z.boolean().default(false),
  channelTier: ChannelTierSchema.optional(),
  topDmuName: z.string().optional(),
  topDmuTitle: z.string().optional(),
  topDmuEmail: z.string().optional(),
  topDmuConfidence: z.number().min(0).max(100).optional(),
  topDmuGate: z.enum(["auto_send", "manual_review", "hard_blocked", "none"]).default("none"),
  icebreakerLine: z.string().optional(),
  eliminationCode: z.string().optional(),
  eliminationReason: z.string().optional(),
  elapsedMs: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  processedAt: z.string().datetime().optional(),
});
export type CsvImportCompanyRecord = z.infer<typeof CsvImportCompanyRecordSchema>;

export const CsvImportBatchStatsSchema = z.object({
  rawRows: z.number().int().nonnegative().default(0),
  aggregatedCompanies: z.number().int().nonnegative().default(0),
  duplicateRowsCollapsed: z.number().int().nonnegative().default(0),
  processedCompanies: z.number().int().nonnegative().default(0),
  revivedNew: z.number().int().nonnegative().default(0),
  revivedMerged: z.number().int().nonnegative().default(0),
  gradeUpgradedCount: z.number().int().nonnegative().default(0),
  cacheSkipped: z.number().int().nonnegative().default(0),
  eliminatedDead: z.number().int().nonnegative().default(0),
  eliminatedNoise: z.number().int().nonnegative().default(0),
  unresolvedNoDomain: z.number().int().nonnegative().default(0),
  failed: z.number().int().nonnegative().default(0),
  gradeCounts: z
    .object({
      A: z.number().int().nonnegative().default(0),
      B: z.number().int().nonnegative().default(0),
      C: z.number().int().nonnegative().default(0),
      D: z.number().int().nonnegative().default(0),
    })
    .default({ A: 0, B: 0, C: 0, D: 0 }),
  verifiedDmuCount: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  estimatedSavedUsd: z.number().nonnegative().default(0),
});
export type CsvImportBatchStats = z.infer<typeof CsvImportBatchStatsSchema>;

export const CsvImportBatchSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  batchName: z.string().min(1),
  fileName: z.string().min(1),
  fileFormat: z.enum(["csv", "tsv", "xlsx"]),
  detectedEncoding: z.string(),
  sourceKind: CsvImportSourceKindSchema,
  category: z.string().default("industrial products"),
  targetCountries: z.array(z.string()).default([]),
  verifyDmu: z.boolean().default(true),
  status: z.enum(["queued", "running", "completed", "cancelled", "failed"]).default("queued"),
  progress: z.number().min(0).max(100).default(0),
  mappings: z.array(ColumnMappingEntrySchema).default([]),
  stats: CsvImportBatchStatsSchema.default({}),
  records: z.array(CsvImportCompanyRecordSchema).default([]),
  error: z.string().optional(),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime(),
});
export type CsvImportBatch = z.infer<typeof CsvImportBatchSchema>;

export const CsvImportBatchSummarySchema = CsvImportBatchSchema.omit({ records: true });
export type CsvImportBatchSummary = z.infer<typeof CsvImportBatchSummarySchema>;

// ============================================================================
// Unified Customer Asset Library 360° Hub Schemas (Page 07)
// ============================================================================

export const CompanySourceBatchRefSchema = z.object({
  id: z.string().min(1),
  source: AccountSourceSchema,
  batchType: z.enum(["hunter_run", "expo_batch", "csv_import", "radar_watchlist", "manual"]),
  batchId: z.string().min(1),
  batchLabel: z.string().min(1),
  importedAt: z.string().datetime(),
  meta: z.record(z.string(), z.unknown()).default({}),
});
export type CompanySourceBatchRef = z.infer<typeof CompanySourceBatchRefSchema>;

export const CompanyBatchesFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rootDomain: z.string().min(3),
  batches: z.array(CompanySourceBatchRefSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type CompanyBatchesFile = z.infer<typeof CompanyBatchesFileSchema>;

export const CompanyExpoNoteSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  batchId: z.string().optional(),
  expoName: z.string().default("展会沟通记录"),
  expoDate: z.string().optional(),
  boothNo: z.string().optional(),
  contactName: z.string().optional(),
  contactTitle: z.string().optional(),
  note: z.string().min(1),
  voiceTranscript: z.string().optional(),
  cardImagePath: z.string().optional(),
  customPdfPath: z.string().optional(),
  author: z.string().default("sales"),
  createdAt: z.string().datetime(),
});
export type CompanyExpoNote = z.infer<typeof CompanyExpoNoteSchema>;

export const CompanyTimelineEventKindSchema = z.enum([
  "account_discovered",
  "batch_imported",
  "domain_merged",
  "grade_upgraded",
  "grade_overridden",
  "evidence_captured",
  "dmu_verified",
  "expo_note_added",
  "radar_signal",
  "outreach_sent",
  "outreach_replied",
  "outreach_circuit_broken",
  "icp_feedback_submitted",
  "status_changed",
  "note_added",
]);
export type CompanyTimelineEventKind = z.infer<typeof CompanyTimelineEventKindSchema>;

export const CompanyTimelineEventSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  kind: CompanyTimelineEventKindSchema,
  title: z.string().min(1),
  detail: z.string().default(""),
  actor: z.string().default("system"),
  source: AccountSourceSchema.optional(),
  batchId: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  timestamp: z.string().datetime(),
});
export type CompanyTimelineEvent = z.infer<typeof CompanyTimelineEventSchema>;

export const CompanyFileEntrySchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  category: z.enum(["profile", "contacts", "evidence", "page_markdown", "expo", "radar", "outreach", "trace", "other"]),
  sizeBytes: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
  previewable: z.boolean(),
  mimeType: z.string(),
});
export type CompanyFileEntry = z.infer<typeof CompanyFileEntrySchema>;

export const DmuVerificationSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  autoSendCount: z.number().int().nonnegative(),
  manualReviewCount: z.number().int().nonnegative(),
  hardBlockedCount: z.number().int().nonnegative(),
  topConfidence: z.number().min(0).max(100),
  primaryDmuId: z.string().optional(),
  primaryDmuName: z.string().optional(),
  primaryDmuEmail: z.string().optional(),
});
export type DmuVerificationSummary = z.infer<typeof DmuVerificationSummarySchema>;

export const UnifiedFeedbackRuleViewSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  feedbackType: z.enum(["false_positive", "false_negative"]),
  userReason: z.string(),
  proposedAction: z.string(),
  proposedValue: z.string(),
  ruleCategory: z.enum(["knockout", "boost", "exclude_keyword", "dmu_title"]),
  rationale: z.string(),
  status: z.enum(["pending", "accepted", "rejected"]),
  createdAt: z.string(),
  appliedAt: z.string().nullable().optional(),
});
export type UnifiedFeedbackRuleView = z.infer<typeof UnifiedFeedbackRuleViewSchema>;

export const Company360ArchiveSchema = z.object({
  profile: AccountProfileSchema,
  multiSourceUpgraded: z.boolean(),
  sourceCount: z.number().int().nonnegative(),
  sourceBatches: z.array(CompanySourceBatchRefSchema),
  dmuContacts: DmuContactsFileSchema,
  dmuVerificationSummary: DmuVerificationSummarySchema,
  evidence: EvidenceFileSchema,
  expoNotes: z.array(CompanyExpoNoteSchema),
  radar: z.object({
    watched: z.boolean(),
    watchlistItem: RadarWatchlistItemSchema.nullable(),
    snapshots: z.array(RadarSnapshotSchema),
  }),
  sequence: OutreachSequenceSchema.nullable(),
  messages: z.array(OutreachMessageSchema),
  traces: z.array(AgentTraceEntrySchema),
  feedbackRules: z.array(UnifiedFeedbackRuleViewSchema),
  timeline: z.array(CompanyTimelineEventSchema),
  files: z.array(z.string()),
  fileEntries: z.array(CompanyFileEntrySchema),
});
export type Company360Archive = z.infer<typeof Company360ArchiveSchema>;

export const AccountMultiFilterSchema = z.object({
  countryCodes: z.array(z.string()).optional(),
  tradeBlocs: z.array(TradeBlocSchema).optional(),
  grades: z.array(AccountGradeSchema).optional(),
  channelTiers: z.array(ChannelTierSchema).optional(),
  sources: z.array(AccountSourceSchema).optional(),
  statuses: z.array(AccountStatusSchema).optional(),
  hasVerifiedDmu: z.boolean().optional(),
  multiSourceOnly: z.boolean().optional(),
  batchId: z.string().optional(),
  tag: z.string().optional(),
  minScore: z.number().min(0).max(100).optional(),
  maxScore: z.number().min(0).max(100).optional(),
  query: z.string().optional(),
  sortBy: z.enum(["score", "updatedAt", "grade", "dmuConfidence", "companyName"]).default("score"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export type AccountMultiFilter = z.infer<typeof AccountMultiFilterSchema>;

export const AccountHubEntrySchema = AccountIndexEntrySchema.extend({
  multiSourceUpgraded: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
  summary: z.string().default(""),
  icebreakerReason: z.string().default(""),
  batchCount: z.number().int().nonnegative().default(0),
  expoNotesCount: z.number().int().nonnegative().default(0),
  watchedInRadar: z.boolean().default(false),
});
export type AccountHubEntry = z.infer<typeof AccountHubEntrySchema>;

export const AccountDistributionFullSchema = z.object({
  total: z.number().int().nonnegative(),
  filteredTotal: z.number().int().nonnegative(),
  byCountry: z.record(z.string(), z.number().int().nonnegative()),
  byTradeBloc: z.record(z.string(), z.number().int().nonnegative()),
  byGrade: z.object({
    A: z.number().int().nonnegative(),
    B: z.number().int().nonnegative(),
    C: z.number().int().nonnegative(),
    D: z.number().int().nonnegative(),
  }),
  byChannelTier: z.record(z.string(), z.number().int().nonnegative()),
  bySource: z.record(z.string(), z.number().int().nonnegative()),
  byStatus: z.record(z.string(), z.number().int().nonnegative()),
  multiSourceUpgradedCount: z.number().int().nonnegative(),
  verifiedDmuAccountsCount: z.number().int().nonnegative(),
  totalDmuContacts: z.number().int().nonnegative(),
  autoSendDmuContacts: z.number().int().nonnegative(),
});
export type AccountDistributionFull = z.infer<typeof AccountDistributionFullSchema>;

export const AccountFeedbackOverrideRequestSchema = z.object({
  feedbackType: z.enum(["false_positive", "false_negative", "grade_override"]),
  newGrade: AccountGradeSchema.optional(),
  newStatus: AccountStatusSchema.optional(),
  userReason: z.string().min(2),
  evidenceSnippet: z.string().optional(),
  proposedAction: z
    .enum([
      "add_exclusion_keyword",
      "remove_exclusion_keyword",
      "add_positive_keyword",
      "add_boost_signal",
      "add_dmu_title",
      "blacklist_domain",
    ])
    .optional(),
  proposedValue: z.string().optional(),
  autoAccept: z.boolean().default(true),
  syncScannedLedger: z.boolean().default(true),
  actor: z.string().default("sales"),
});
export type AccountFeedbackOverrideRequest = z.infer<typeof AccountFeedbackOverrideRequestSchema>;

export const AccountPatchRequestSchema = z.object({
  companyName: z.string().min(1).optional(),
  grade: AccountGradeSchema.optional(),
  gradeOverrideReason: z.string().optional(),
  status: AccountStatusSchema.optional(),
  channelTier: ChannelTierSchema.optional(),
  countryCode: z.string().min(2).max(3).optional(),
  tradeBloc: TradeBlocSchema.optional(),
  summary: z.string().optional(),
  icebreakerReason: z.string().optional(),
  tags: z.array(z.string()).optional(),
  addTags: z.array(z.string()).optional(),
  removeTags: z.array(z.string()).optional(),
  actor: z.string().default("sales"),
});
export type AccountPatchRequest = z.infer<typeof AccountPatchRequestSchema>;

export const AddCompanyNoteRequestSchema = z.object({
  kind: z.enum(["expo", "crm"]).default("expo"),
  expoName: z.string().optional(),
  expoDate: z.string().optional(),
  boothNo: z.string().optional(),
  contactName: z.string().optional(),
  contactTitle: z.string().optional(),
  note: z.string().min(1),
  voiceTranscript: z.string().optional(),
  author: z.string().default("sales"),
});
export type AddCompanyNoteRequest = z.infer<typeof AddCompanyNoteRequestSchema>;

export const BatchAccountActionRequestSchema = z.object({
  domains: z.array(z.string().min(3)).min(1).max(200),
  action: z.enum(["add_to_radar", "add_tags", "remove_tags", "update_status"]),
  tags: z.array(z.string()).optional(),
  status: AccountStatusSchema.optional(),
  radarCategory: z.enum(["key_account", "competitor"]).default("key_account"),
  radarCheckIntervalHours: z.number().int().min(1).max(168).default(24),
  actor: z.string().default("sales"),
});
export type BatchAccountActionRequest = z.infer<typeof BatchAccountActionRequestSchema>;
