import type { AccountGrade, RadarSignalType, SequenceStatus } from "@fta/shared";

/* ==========================================================================
   D4.3 Frontend Domain Types for:
   - Page 09: 大客户雷达告警中心 UI (/radar)
   - Page 08: 人机协同批量触达审核台 UI (/outreach)
   Aligned with PDF #1 (F4TMC8FR v5) & PDF #3 (VDGS9D6Q v2)
   ========================================================================== */

export type ExtendedRadarSignalType = RadarSignalType | "competitor_anomaly";

export type RadarEntityKind = "key_buyer" | "competitor";

export type RadarHealthState = "healthy_unchanged" | "alert_active" | "cooldown" | "fetch_error";

export type RadarSeverity = "high" | "medium" | "low";

export interface RadarDiffChunk {
  kind: "removed" | "added" | "context";
  text: string;
}

export interface RadarWatchlistEntry {
  id: string;
  rootDomain: string;
  companyName: string;
  countryCode: string;
  countryLabel: string;
  grade: AccountGrade;
  entityKind: RadarEntityKind;
  channelTierLabel: string;
  watchUrls: string[];
  cadenceHours: number;
  active: boolean;
  healthState: RadarHealthState;
  lastCheckedAt: string;
  nextCheckAt: string;
  lastHttpStatus: number;
  lastLatencyMs: number;
  l1HashShortCircuitCount: number;
  l2NoiseFilteredCount: number;
  activeAlertCount: number;
  contentSha256: string;
  historicalContext?: string;
  primaryDmu?: {
    id: string;
    fullName: string;
    title: string;
    email: string;
    whatsapp?: string;
    confidenceScore: number;
  };
  timezone: string;
  preferredLanguage: OutreachLanguage;
}

export interface RadarAlertRecord {
  id: string;
  watchlistId: string;
  rootDomain: string;
  companyName: string;
  countryCode: string;
  countryLabel: string;
  grade: AccountGrade;
  entityKind: RadarEntityKind;
  watchUrl: string;
  sourcePathLabel: string;
  signalType: ExtendedRadarSignalType;
  severity: RadarSeverity;
  headline: string;
  diffSummary: string;
  beforeSnippet: string;
  afterSnippet: string;
  diffChunks: RadarDiffChunk[];
  noiseStrippedNotes: string[];
  historicalNote?: string;
  suggestedOutreachAngle: string;
  suggestedDraftId: string;
  suggestedSubject: string;
  suggestedBody: string;
  suggestedWhatsapp: string;
  suggestedAttachmentIds: string[];
  dedupKey: string;
  cooldownExpiresAt: string;
  feishuStatus: "sent" | "pending" | "failed" | "not_configured";
  wecomStatus: "sent" | "pending" | "failed" | "not_configured";
  feishuNotifiedAt?: string;
  capturedAt: string;
  reviewState: "new" | "queued_to_outreach" | "dismissed";
  queuedDraftId?: string;
  targetDmu: {
    id: string;
    fullName: string;
    title: string;
    email: string;
    whatsapp?: string;
    confidenceScore: number;
  };
  timezone: string;
  preferredLanguage: OutreachLanguage;
}

export interface RadarScanTelemetry {
  lastFullScanAt: string;
  totalMonitored: number;
  keyBuyersCount: number;
  competitorsCount: number;
  pagesScanned24h: number;
  l1ShortCircuitedPct: number;
  l2NoiseFilteredPct: number;
  cooldownDedupCount: number;
  falsePositiveRatePct: number;
  highAlertsCount: number;
  mediumAlertsCount: number;
  feishuDeliveredCount: number;
}

/* ==========================================================================
   Page 08 · Unified Human-in-the-Loop Outreach Review Workbench Types
   ========================================================================== */

export type OutreachScenario = "cold_hunter" | "expo_followup" | "radar_pursuit";

export type OutreachLanguage = "EN" | "DE" | "FR" | "ES" | "AR" | "JA";

export type OutreachPersona = "engineering_consultant" | "founder_direct" | "supply_chain_partner";

export type EmailGateTier = "green_auto" | "yellow_catchall" | "red_blocked";

export type OutreachBoardColumn = "draft_review" | "queued_d0" | "followup_active" | "replied_broken";

export interface OutreachDraftAttachment {
  id: string;
  filename: string;
  language: "EN" | "DE" | "FR" | "ES" | "ZH" | "MULTI";
  assetType: "catalog" | "company_deck" | "test_report" | "price_sheet" | "booth_proposal";
  sizeBytes: number;
  pageCount: number;
  recommendedReason?: string;
}

export interface OutreachTimelineStep {
  stepKey: "D0" | "D3" | "D7" | "D14";
  dayOffset: number;
  angleLabel: string;
  status: "draft" | "scheduled" | "sent" | "cancelled_by_reply" | "failed" | "pending";
  scheduledAt?: string;
  sentAt?: string;
  jitterSec?: number;
  rfcMessageId?: string;
  attachmentNames?: string[];
  channel: "email" | "whatsapp";
}

export interface OutreachReplyThreadMessage {
  id: string;
  direction: "outbound" | "inbound";
  from: string;
  to: string;
  subject: string;
  bodyText: string;
  timestamp: string;
  rfcMessageId?: string;
  intentTag?: "positive_rfq" | "question" | "not_now" | "unsubscribe" | "auto_ooo";
}

export interface OutreachReviewItem {
  id: string;
  sequenceId: string;
  rootDomain: string;
  companyName: string;
  countryCode: string;
  countryLabel: string;
  grade: AccountGrade;
  scenario: OutreachScenario;
  scenarioSourceLabel: string;
  radarAlertId?: string;
  boardColumn: OutreachBoardColumn;
  sequenceStatus: SequenceStatus;
  contactId: string;
  contactName: string;
  contactTitle: string;
  contactEmail: string;
  contactWhatsapp: string;
  emailConfidence: number;
  emailGateTier: EmailGateTier;
  manualApprovedBy?: string;
  manualApprovedAt?: string;
  suppressed: boolean;
  mxValid: boolean;
  timezone: string;
  senderAccountId: string;
  senderEmail: string;
  language: OutreachLanguage;
  persona: OutreachPersona;
  subject: string;
  bodyText: string;
  whatsappScript: string;
  linkedinIcebreaker?: string;
  anchoredFacts: string[];
  attachmentIds: string[];
  customAttachments?: OutreachDraftAttachment[];
  scheduledAt?: string;
  jitterSec?: number;
  steps: OutreachTimelineStep[];
  replyThread?: OutreachReplyThreadMessage[];
  aiReplySuggestion?: string;
  circuitBrokenAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SenderMailboxQuota {
  id: string;
  email: string;
  label: string;
  sentToday: number;
  dailyLimit: number;
  rampStage: string;
  bounceRatePct: number;
  health: "healthy" | "warming" | "cooling";
  nextAvailableInSec: number;
}

export interface AntiAiLintIssue {
  phrase: string;
  category: "cliche" | "word_limit" | "missing_fact";
  suggestion: string;
}

export interface AntiAiLintResult {
  passed: boolean;
  wordCount: number;
  maxWords: number;
  matchedCliches: string[];
  factAnchored: boolean;
  issues: AntiAiLintIssue[];
}

export interface PreSendGateCheck {
  id: "email_gate" | "suppression" | "mx_circuit" | "attachment_size";
  label: string;
  passed: boolean;
  blocking: boolean;
  code?: string;
  detail: string;
}

export interface PreSendGateEvaluation {
  canSend: boolean;
  needsManualConfirm: boolean;
  checks: PreSendGateCheck[];
  totalAttachmentBytes: number;
  maxAttachmentBytes: number;
}
