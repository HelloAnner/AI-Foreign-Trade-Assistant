import type {
  AccountGrade,
  AccountProfile,
  AccountSource,
  ChannelTier,
  DomainResolutionMethod,
  DmuContact,
  ExhibitorEntry,
  ExpoBatch,
  ExpoCardExtractResult,
  ExpoCardItem,
  ExpoNoteRecord,
  FieldConfidence,
} from "@fta/shared";

export interface RawCardImageInput {
  id?: string;
  fileName?: string;
  mimeType?: string;
  /** Either raw Buffer, base64 string, data URI ("data:image/...;base64,..."), or absolute file path. */
  imageData?: Buffer | string;
  imagePath?: string;
  /** Optional back side of a double-sided business card (sent together in one multimodal turn). */
  backImageData?: Buffer | string;
  backImagePath?: string;
  backMimeType?: string;
  boothNotes?: string;
  voiceNoteTranscript?: string;
  boothNo?: string;
}

export interface NormalizedImageResult {
  buffer: Buffer;
  base64: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  rawSha256: string;
  normalizedSha256: string;
  originalBytes: number;
  normalizedBytes: number;
  width?: number;
  height?: number;
  exifOrientation?: number;
  autoRotated: boolean;
  compressed: boolean;
}

export interface ResolvedVisionSlot {
  slotId: string;
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  apiStyle: "openai-completions" | "anthropic" | "google";
}

export interface RawMultimodalCardPayload {
  fullName?: string;
  title?: string;
  company?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  website?: string;
  countryCode?: string;
  language?: string;
  address?: string;
  boothNo?: string;
  boothNotes?: string;
  confidence?: Partial<FieldConfidence>;
  warnings?: string[];
}

export type VisionCardExtractorHook = (params: {
  cardId: string;
  images: Array<{ data: string; mimeType: string }>;
  expoName: string;
  voiceNoteTranscript?: string;
  boothNotes?: string;
  signal?: AbortSignal;
}) => Promise<{
  visionSlotId: string;
  raw: RawMultimodalCardPayload;
  stepsUsed?: number;
  repaired?: boolean;
}>;

export type DomainSearchFallbackHook = (params: {
  companyName: string;
  countryCode?: string;
  signal?: AbortSignal;
}) => Promise<Array<{ title: string; url: string; snippet?: string }>>;

export interface SiteBackcheckOutcome {
  alive: boolean;
  companyName?: string;
  countryCode?: string;
  channelTier: ChannelTier;
  score: number;
  grade: AccountGrade;
  summary: string;
  icebreakerReason?: string;
  productCategories?: string[];
  certifications?: string[];
  evidenceExcerpts?: Array<{
    title: string;
    sourceUrl?: string;
    excerpt: string;
  }>;
  pages?: Array<{ url: string; slug: string; content: string }>;
}

export type SiteBackcheckHook = (params: {
  rootDomain: string;
  websiteUrl: string;
  companyName: string;
  countryCode: string;
  signal?: AbortSignal;
}) => Promise<SiteBackcheckOutcome>;

export type ExhibitorCloudAgentHook = (params: {
  url: string;
  expoName: string;
  maxSteps: number;
  maxExhibitors: number;
  signal?: AbortSignal;
}) => Promise<
  Array<{
    companyName: string;
    boothNo?: string;
    country?: string;
    category?: string;
    websiteUrl?: string;
    email?: string;
    description?: string;
  }>
>;

export interface ExpoEngineAdapters {
  visionExtractor?: VisionCardExtractorHook;
  domainSearchFallback?: DomainSearchFallbackHook;
  siteBackcheck?: SiteBackcheckHook;
  exhibitorCloudAgent?: ExhibitorCloudAgentHook;
  fetchFn?: typeof fetch;
  dnsLookup?: (
    hostname: string,
    timeoutMs: number,
  ) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  skipEmailVerification?: boolean;
}

export interface CreateCardBatchInput {
  expoName: string;
  expoDate?: string;
  location?: string;
  mode?: "booth_qr_live" | "post_expo_batch_ocr";
  concurrency?: number;
  runS2Backcheck?: boolean;
  cards: RawCardImageInput[];
}

export interface DomainMergeInput {
  batchId: string;
  cardId: string;
  rootDomain: string;
  websiteUrl?: string;
  companyName: string;
  countryCode?: string;
  language?: string;
  source: "expo_booth_qr" | "expo_batch_ocr" | "expo_batch_card" | "expo_exhibitor";
  isExpoFaceToFace: boolean;
  expoName: string;
  expoDate: string;
  boothNo?: string;
  boothNotes?: string;
  voiceNoteTranscript?: string;
  domainResolution: DomainResolutionMethod;
  cardImageBuffer?: Buffer;
  cardImageMimeType?: string;
  customPdfPath?: string;
  contact?: {
    fullName: string;
    title?: string;
    email?: string;
    phone?: string;
    whatsappE164?: string;
    emailConfidence?: number;
  };
  backcheck?: SiteBackcheckOutcome;
  skipEmailVerification?: boolean;
}

export interface DomainMergeResult {
  rootDomain: string;
  account: AccountProfile;
  mergedExistingAccount: boolean;
  upgradedGrade: boolean;
  previousGrade?: AccountGrade;
  newGrade: AccountGrade;
  previousScore?: number;
  newScore: number;
  contact?: DmuContact;
  noteRecord: ExpoNoteRecord;
  savedCardImagePath?: string;
  sourcesAdded: AccountSource[];
}

export interface BoothLiveScanInput {
  expoName: string;
  expoDate?: string;
  location?: string;
  card: RawCardImageInput;
  voiceNoteTranscript?: string;
  boothNotes?: string;
  runS2Backcheck?: boolean;
}

export interface BoothLiveScanResult {
  batch: ExpoBatch;
  card: ExpoCardItem;
  extracted: ExpoCardExtractResult;
  merge?: DomainMergeResult;
  customPdfPath?: string;
  customPdfBytes?: number;
  whatsappScript: string;
  whatsappLink?: string;
  matchedProducts: string[];
  elapsedMs: number;
}

export interface ExhibitorImportInput {
  expoName: string;
  expoDate?: string;
  location?: string;
  url?: string;
  fileName?: string;
  fileBuffer?: Buffer;
  fileBase64?: string;
  maxExhibitors?: number;
  maxPages?: number;
  concurrency?: number;
  runS2Backcheck?: boolean;
}

export interface ExhibitorImportResult {
  batch: ExpoBatch;
  scrapeMode: string;
  escalatedToCloudAgent: boolean;
  totalExtracted: number;
  resolvedDomainCount: number;
  exhibitors: ExhibitorEntry[];
  warnings: string[];
  elapsedMs: number;
}
