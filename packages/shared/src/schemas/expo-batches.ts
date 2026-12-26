import { z } from "zod";
import { AccountGradeSchema } from "./accounts.js";

/**
 * Per-field confidence scores (0..100) produced by A4 native multimodal recognition
 * and calibrated by deterministic post-validation (PDF #3 VDGS9D6Q §2.1 & §2.3).
 */
export const FieldConfidenceSchema = z.object({
  fullName: z.number().min(0).max(100).default(0),
  title: z.number().min(0).max(100).default(0),
  company: z.number().min(0).max(100).default(0),
  email: z.number().min(0).max(100).default(0),
  phoneOrWhatsapp: z.number().min(0).max(100).default(0),
  website: z.number().min(0).max(100).default(0),
});
export type FieldConfidence = z.infer<typeof FieldConfidenceSchema>;

export const DomainResolutionMethodSchema = z.enum([
  "card_url",
  "email_domain",
  "search_fallback",
  "unresolved",
]);
export type DomainResolutionMethod = z.infer<typeof DomainResolutionMethodSchema>;

/**
 * Single-step multimodal card extraction contract (PDF #3 VDGS9D6Q §2.3).
 * Produced directly by a vision-capable LLM slot via native ImageContent blocks (zero standalone OCR).
 */
export const ExpoCardExtractResultSchema = z.object({
  cardId: z.string().min(1),
  imageSha256: z.string().min(1),
  visionSlotId: z.string().min(1),
  fields: z.object({
    fullName: z.string().default(""),
    title: z.string().default(""),
    company: z.string().default(""),
    email: z.string().optional(),
    phone: z.string().optional(),
    whatsappE164: z.string().optional(),
    website: z.string().optional(),
    countryCode: z.string().min(2).max(3).default("UN"),
    language: z.string().default("en"),
    address: z.string().optional(),
    boothNo: z.string().optional(),
  }),
  confidence: FieldConfidenceSchema,
  needsQuickFix: z.boolean().default(false),
  lowConfidenceFields: z.array(z.string()).default([]),
  domainResolution: DomainResolutionMethodSchema.default("unresolved"),
  boothNotes: z.string().default(""),
  warnings: z.array(z.string()).default([]),
});
export type ExpoCardExtractResult = z.infer<typeof ExpoCardExtractResultSchema>;

export const ExpoCardItemSchema = z.object({
  id: z.string().min(1),
  rawImagePath: z.string().default(""),
  backImagePath: z.string().optional(),
  normalizedImagePath: z.string().optional(),
  imageSha256: z.string().optional(),
  visionSlotId: z.string().optional(),
  duplicateOfCardId: z.string().optional(),
  voiceNoteTranscript: z.string().optional(),
  boothNotes: z.string().default(""),
  boothNo: z.string().optional(),
  extractedName: z.string().optional(),
  extractedTitle: z.string().optional(),
  extractedCompany: z.string().optional(),
  extractedEmail: z.string().optional(),
  extractedPhone: z.string().optional(),
  whatsappE164: z.string().optional(),
  whatsappLink: z.string().optional(),
  extractedWebsite: z.string().optional(),
  countryCode: z.string().min(2).max(3).default("UN"),
  language: z.string().default("en"),
  confidence: FieldConfidenceSchema.optional(),
  needsQuickFix: z.boolean().default(false),
  lowConfidenceFields: z.array(z.string()).default([]),
  domainResolution: DomainResolutionMethodSchema.default("unresolved"),
  matchedRootDomain: z.string().optional(),
  mergedExistingAccount: z.boolean().default(false),
  upgradedGrade: z.boolean().default(false),
  previousGrade: AccountGradeSchema.optional(),
  grade: AccountGradeSchema.optional(),
  totalScore: z.number().min(0).max(100).optional(),
  s2ChannelTier: z.string().optional(),
  s2Summary: z.string().optional(),
  customPdfPath: z.string().optional(),
  whatsappScript: z.string().optional(),
  warnings: z.array(z.string()).default([]),
  elapsedMs: z.number().int().nonnegative().optional(),
  status: z
    .enum(["pending", "ocr_done", "enriched", "pdf_ready", "duplicate_skipped", "failed"])
    .default("pending"),
  error: z.string().optional(),
});
export type ExpoCardItem = z.infer<typeof ExpoCardItemSchema>;

export const ExpoBatchSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  expoName: z.string().min(1),
  expoDate: z.string(),
  location: z.string().optional(),
  mode: z.enum(["booth_qr_live", "post_expo_batch_ocr"]).default("post_expo_batch_ocr"),
  sourceType: z
    .enum(["business_cards", "exhibitor_url", "exhibitor_file", "booth_qr_live"])
    .default("business_cards"),
  exhibitorSourceUrl: z.string().optional(),
  concurrency: z.number().int().min(1).max(16).default(6),
  totalCards: z.number().int().nonnegative().default(0),
  processedCards: z.number().int().nonnegative().default(0),
  duplicateSkippedCount: z.number().int().nonnegative().default(0),
  needsQuickFixCount: z.number().int().nonnegative().default(0),
  unresolvedDomainCount: z.number().int().nonnegative().default(0),
  mergedExistingCount: z.number().int().nonnegative().default(0),
  upgradedToACount: z.number().int().nonnegative().default(0),
  aGradeCount: z.number().int().nonnegative().default(0),
  bGradeCount: z.number().int().nonnegative().default(0),
  cGradeCount: z.number().int().nonnegative().default(0),
  dGradeCount: z.number().int().nonnegative().default(0),
  failedCount: z.number().int().nonnegative().default(0),
  totalElapsedMs: z.number().int().nonnegative().default(0),
  status: z.enum(["queued", "running", "completed", "failed"]).default("queued"),
  cards: z.array(ExpoCardItemSchema).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ExpoBatch = z.infer<typeof ExpoBatchSchema>;

/**
 * Structured expo interaction record persisted under data/companies/<rootDomain>/expo/note-<id>.json
 */
export const ExpoNoteRecordSchema = z.object({
  id: z.string().min(1),
  batchId: z.string().min(1),
  cardId: z.string().min(1),
  rootDomain: z.string().min(3),
  expoName: z.string().min(1),
  expoDate: z.string(),
  source: z.enum(["expo_booth_qr", "expo_batch_ocr", "expo_batch_card", "expo_exhibitor"]),
  boothNo: z.string().optional(),
  contactName: z.string().optional(),
  contactTitle: z.string().optional(),
  contactEmail: z.string().optional(),
  whatsappE164: z.string().optional(),
  boothNotes: z.string().default(""),
  voiceNoteTranscript: z.string().optional(),
  cardImagePath: z.string().optional(),
  customPdfPath: z.string().optional(),
  domainResolution: DomainResolutionMethodSchema.default("card_url"),
  mergedExistingAccount: z.boolean().default(false),
  upgradedGrade: z.boolean().default(false),
  previousGrade: AccountGradeSchema.optional(),
  newGrade: AccountGradeSchema.optional(),
  createdAt: z.string().datetime(),
});
export type ExpoNoteRecord = z.infer<typeof ExpoNoteRecordSchema>;

/**
 * Exhibitor entry extracted from an official trade show directory URL or committee Excel/CSV export.
 */
export const ExhibitorEntrySchema = z.object({
  id: z.string().min(1),
  companyName: z.string().min(1),
  boothNo: z.string().optional(),
  country: z.string().optional(),
  countryCode: z.string().min(2).max(3).default("UN"),
  category: z.string().optional(),
  websiteUrl: z.string().optional(),
  email: z.string().optional(),
  contactName: z.string().optional(),
  phone: z.string().optional(),
  description: z.string().optional(),
  sourceUrl: z.string().optional(),
  matchedRootDomain: z.string().optional(),
  domainResolution: DomainResolutionMethodSchema.default("unresolved"),
});
export type ExhibitorEntry = z.infer<typeof ExhibitorEntrySchema>;

export const ExhibitorScrapeModeSchema = z.enum([
  "direct_jsonld",
  "direct_json_api",
  "direct_html_table",
  "direct_html_cards",
  "cloud_tinyagent",
  "excel_upload",
  "csv_upload",
]);
export type ExhibitorScrapeMode = z.infer<typeof ExhibitorScrapeModeSchema>;

export const ExhibitorScrapeResultSchema = z.object({
  expoName: z.string().min(1),
  sourceUrl: z.string().optional(),
  sourceFileName: z.string().optional(),
  scrapeMode: ExhibitorScrapeModeSchema,
  escalatedToCloudAgent: z.boolean().default(false),
  pagesScanned: z.number().int().nonnegative().default(1),
  totalExtracted: z.number().int().nonnegative().default(0),
  resolvedDomainCount: z.number().int().nonnegative().default(0),
  exhibitors: z.array(ExhibitorEntrySchema).default([]),
  warnings: z.array(z.string()).default([]),
  elapsedMs: z.number().int().nonnegative().default(0),
});
export type ExhibitorScrapeResult = z.infer<typeof ExhibitorScrapeResultSchema>;

/**
 * 3-second in-place quick-fix patch for low-confidence (<80) fields or booth notes on Page 05.
 */
export const ExpoCardQuickFixInputSchema = z.object({
  extractedName: z.string().optional(),
  extractedTitle: z.string().optional(),
  extractedCompany: z.string().optional(),
  extractedEmail: z.string().optional(),
  extractedPhone: z.string().optional(),
  whatsappE164: z.string().optional(),
  extractedWebsite: z.string().optional(),
  countryCode: z.string().min(2).max(3).optional(),
  language: z.string().optional(),
  boothNo: z.string().optional(),
  boothNotes: z.string().optional(),
  rerunEnrichment: z.boolean().default(true),
});
export type ExpoCardQuickFixInput = z.infer<typeof ExpoCardQuickFixInputSchema>;
