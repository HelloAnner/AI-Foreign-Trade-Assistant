import type { AccountGrade, AccountSource, ChannelTier, TradeBloc } from "@fta/shared";

/* ==========================================================================
   D3.3 Shared Domain Types — Expo Card Wall, Exhibitor Import, CSV Revival
   & Customer Asset Hub 360° (Aligned with VDGS9D6Q v2 & F4TMC8FR v5)
   ========================================================================== */

export type ExtendedSourceOrigin =
  | AccountSource
  | "expo_batch_card"
  | "expo_exhibitor";

export type DomainResolutionMethod =
  | "card_url"
  | "email_domain"
  | "search_fallback"
  | "unresolved";

export type ExpoCardPipelineStage =
  | "queued"
  | "normalizing"
  | "vision_extracting"
  | "domain_resolving"
  | "enriching"
  | "ready"
  | "duplicate_skipped"
  | "failed";

export interface FieldConfidence {
  fullName: number;
  title: number;
  company: number;
  email: number;
  phoneOrWhatsapp: number;
  website: number;
}

export interface ExpoCardFields {
  fullName: string;
  title: string;
  company: string;
  email: string;
  phoneOrWhatsapp: string;
  whatsappE164: string;
  website: string;
  countryCode: string;
  language: string;
}

export interface ExpoCardRecord {
  cardId: string;
  fileName: string;
  thumbnailUrl: string;
  imageSha256: string;
  skewAngleDeg: number;
  glareWarning?: boolean;
  visionSlotId: string;
  stage: ExpoCardPipelineStage;
  fields: ExpoCardFields;
  confidence: FieldConfidence;
  needsQuickFix: boolean;
  quickFixedByHuman: boolean;
  domainResolution: DomainResolutionMethod;
  resolvedRootDomain: string;
  boothNotes: string;
  boothNo?: string;
  grade: AccountGrade;
  previousGrade?: AccountGrade;
  score: number;
  previousScore?: number;
  mergedExisting: boolean;
  upgradedGrade: boolean;
  existingSources: ExtendedSourceOrigin[];
  channelTierLabel: string;
  whatsappScript: string;
  pushedToOutreach: boolean;
  addedToRadar: boolean;
  elapsedMs: number;
  error?: string;
}

export interface ExpoBatchSummary {
  batchId: string;
  expoName: string;
  expoDate: string;
  concurrency: number;
  visionSlotName: string;
  startedAt: string;
  elapsedMs: number;
  status: "idle" | "running" | "completed";
}

export interface ExhibitorRow {
  id: string;
  companyName: string;
  boothNo: string;
  countryCode: string;
  countryLabel: string;
  category: string;
  websiteUrl: string;
  rootDomain: string;
  domainSource: "directory_listed" | "search_enriched" | "unresolved";
  matchedExisting: boolean;
  existingGrade?: AccountGrade;
  selected: boolean;
  enrichmentStatus: "pending" | "queued" | "enriched";
  estimatedGrade?: AccountGrade;
}

export interface BoothTokenRecord {
  jti: string;
  expoName: string;
  boothNo?: string;
  createdAt: string;
  expiresAt: string;
  revoked: boolean;
  token?: string;
}

/* --- Page 06: CSV / Customs Dead-List Revival --- */

export type StandardCsvField =
  | "companyName"
  | "websiteUrl"
  | "email"
  | "contactName"
  | "countryCode"
  | "volumeSignal"
  | "hsCode"
  | "notes"
  | "ignore";

export interface CsvColumnMappingItem {
  sourceHeader: string;
  targetField: StandardCsvField;
  confidence: number;
  sampleValues: string[];
}

export interface CsvParsedTable {
  fileName: string;
  encodingUsed: "utf-8" | "gb18030";
  bomDetected: boolean;
  delimiter: "," | "\t" | ";";
  headers: string[];
  rows: string[][];
}

export type CsvRevivalDisposition =
  | "revived_buyer"
  | "merged_upgrade"
  | "cache_skipped"
  | "eliminated";

export interface CsvRevivalRecord {
  id: string;
  rootDomain: string;
  companyName: string;
  websiteUrl: string;
  countryCode: string;
  tradeBloc: TradeBloc;
  contactName: string;
  email: string;
  emailConfidence: number;
  shipmentCount: number;
  volumeSignal: string;
  hsCodes: string[];
  notes: string;
  disposition: CsvRevivalDisposition;
  grade: AccountGrade;
  previousGrade?: AccountGrade;
  totalScore: number;
  channelTier: ChannelTier;
  channelTierLabel: string;
  reason: string;
  cacheHitSavedUsd: number;
  mergedSources: ExtendedSourceOrigin[];
  selected: boolean;
}

/* --- Page 07: Customer Asset Hub & 360° --- */

export interface CustomerDmuSummary {
  id: string;
  fullName: string;
  title: string;
  department?: string;
  email?: string;
  whatsapp?: string;
  discoveryLevel: string;
  dmuPriority: string;
  dmuScore: number;
  confidenceScore: number;
  gateDecision: "auto_send" | "manual_review" | "hard_blocked";
  isCatchAll?: boolean;
  notes?: string;
}

export interface CustomerEvidenceNote {
  id: string;
  kind: string;
  title: string;
  excerpt: string;
  sourceUrl?: string;
  capturedByAgent: string;
  capturedAt: string;
  verifiedInCache?: boolean;
}

export interface CustomerRadarEvent {
  id: string;
  signalType: string;
  severity: "high" | "medium";
  summary: string;
  diffExcerpt: string;
  sourceUrl?: string;
  capturedAt: string;
}

export interface CustomerOutreachMessage {
  id: string;
  direction: "outbound" | "inbound";
  stepLabel: string;
  subject: string;
  preview: string;
  status: string;
  timestamp: string;
}

export interface CustomerAssetRecord {
  rootDomain: string;
  companyName: string;
  legalName?: string;
  websiteUrl: string;
  countryCode: string;
  countryLabel: string;
  tradeBloc: TradeBloc;
  city?: string;
  preferredLanguage: string;
  timezone: string;
  channelTier: ChannelTier;
  channelTierLabel: string;
  grade: AccountGrade;
  previousGrade?: AccountGrade;
  mergedUpgraded: boolean;
  upgradeNote?: string;
  score: {
    total: number;
    categoryFit: number;
    oemPotential: number;
    volumeFit: number;
    dmuReachability: number;
  };
  sources: ExtendedSourceOrigin[];
  status: string;
  summary: string;
  icebreakerReason: string;
  productCategories: string[];
  hsCodes: string[];
  certifications: string[];
  incotermsPreference: string[];
  shippingMode: "LCL" | "FCL" | "BOTH" | "UNKNOWN";
  estimatedAnnualVolumeUsd?: string;
  registryBadge?: string;
  tags: string[];
  boothNotes?: string;
  expoName?: string;
  customProposalPdf?: string;
  dmuContacts: CustomerDmuSummary[];
  evidence: CustomerEvidenceNote[];
  radarSnapshots: CustomerRadarEvent[];
  outreachStatus: "none" | "queued" | "in_progress" | "replied_circuit_broken";
  outreachMessages: CustomerOutreachMessage[];
  inRadarWatchlist: boolean;
  pushedToOutreach: boolean;
  files: string[];
  updatedAt: string;
}
