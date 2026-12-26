import type { AccountGrade } from "@fta/shared";
import type { OutreachLanguage } from "@/lib/radar-outreach/types";

/* ==========================================================================
   D5.2 Domain Types for:
   1. Page 01 · Command Console Funnel Dashboard (/api/dashboard/overview)
   2. Unified Reply Inbox with AI Intent Classification & 1-Click Draft Adoption
      (/api/inbox & /api/inbox/[threadId]/reply)
   ========================================================================== */

export type FunnelStageId =
  | "scanned"
  | "noise_filtered"
  | "true_buyers"
  | "outreach_sent"
  | "valid_replies"
  | "high_intent";

export interface ConversionFunnelStage {
  id: FunnelStageId;
  label: string;
  shortLabel: string;
  count: number;
  /** Percentage relative to initial scanned pool (0-100) */
  pctOfScanned: number;
  /** Conversion or elimination ratio from previous stage */
  stepRateLabel: string;
  note: string;
  href: string;
  tone: "stone" | "sage" | "cobalt" | "clay" | "fig" | "ink";
  isElimination?: boolean;
}

export interface ActionTodoItem {
  id: string;
  priority: "urgent" | "high" | "normal";
  category: "high_intent_reply" | "radar_alert" | "draft_review" | "catchall_verify" | "expo_followup";
  categoryLabel: string;
  title: string;
  subtitle: string;
  companyName: string;
  domain: string;
  contactEmail?: string;
  metaTag: string;
  href: string;
  ctaLabel: string;
  timestamp: string;
}

export interface LiveActivityItem {
  id: string;
  kind: "imap_reply" | "radar_alert" | "expo_pdf" | "hunter_buyer" | "outreach_sent" | "cache_saved";
  badge: string;
  title: string;
  detail: string;
  domain?: string;
  contactEmail?: string;
  href: string;
  timestamp: string;
  tone: "cobalt" | "clay" | "sage" | "fig" | "amber" | "neutral";
}

export interface ExpoChannelRoiRow {
  id: "keyword_hunter" | "expo_ocr_qr" | "csv_revival" | "radar_pursuit";
  channelLabel: string;
  shortLabel: string;
  leadsTotal: number;
  gradeABCount: number;
  mergedUpgradeCount: number;
  repliedCount: number;
  highIntentCount: number;
  avgCostUsdPerBuyer: number;
  conversionPct: number;
  highlightNote: string;
  href: string;
  accentHex: string;
}

export interface ExpoHeroMetrics {
  expoBatchName: string;
  cardsScanned: number;
  batchDurationLabel: string;
  booth55sProposals: number;
  multiSourceUpgrades: number;
  exhibitorCatalogMerged: number;
  estimatedPipelineUsd: number;
  roiMultipleLabel: string;
}

export interface DashboardOverviewData {
  dataMode: "live" | "hybrid" | "demo";
  generatedAt: string;
  kpis: {
    totalScanned: number;
    cacheHitSavedCount: number;
    cacheSavedUsd: number;
    costPer100SitesUsd: number;
    trueBuyersAB: number;
    totalAccounts: number;
    dmuGreenRatePct: number;
    outreachSentCount: number;
    pendingDraftCount: number;
    hardBounceRatePct: number;
    validRepliesCount: number;
    highIntentCount: number;
    activeRadarAlerts: number;
    monitoredWatchlistCount: number;
    unreadInboxCount: number;
  };
  funnel: ConversionFunnelStage[];
  todos: ActionTodoItem[];
  activities: LiveActivityItem[];
  channelRoi: ExpoChannelRoiRow[];
  expoMetrics: ExpoHeroMetrics;
  featuredBuyers: Array<{
    companyName: string;
    rootDomain: string;
    countryLabel: string;
    grade: AccountGrade;
    roleLabel: string;
    dmuName: string;
    dmuTitle: string;
    email: string;
    confidence: number;
    statusLabel: string;
    statusTone: "cobalt" | "clay" | "sage" | "amber";
    href: string;
  }>;
}

/* ==========================================================================
   Unified Reply Inbox Types (S5 IMAP Circuit-Breaker + AI Intent Classification)
   ========================================================================== */

export type InboxIntentCategory =
  | "positive_rfq"
  | "question"
  | "not_now"
  | "auto_ooo"
  | "unsubscribe"
  | "bounce";

export type InboxThreadStatus = "needs_reply" | "replied" | "auto_handled" | "archived";

export interface UnifiedInboxMessage {
  id: string;
  direction: "outbound" | "inbound";
  from: string;
  to: string;
  subject: string;
  bodyText: string;
  timestamp: string;
  rfcMessageId?: string;
  inReplyTo?: string;
  stepTag?: "D0" | "D3" | "D7" | "D14" | "MANUAL_REPLY";
  attachments?: string[];
}

export interface AiReplyDraftVariant {
  id: string;
  label: string;
  tone: "engineering_consultant" | "founder_direct" | "localized_native";
  language: OutreachLanguage;
  subject: string;
  bodyText: string;
  recommendedAttachments: string[];
  reasoningSummary: string;
}

export interface UnifiedInboxThread {
  id: string;
  sequenceId: string;
  rootDomain: string;
  companyName: string;
  countryCode: string;
  countryLabel: string;
  grade: AccountGrade;
  sourceLabel: string;
  contactId: string;
  contactName: string;
  contactTitle: string;
  contactEmail: string;
  contactWhatsapp?: string;
  senderEmail: string;
  intent: InboxIntentCategory;
  intentConfidence: number;
  intentSummaryZh: string;
  status: InboxThreadStatus;
  unread: boolean;
  /** IMAP 90s circuit breaker audit */
  circuitBroken: boolean;
  circuitBrokenAt: string;
  imapLatencySec: number;
  cancelledSteps: Array<"D3" | "D7" | "D14">;
  feishuPushed: boolean;
  feishuPushedAt?: string;
  /** Bounce fallback or suppression auto-action */
  autoActionNote?: string;
  backupDmuSuggestion?: {
    fullName: string;
    title: string;
    email: string;
    confidenceScore: number;
    switched?: boolean;
  };
  suppressionSynced?: boolean;
  lastMessageAt: string;
  messages: UnifiedInboxMessage[];
  aiDrafts: AiReplyDraftVariant[];
  adoptedDraftId?: string;
  whatsappQuickReply?: string;
  dataOrigin: "live_imap" | "demo_showcase";
}

export interface InboxCountsSummary {
  total: number;
  unread: number;
  needsReply: number;
  byIntent: Record<InboxIntentCategory, number>;
}
