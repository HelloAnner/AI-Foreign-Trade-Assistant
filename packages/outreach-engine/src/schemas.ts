import { z } from "zod";
import { EmailGateDecisionSchema } from "@fta/shared";

// ============================================================================
// Core Outreach Enums & Domain Models (PDF #3 VDGS9D6Q §4 & D4.2 DoD)
// ============================================================================

export const OutreachLanguageSchema = z.enum(["en", "de", "fr", "es", "ar", "ja"]);
export type OutreachLanguage = z.infer<typeof OutreachLanguageSchema>;

export const OUTREACH_LANGUAGE_LABELS: Record<OutreachLanguage, string> = {
  en: "English",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  ar: "العربية",
  ja: "日本語",
};

export const OutreachScenarioSchema = z.enum([
  "cold_outreach",
  "expo_followup",
  "radar_strike",
]);
export type OutreachScenario = z.infer<typeof OutreachScenarioSchema>;

export const OutreachPersonaStyleSchema = z.enum([
  "engineering_consultant",
  "factory_owner",
  "account_executive",
]);
export type OutreachPersonaStyle = z.infer<typeof OutreachPersonaStyleSchema>;

export const FactAnchorSourceSchema = z.enum([
  "evidence",
  "expo",
  "radar",
  "registry",
  "profile",
]);
export type FactAnchorSource = z.infer<typeof FactAnchorSourceSchema>;

export const FactAnchorSchema = z.object({
  id: z.string().min(1),
  source: FactAnchorSourceSchema,
  factText: z.string().min(1),
  verifiableTokens: z.array(z.string()).default([]),
  sourceRef: z.string().optional(),
  capturedAt: z.string().optional(),
});
export type FactAnchor = z.infer<typeof FactAnchorSchema>;

export const AttachmentCandidateSchema = z.object({
  assetId: z.string().min(1),
  filename: z.string().min(1),
  absolutePath: z.string().min(1),
  relativePath: z.string().default(""),
  sizeBytes: z.number().int().nonnegative(),
  source: z.enum(["s0_asset", "company_asset", "expo_proposal"]),
  kind: z.string().default("catalog"),
  language: z.string().default("en"),
  skuTags: z.array(z.string()).default([]),
  score: z.number().min(0).max(100).default(0),
  matchReasons: z.array(z.string()).default([]),
  selectedByDefault: z.boolean().default(false),
});
export type AttachmentCandidate = z.infer<typeof AttachmentCandidateSchema>;

export const AntiAiViolationSchema = z.object({
  code: z.enum([
    "banned_cliche",
    "word_count_too_high",
    "word_count_too_low",
    "missing_verifiable_fact",
    "language_mismatch",
    "linkedin_too_long",
    "whatsapp_too_long",
    "whatsapp_sentence_count",
    "whatsapp_not_conversational",
  ]),
  channel: z.enum(["email", "linkedin", "whatsapp"]).default("email"),
  phrase: z.string().optional(),
  detail: z.string(),
});
export type AntiAiViolation = z.infer<typeof AntiAiViolationSchema>;

export const AntiAiAuditResultSchema = z.object({
  passed: z.boolean(),
  wordCount: z.number().int().nonnegative(),
  charCount: z.number().int().nonnegative(),
  violations: z.array(AntiAiViolationSchema).default([]),
  citedFactIds: z.array(z.string()).default([]),
  citedTokens: z.array(z.string()).default([]),
  rewrittenCount: z.number().int().nonnegative().default(0),
});
export type AntiAiAuditResult = z.infer<typeof AntiAiAuditResultSchema>;

export const DraftEmailGateSchema = z.object({
  confidenceScore: z.number().min(0).max(100).default(0),
  gateDecision: EmailGateDecisionSchema.default("hard_blocked"),
  manualApproved: z.boolean().default(false),
  manualApprovedBy: z.string().optional(),
  manualApprovedAt: z.string().datetime().optional(),
  blockReasons: z.array(z.string()).default([]),
});
export type DraftEmailGate = z.infer<typeof DraftEmailGateSchema>;

export const OutreachDraftStatusSchema = z.enum([
  "draft_review",
  "approved_queued",
  "sent",
  "failed",
  "cancelled",
]);
export type OutreachDraftStatus = z.infer<typeof OutreachDraftStatusSchema>;

export const OutreachDraftSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  contactId: z.string().min(1),
  contactName: z.string().min(1),
  contactTitle: z.string().default(""),
  contactEmail: z.string().email(),
  scenario: OutreachScenarioSchema,
  language: OutreachLanguageSchema,
  personaStyle: OutreachPersonaStyleSchema.default("engineering_consultant"),
  emailSubject: z.string().min(1),
  emailBodyText: z.string().min(1),
  emailBodyHtml: z.string().optional(),
  linkedinIcebreaker: z.string().max(300).default(""),
  whatsappMessage: z.string().max(260).default(""),
  whatsappPhoneRaw: z.string().optional(),
  whatsappPhoneE164: z.string().optional(),
  whatsappLink: z.string().optional(),
  factAnchors: z.array(FactAnchorSchema).default([]),
  citedFacts: z.array(FactAnchorSchema).default([]),
  attachments: z.array(AttachmentCandidateSchema).default([]),
  selectedAttachmentIds: z.array(z.string()).default([]),
  totalAttachmentBytes: z.number().int().nonnegative().default(0),
  antiAiAudit: AntiAiAuditResultSchema,
  emailGate: DraftEmailGateSchema,
  timezone: z.string().default("UTC"),
  countryCode: z.string().default("UN"),
  nextSendWindowAt: z.string().datetime().optional(),
  localTimePreview: z.string().optional(),
  generationMode: z.enum(["llm", "deterministic_fallback"]).default("deterministic_fallback"),
  llmModel: z.string().optional(),
  status: OutreachDraftStatusSchema.default("draft_review"),
  queueJobId: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OutreachDraft = z.infer<typeof OutreachDraftSchema>;

export const OutreachDraftsFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rootDomain: z.string().min(3),
  drafts: z.array(OutreachDraftSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type OutreachDraftsFile = z.infer<typeof OutreachDraftsFileSchema>;

// ============================================================================
// Suppression Blacklist (data/config/suppression.jsonl)
// ============================================================================

export const SuppressionReasonSchema = z.enum([
  "recipient_unsubscribed",
  "manual_block",
  "hard_bounce",
  "complaint",
]);
export type SuppressionReason = z.infer<typeof SuppressionReasonSchema>;

export const SuppressionEntrySchema = z.object({
  id: z.string().min(1),
  email: z.string().email().optional(),
  emailNormalized: z.string().optional(),
  rootDomain: z.string().optional(),
  reason: SuppressionReasonSchema.default("recipient_unsubscribed"),
  note: z.string().default(""),
  active: z.boolean().default(true),
  createdAt: z.string().datetime(),
});
export type SuppressionEntry = z.infer<typeof SuppressionEntrySchema>;

// ============================================================================
// Anti-Spam Throttle Queue & Sender State (data/config/outreach-*.json)
// ============================================================================

export const SenderAccountDailyStateSchema = z.object({
  accountId: z.string().min(1),
  fromEmail: z.string().email(),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sentToday: z.number().int().nonnegative().default(0),
  hardBouncesToday: z.number().int().nonnegative().default(0),
  configuredDailyLimit: z.number().int().positive().default(40),
  effectiveDailyLimit: z.number().int().positive().default(40),
  warmupEnabled: z.boolean().default(false),
  firstActiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  warmupDay: z.number().int().positive().default(7),
  lastSentAt: z.string().datetime().optional(),
  nextAvailableAt: z.string().datetime().optional(),
  consecutiveFailures: z.number().int().nonnegative().default(0),
  cooldownUntil: z.string().datetime().optional(),
});
export type SenderAccountDailyState = z.infer<typeof SenderAccountDailyStateSchema>;

export const SenderStateFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  accounts: z.record(z.string(), SenderAccountDailyStateSchema).default({}),
  updatedAt: z.string().datetime(),
});
export type SenderStateFile = z.infer<typeof SenderStateFileSchema>;

export const PreflightGateStatusSchema = z.object({
  passed: z.boolean(),
  code: z.string(),
  detail: z.string(),
});

export const PreflightCheckResultSchema = z.object({
  passed: z.boolean(),
  checkedAt: z.string().datetime(),
  gates: z.object({
    emailGate: PreflightGateStatusSchema,
    suppression: PreflightGateStatusSchema,
    mxAndSequence: PreflightGateStatusSchema,
    attachments: PreflightGateStatusSchema,
  }),
  errorCodes: z.array(z.string()).default([]),
});
export type PreflightCheckResult = z.infer<typeof PreflightCheckResultSchema>;

export const OutreachQueueJobStatusSchema = z.enum([
  "queued",
  "sending",
  "sent",
  "failed",
  "blocked",
  "cancelled",
]);
export type OutreachQueueJobStatus = z.infer<typeof OutreachQueueJobStatusSchema>;

export const OutreachQueueJobSchema = z.object({
  id: z.string().min(1),
  draftId: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  contactId: z.string().min(1),
  contactName: z.string().default(""),
  contactEmail: z.string().email(),
  scenario: OutreachScenarioSchema,
  language: OutreachLanguageSchema,
  stepKey: z.enum(["D0", "D3", "D7", "D14"]).default("D0"),
  senderAccountId: z.string().optional(),
  senderFromEmail: z.string().optional(),
  subject: z.string().min(1),
  bodyText: z.string().min(1),
  bodyHtml: z.string().optional(),
  attachmentPaths: z.array(z.string()).default([]),
  attachmentAssetIds: z.array(z.string()).default([]),
  timezone: z.string().default("UTC"),
  countryCode: z.string().default("UN"),
  scheduledAt: z.string().datetime(),
  jitterDelaySec: z.number().int().nonnegative().default(0),
  manualApproved: z.boolean().default(false),
  manualApprovedBy: z.string().optional(),
  status: OutreachQueueJobStatusSchema.default("queued"),
  attempts: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(3),
  rfcMessageId: z.string().optional(),
  inReplyTo: z.string().optional(),
  preflightChecks: PreflightCheckResultSchema.optional(),
  diagnosticLog: z.array(z.string()).default([]),
  lastErrorCode: z.string().optional(),
  lastError: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  sentAt: z.string().datetime().optional(),
});
export type OutreachQueueJob = z.infer<typeof OutreachQueueJobSchema>;

export const OutreachQueueFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  jobs: z.array(OutreachQueueJobSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type OutreachQueueFile = z.infer<typeof OutreachQueueFileSchema>;

// ============================================================================
// API Input Schemas
// ============================================================================

export const GenerateDraftInputSchema = z.object({
  rootDomain: z.string().min(3),
  contactId: z.string().optional(),
  scenario: z.union([OutreachScenarioSchema, z.literal("auto")]).default("auto"),
  language: OutreachLanguageSchema.optional(),
  personaStyle: OutreachPersonaStyleSchema.optional(),
  customExpoNote: z.string().optional(),
  customRadarNote: z.string().optional(),
  selectedAttachmentIds: z.array(z.string()).optional(),
  useLlm: z.boolean().default(true),
});
export type GenerateDraftInput = z.infer<typeof GenerateDraftInputSchema>;

export const UpdateDraftInputSchema = z.object({
  rootDomain: z.string().min(3),
  language: OutreachLanguageSchema.optional(),
  personaStyle: OutreachPersonaStyleSchema.optional(),
  emailSubject: z.string().min(1).optional(),
  emailBodyText: z.string().min(1).optional(),
  linkedinIcebreaker: z.string().max(300).optional(),
  whatsappMessage: z.string().max(260).optional(),
  whatsappPhoneRaw: z.string().optional(),
  selectedAttachmentIds: z.array(z.string()).optional(),
  manualApproved: z.boolean().optional(),
  manualApprovedBy: z.string().optional(),
  regenerateOnLanguageSwitch: z.boolean().default(true),
  useLlm: z.boolean().default(true),
});
export type UpdateDraftInput = z.infer<typeof UpdateDraftInputSchema>;

export const EnqueueDraftsInputSchema = z.object({
  items: z
    .array(
      z.object({
        rootDomain: z.string().min(3),
        draftId: z.string().min(1),
        senderAccountId: z.string().optional(),
        manualApproved: z.boolean().optional(),
        manualApprovedBy: z.string().optional(),
      }),
    )
    .min(1),
  sendNow: z.boolean().default(false),
  dryRun: z.boolean().default(false),
  skipMxLiveCheck: z.boolean().default(false),
});
export type EnqueueDraftsInput = z.infer<typeof EnqueueDraftsInputSchema>;
