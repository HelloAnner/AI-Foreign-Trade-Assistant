import { z } from "zod";

export const RadarSignalTypeSchema = z.enum([
  "new_product_line",
  "factory_expansion",
  "executive_change",
  "rfq_tender",
  "dual_sourcing",
  "hiring_sourcing",
  "trade_show_announcement",
  "competitor_anomaly",
  "other",
]);
export type RadarSignalType = z.infer<typeof RadarSignalTypeSchema>;

export const RadarTargetTypeSchema = z.enum(["buyer", "competitor"]);
export type RadarTargetType = z.infer<typeof RadarTargetTypeSchema>;

export const RadarSeveritySchema = z.enum(["low", "medium", "high"]);
export type RadarSeverity = z.infer<typeof RadarSeveritySchema>;

export const RadarSourceKindSchema = z.enum(["website", "news_search", "hiring_search", "executive_search"]);
export type RadarSourceKind = z.infer<typeof RadarSourceKindSchema>;

export const RadarWatchlistItemSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  targetType: RadarTargetTypeSchema.default("buyer"),
  accountGrade: z.enum(["A", "B", "C", "D"]).optional(),
  countryCode: z.string().max(8).optional(),
  watchUrls: z.array(z.string().url()).min(1),
  searchQueries: z.array(z.string().min(2)).default([]),
  enableSearchSignals: z.boolean().default(true),
  cadenceHours: z.number().int().min(1).max(720).default(24),
  active: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  notes: z.string().default(""),
  lastCheckedAt: z.string().datetime().optional(),
  nextCheckAt: z.string().datetime().optional(),
  lastSignalAt: z.string().datetime().optional(),
  lastSignalType: RadarSignalTypeSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RadarWatchlistItem = z.infer<typeof RadarWatchlistItemSchema>;

export const RadarWatchlistFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  items: z.array(RadarWatchlistItemSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type RadarWatchlistFile = z.infer<typeof RadarWatchlistFileSchema>;

export const RadarSnapshotSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  watchUrl: z.string().url(),
  sourceKind: RadarSourceKindSchema.default("website"),
  contentSha256: z.string(),
  rawSha256: z.string().optional(),
  normalizedChars: z.number().int().nonnegative().default(0),
  isBaseline: z.boolean().default(false),
  l1HashShortCircuited: z.boolean().default(false),
  changed: z.boolean().default(false),
  noiseFilteredReason: z.string().optional(),
  signalType: RadarSignalTypeSchema.optional(),
  severity: RadarSeveritySchema.default("low"),
  diffSummary: z.string().default(""),
  diffSummaryEn: z.string().optional(),
  beforeExcerpt: z.string().optional(),
  afterExcerpt: z.string().optional(),
  addedChunks: z.array(z.string()).default([]),
  removedChunks: z.array(z.string()).default([]),
  normalizedEntity: z.string().optional(),
  dedupKey: z.string().optional(),
  cooldownSuppressed: z.boolean().default(false),
  suggestedOutreachAngle: z.string().optional(),
  draftId: z.string().optional(),
  alertId: z.string().optional(),
  markdownPath: z.string().optional(),
  feishuNotifiedAt: z.string().datetime().optional(),
  wecomNotifiedAt: z.string().datetime().optional(),
  capturedAt: z.string().datetime(),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;

export const RadarCooldownEntrySchema = z.object({
  dedupKey: z.string().min(8),
  rootDomain: z.string().min(3),
  signalType: RadarSignalTypeSchema,
  normalizedEntity: z.string().min(1),
  alertId: z.string().min(1),
  pushedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type RadarCooldownEntry = z.infer<typeof RadarCooldownEntrySchema>;

export const RadarDraftRecordSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  source: z.literal("radar").default("radar"),
  alertId: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  targetType: RadarTargetTypeSchema.default("buyer"),
  countryCode: z.string().default("US"),
  language: z.string().default("en"),
  signalType: RadarSignalTypeSchema,
  severity: RadarSeveritySchema,
  sourceUrl: z.string().url(),
  subject: z.string().min(1),
  hookPreview: z.string().default(""),
  bodyText: z.string().min(1),
  whatsappDraft: z.string().default(""),
  referencedFacts: z.array(z.string()).default([]),
  historicalNotesUsed: z.array(z.string()).default([]),
  recommendedAttachmentIds: z.array(z.string()).default([]),
  deepLinkPath: z.string().min(1),
  status: z.enum(["draft_ready", "in_review", "queued", "dismissed"]).default("draft_ready"),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RadarDraftRecord = z.infer<typeof RadarDraftRecordSchema>;

export const RadarCardDeliveryResultSchema = z.object({
  channel: z.enum(["feishu", "wecom"]),
  slotId: z.string().default("default"),
  label: z.string().default(""),
  ok: z.boolean(),
  dryRun: z.boolean().default(false),
  statusCode: z.number().int().nullable().default(null),
  attempts: z.number().int().min(1).default(1),
  latencyMs: z.number().int().nonnegative().default(0),
  error: z.string().optional(),
  deliveredAt: z.string().datetime(),
});
export type RadarCardDeliveryResult = z.infer<typeof RadarCardDeliveryResultSchema>;

export const RadarAlertSignalItemSchema = z.object({
  snapshotId: z.string().min(1),
  watchUrl: z.string().url(),
  sourceKind: RadarSourceKindSchema.default("website"),
  signalType: RadarSignalTypeSchema,
  severity: RadarSeveritySchema,
  diffSummary: z.string().min(1),
  diffSummaryEn: z.string().optional(),
  beforeExcerpt: z.string().optional(),
  afterExcerpt: z.string().optional(),
  normalizedEntity: z.string().default(""),
  dedupKey: z.string().default(""),
});
export type RadarAlertSignalItem = z.infer<typeof RadarAlertSignalItemSchema>;

export const RadarAlertRecordSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  runId: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  targetType: RadarTargetTypeSchema.default("buyer"),
  accountGrade: z.enum(["A", "B", "C", "D"]).optional(),
  countryCode: z.string().default("UNKNOWN"),
  primarySignalType: RadarSignalTypeSchema,
  severity: RadarSeveritySchema,
  headline: z.string().min(1),
  diffSummary: z.string().min(1),
  beforeExcerpt: z.string().optional(),
  afterExcerpt: z.string().optional(),
  historicalContext: z.string().default(""),
  sourceUrl: z.string().url(),
  signals: z.array(RadarAlertSignalItemSchema).min(1),
  suggestedOutreachAngle: z.string().default(""),
  draftId: z.string().min(1),
  draftSubject: z.string().default(""),
  draftPreview: z.string().default(""),
  reviewDeepLink: z.string().min(1),
  status: z.enum(["unread", "reviewed", "queued_for_outreach", "dismissed"]).default("unread"),
  deliveries: z.array(RadarCardDeliveryResultSchema).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RadarAlertRecord = z.infer<typeof RadarAlertRecordSchema>;

export const RadarRunSummarySchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  runId: z.string().min(1),
  trigger: z.enum(["manual", "scheduled", "api"]).default("manual"),
  status: z.enum(["running", "completed", "failed"]).default("running"),
  totalTargets: z.number().int().nonnegative().default(0),
  totalSourcesChecked: z.number().int().nonnegative().default(0),
  baselineCapturedCount: z.number().int().nonnegative().default(0),
  l1HashShortCircuitedCount: z.number().int().nonnegative().default(0),
  l2NoiseFilteredCount: z.number().int().nonnegative().default(0),
  cooldownSuppressedCount: z.number().int().nonnegative().default(0),
  signalsDetectedCount: z.number().int().nonnegative().default(0),
  alertsGeneratedCount: z.number().int().nonnegative().default(0),
  cardsDeliveredCount: z.number().int().nonnegative().default(0),
  failedSourcesCount: z.number().int().nonnegative().default(0),
  llmCallsCount: z.number().int().nonnegative().default(0),
  totalCostUsd: z.number().nonnegative().default(0),
  alertIds: z.array(z.string()).default([]),
  errors: z.array(z.object({ rootDomain: z.string(), url: z.string().optional(), error: z.string() })).default([]),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
  durationMs: z.number().int().nonnegative().default(0),
});
export type RadarRunSummary = z.infer<typeof RadarRunSummarySchema>;

export const RadarSchedulerStatusSchema = z.object({
  running: z.boolean(),
  pollIntervalMs: z.number().int().positive(),
  inFlight: z.boolean(),
  lastTickAt: z.string().datetime().nullable(),
  lastRunId: z.string().nullable(),
  nextDueAt: z.string().datetime().nullable(),
  dueCount: z.number().int().nonnegative(),
  activeWatchlistCount: z.number().int().nonnegative(),
});
export type RadarSchedulerStatus = z.infer<typeof RadarSchedulerStatusSchema>;
