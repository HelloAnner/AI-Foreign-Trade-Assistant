import { z } from "zod";
import {
  AccountGradeSchema,
  ChannelTierSchema,
  DmuDiscoveryLevelSchema,
  DmuPrioritySchema,
  DmuRoleSchema,
  EmailGateDecisionSchema,
  RegistryVerificationSchema,
  TradeBlocSchema,
} from "@fta/shared";

// ============================================================================
// Release Gate & Hard-Block Error (PDF #2 Sec 4.3 · S4 Domain Reputation Guard)
// ============================================================================

export const ReleaseGateLabelSchema = z.enum([
  "green_auto", // >= 85 (maps to EmailGateDecision "auto_send")
  "yellow_review", // 55..84 (maps to EmailGateDecision "manual_review")
  "red_blocked", // < 55 (maps to EmailGateDecision "hard_blocked")
]);
export type ReleaseGateLabel = z.infer<typeof ReleaseGateLabelSchema>;

export const SmtpVerificationStatusSchema = z.enum([
  "valid",
  "invalid_550",
  "catch_all",
  "port25_blocked",
  "skipped",
]);
export type SmtpVerificationStatus = z.infer<typeof SmtpVerificationStatusSchema>;

export class EmailGateBlockedError extends Error {
  readonly code = "ERR_EMAIL_GATE_BLOCKED" as const;

  constructor(
    public readonly email: string,
    public readonly confidenceScore: number,
    public readonly gateDecision: z.infer<typeof EmailGateDecisionSchema>,
    public readonly reasons: string[],
  ) {
    super(
      `ERR_EMAIL_GATE_BLOCKED: Refused to release email "${email}" (confidence=${confidenceScore}, gate=${gateDecision}): ${reasons.join("; ")}`,
    );
    this.name = "EmailGateBlockedError";
  }
}

// ============================================================================
// G1-G4 Email Verification Schemas
// ============================================================================

export const RoleAccountKindSchema = z.enum([
  "personal",
  "procurement_role", // einkauf@, purchasing@, procurement@, sourcing@ (-10 penalty)
  "generic_role", // info@, sales@, kontakt@, office@, contact@ (-28 penalty, never auto_send)
  "blocked_prefix", // noreply@, no-reply@, example@, test@, admin@, postmaster@ (hard blocked 0)
]);
export type RoleAccountKind = z.infer<typeof RoleAccountKindSchema>;

export const EmailVerifyRequestSchema = z.object({
  email: z.string().min(1),
  discoveryLevel: DmuDiscoveryLevelSchema.default("L1_legal_page"),
  hasVerifiedEvidence: z.boolean().default(true),
  isNamedPerson: z.boolean().default(true),
  byokVerified: z.boolean().default(false),
  byokStatus: z.enum(["valid", "accept_all", "invalid", "unknown"]).optional(),
  skipCache: z.boolean().default(false),
  skipSmtp: z.boolean().default(false),
});
export type EmailVerifyRequest = z.infer<typeof EmailVerifyRequestSchema>;

export const ConfidenceAuditBreakdownSchema = z.object({
  baseLayerScore: z.number().int().min(0).max(100),
  smtpDelta: z.number().int(),
  catchAllPenalty: z.number().int().nonnegative(),
  rolePenalty: z.number().int().nonnegative(),
  byokBonus: z.number().int().nonnegative(),
  shortCircuited: z.boolean().default(false),
  shortCircuitReason: z.string().optional(),
  formulaSummary: z.string(),
});
export type ConfidenceAuditBreakdown = z.infer<typeof ConfidenceAuditBreakdownSchema>;

export const EmailVerifyResultSchema = z.object({
  email: z.string(),
  emailNormalized: z.string(),
  domain: z.string(),
  discoveryLevel: DmuDiscoveryLevelSchema,
  // G1
  g1SyntaxOk: z.boolean(),
  isDisposable: z.boolean(),
  roleKind: RoleAccountKindSchema,
  isRoleBased: z.boolean(),
  // G2
  g2MxOk: z.boolean(),
  mxHosts: z.array(z.string()).default([]),
  hasSpf: z.boolean().default(false),
  hasDmarc: z.boolean().default(false),
  mxCacheHit: z.boolean().default(false),
  // G3
  g3SmtpChecked: z.boolean().default(false),
  smtpStatus: SmtpVerificationStatusSchema.default("skipped"),
  smtpDeliverable: z.enum(["valid", "invalid", "catch_all", "unknown", "skipped"]).default("skipped"),
  isCatchAll: z.boolean().default(false),
  reacherRawStatus: z.string().optional(),
  byokVerified: z.boolean().default(false),
  // G4
  confidenceScore: z.number().int().min(0).max(100),
  gateDecision: EmailGateDecisionSchema,
  releaseGate: ReleaseGateLabelSchema,
  breakdown: ConfidenceAuditBreakdownSchema,
  blockReasons: z.array(z.string()).default([]),
  verifiedAt: z.string().datetime(),
});
export type EmailVerifyResult = z.infer<typeof EmailVerifyResultSchema>;

// ============================================================================
// L1-L4 DMU Discovery & Provenance Schemas (Strict Anti-Hallucination)
// ============================================================================

export const ContactEvidenceSchema = z.object({
  sourceUrl: z.string().min(1),
  rawExcerpt: z.string().min(4).max(320),
  verifiedInSource: z.boolean().default(true),
  patternSampleEmail: z.string().email().optional(),
  patternSampleSourceUrl: z.string().optional(),
});
export type ContactEvidence = z.infer<typeof ContactEvidenceSchema>;

export const DiscoveredPersonCandidateSchema = z.object({
  fullName: z.string().min(1),
  title: z.string().default(""),
  department: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  discoveryLevel: DmuDiscoveryLevelSchema,
  evidence: ContactEvidenceSchema,
  language: z.string().default("en"),
  byokSource: z.enum(["hunter", "apollo"]).optional(),
  byokEmailStatus: z.enum(["valid", "accept_all", "invalid", "unknown"]).optional(),
});
export type DiscoveredPersonCandidate = z.infer<typeof DiscoveredPersonCandidateSchema>;

export const WebsitePageInputSchema = z.object({
  url: z.string().min(1),
  slug: z.string().optional(),
  title: z.string().optional(),
  content: z.string(),
});
export type WebsitePageInput = z.infer<typeof WebsitePageInputSchema>;

export const WebsiteExtractionResultSchema = z.object({
  rootDomain: z.string(),
  legalName: z.string().optional(),
  vatNumber: z.string().optional(),
  registrationId: z.string().optional(),
  emails: z.array(
    z.object({
      email: z.string().email(),
      roleKind: RoleAccountKindSchema,
      sameDomain: z.boolean(),
      sourceUrl: z.string(),
      rawExcerpt: z.string(),
    }),
  ),
  persons: z.array(DiscoveredPersonCandidateSchema),
  linkedinUrls: z.array(z.string().url()),
  phones: z.array(z.string()),
});
export type WebsiteExtractionResult = z.infer<typeof WebsiteExtractionResultSchema>;

export const RegistryOfficerSchema = z.object({
  fullName: z.string().min(1),
  title: z.string().default("Managing Director"),
  source: RegistryVerificationSchema.shape.source,
  sourceUrl: z.string(),
  rawExcerpt: z.string(),
});
export type RegistryOfficer = z.infer<typeof RegistryOfficerSchema>;

export const RegistryLookupBundleSchema = z.object({
  rootDomain: z.string(),
  verification: RegistryVerificationSchema,
  legalName: z.string().optional(),
  address: z.string().optional(),
  officers: z.array(RegistryOfficerSchema).default([]),
  cacheHit: z.boolean().default(false),
  sourcesQueried: z.array(z.string()).default([]),
});
export type RegistryLookupBundle = z.infer<typeof RegistryLookupBundleSchema>;

export const EnrichedDmuContactSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  fullName: z.string().min(1),
  title: z.string().default(""),
  department: z.string().optional(),
  normalizedRole: DmuRoleSchema,
  dmuPriority: DmuPrioritySchema,
  roleWeight: z.number().min(0.25).max(1),
  dmuScore: z.number().min(0).max(100),
  email: z.string().email().optional(),
  emailNormalized: z.string().optional(),
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  discoveryLevel: DmuDiscoveryLevelSchema,
  evidence: ContactEvidenceSchema,
  verification: EmailVerifyResultSchema.optional(),
  byokSource: z.enum(["hunter", "apollo"]).optional(),
  language: z.string().default("en"),
  timezone: z.string().default("UTC"),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type EnrichedDmuContact = z.infer<typeof EnrichedDmuContactSchema>;

// ============================================================================
// Transparent 4-Dimension A/B/C/D Scoring & Evidence Verification Schemas
// ============================================================================

export const EvidenceClaimInputSchema = z.object({
  field: z.enum(["channel_tier", "oem_signal", "product_fit", "volume", "compliance", "dmu"]),
  claim: z.string().min(1).max(200),
  sourceUrl: z.string().min(1),
  rawExcerpt: z.string().min(8).max(320),
});
export type EvidenceClaimInput = z.infer<typeof EvidenceClaimInputSchema>;

export const VerifiedEvidenceClaimSchema = EvidenceClaimInputSchema.extend({
  verifiedInCache: z.boolean(),
});
export type VerifiedEvidenceClaim = z.infer<typeof VerifiedEvidenceClaimSchema>;

export const DimensionScoreDetailSchema = z.object({
  raw: z.number().min(0).max(100),
  weight: z.number().min(0).max(100),
  weighted: z.number().min(0).max(100),
  reason: z.string(),
  matchedSignals: z.array(z.string()).default([]),
});
export type DimensionScoreDetail = z.infer<typeof DimensionScoreDetailSchema>;

export const ScoringWeightsSchema = z.object({
  categoryFit: z.number().min(0).max(100).default(35),
  oemPotential: z.number().min(0).max(100).default(25),
  volumeFit: z.number().min(0).max(100).default(20),
  dmuReachability: z.number().min(0).max(100).default(20),
});
export type ScoringWeights = z.infer<typeof ScoringWeightsSchema>;

export const AccountScoringInputSchema = z.object({
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  countryCode: z.string().min(2).max(3).default("DE"),
  tradeBloc: TradeBlocSchema.optional(),
  channelTier: ChannelTierSchema.default("unknown"),
  pages: z.array(WebsitePageInputSchema).default([]),
  products: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  signals: z.array(z.string()).default([]),
  estimatedAnnualVolumeUsd: z.number().nonnegative().optional(),
  dmuContacts: z.array(EnrichedDmuContactSchema).default([]),
  evidenceClaims: z.array(EvidenceClaimInputSchema).default([]),
  overrideWeights: ScoringWeightsSchema.optional(),
  icebreakerLanguage: z.enum(["zh", "en", "de"]).default("zh"),
  useLlmIcebreaker: z.boolean().default(false),
});
export type AccountScoringInput = z.infer<typeof AccountScoringInputSchema>;

export const IcebreakerResultSchema = z.object({
  icebreakerLine: z.string().min(12).max(320),
  language: z.enum(["zh", "en", "de"]),
  targetedBuyerGap: z.string(),
  matchedS0Proofs: z.array(z.string()).default([]),
  evidenceUrls: z.array(z.string()).default([]),
  generatedBy: z.enum(["llm", "deterministic"]),
  passedQualityGate: z.boolean(),
  qualityIssues: z.array(z.string()).default([]),
});
export type IcebreakerResult = z.infer<typeof IcebreakerResultSchema>;

export const AccountScoringResultSchema = z.object({
  rootDomain: z.string(),
  companyName: z.string(),
  totalScore: z.number().min(0).max(100),
  grade: AccountGradeSchema,
  knockedOut: z.boolean(),
  knockoutReasons: z.array(z.string()).default([]),
  boostApplied: z.array(z.object({ label: z.string(), points: z.number() })).default([]),
  feedbackRulesApplied: z.array(z.string()).default([]),
  breakdown: z.object({
    categoryFit: DimensionScoreDetailSchema,
    oemPotential: DimensionScoreDetailSchema,
    volumeFit: DimensionScoreDetailSchema,
    dmuReachability: DimensionScoreDetailSchema,
  }),
  verifiedEvidence: z.array(VerifiedEvidenceClaimSchema).default([]),
  unverifiedEvidenceDropped: z.number().int().nonnegative().default(0),
  icebreaker: IcebreakerResultSchema,
  scoredAt: z.string().datetime(),
});
export type AccountScoringResult = z.infer<typeof AccountScoringResultSchema>;

// ============================================================================
// Agent Lifecycle & Step Record Schemas (PDF #2 Sec 5.1)
// ============================================================================

export const AgentLifecycleStateSchema = z.enum([
  "idle",
  "queued",
  "thinking",
  "calling_tool",
  "streaming_output",
  "waiting_human",
  "paused",
  "completed",
  "degraded",
  "error",
]);
export type AgentLifecycleState = z.infer<typeof AgentLifecycleStateSchema>;

export const AgentRuntimeStatusSchema = z.object({
  agentId: z.enum(["A1", "A2", "A3", "A4", "A5", "A6"]),
  runId: z.string().nullable(),
  state: AgentLifecycleStateSchema,
  activeDomain: z.string().nullable(),
  stepIndex: z.number().int().nonnegative(),
  maxSteps: z.number().int().positive(),
  currentTool: z.string().nullable(),
  actionSummary: z.string().max(160),
  elapsedMs: z.number().int().nonnegative(),
  tokensUsed: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  updatedAt: z.string().datetime(),
});
export type AgentRuntimeStatus = z.infer<typeof AgentRuntimeStatusSchema>;

export const AgentStepRecordSchema = z.object({
  stepId: z.string(),
  seq: z.number().int().positive(),
  agentId: z.enum(["A1", "A2", "A3", "A4", "A5", "A6"]),
  state: AgentLifecycleStateSchema,
  domain: z.string().nullable(),
  thoughtSummary: z.string().max(240),
  toolName: z.string().nullable(),
  toolArgsBrief: z.string().max(200).nullable(),
  toolResultBrief: z.string().max(240).nullable(),
  packetOut: z
    .object({
      toAgent: z.string(),
      label: z.string(),
      count: z.number().int().nonnegative(),
    })
    .optional(),
  writtenFiles: z.array(z.string()).default([]),
  cacheHit: z.boolean().default(false),
  durationMs: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  ts: z.string().datetime(),
});
export type AgentStepRecord = z.infer<typeof AgentStepRecordSchema>;
