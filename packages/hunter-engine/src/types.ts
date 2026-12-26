import type {
  AccountProfile,
  CompanyProfile,
  FeedbackRule,
  HunterRunConfig,
  IcpProfile,
  QueryPack,
  QueryPackSlot,
  Stage1FilterResult,
  Stage2Qualification,
} from "@fta/shared";

export interface RawSearchHit {
  title: string;
  url: string;
  snippet: string;
  provider: string;
  slotId: string;
  rank: number;
}

export interface CandidateDomain {
  rootDomain: string;
  sampleUrl: string;
  titles: string[];
  snippets: string[];
  providers: string[];
  slots: string[];
  rrfScore: number;
  cachedVerdict?: string;
}

export type PageSlotKind =
  | "home"
  | "products"
  | "about"
  | "statutory"
  | "news"
  | "careers"
  | "pdf_catalog"
  | "cloud_agent";

export interface FetchedPageSnapshot {
  url: string;
  finalUrl: string;
  slot: PageSlotKind;
  slug: string;
  status: "ok" | "cached" | "failed";
  httpStatus?: number;
  provider: string;
  title: string;
  markdown: string;
  internalLinks: string[];
  pdfLinks: string[];
  spaDetected: boolean;
  parkedReason?: string;
  cachedPagePath?: string;
  latencyMs: number;
  costUsd: number;
  error?: string;
}

export interface SiteCrawlResult {
  rootDomain: string;
  websiteUrl: string;
  alive: boolean;
  deadReasonCode?: "dns_failed" | "dead_or_blocked" | "parked_domain";
  deadReasonText?: string;
  dnsLatencyMs: number;
  totalLatencyMs: number;
  fetchMode: "local_http_only" | "cloud_fetch_fallback" | "escalated_tiny_agent";
  pages: FetchedPageSnapshot[];
  spaDetected: boolean;
  pdfLinks: string[];
  cacheHits: number;
  costUsd: number;
}

export interface ResolvedLlmEndpoint {
  slotId: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  apiStyle: "openai-completions" | "anthropic";
}

export interface SearchProviderExecutionOptions {
  slot: QueryPackSlot;
  maxResults: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Pluggable search adapter (used for testing/mocking or custom search providers)
 */
export type CustomSearchExecutor = (
  options: SearchProviderExecutionOptions,
) => Promise<{ provider: string; hits: Array<{ title: string; url: string; snippet: string }>; costUsd?: number }>;

/**
 * Pluggable cloud JS browser escalation adapter (TinyFish TinyAgent or custom)
 */
export interface CloudAgentExtractionResult {
  markdown: string;
  structuredData?: Record<string, unknown>;
  pagesVisited: string[];
  latencyMs: number;
  costUsd: number;
}

export type CustomCloudAgentExecutor = (params: {
  url: string;
  rootDomain: string;
  goal: string;
  category: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}) => Promise<CloudAgentExtractionResult>;

/**
 * Pluggable LLM completion hook (for tests or custom LLM routing)
 */
export type CustomLlmCompleter = (params: {
  role: "fast" | "deep";
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}) => Promise<{ text: string; inputTokens?: number; outputTokens?: number; costUsd?: number }>;

/**
 * Clean seam for D2.2 (wt-contact-score) A3 DMU & Email Verification hook.
 * When D2.5 merges D2.1 + D2.2, D2.2 simply passes its A3 enricher here!
 */
export interface DmuEnrichedContactBrief {
  id: string;
  fullName: string;
  title: string;
  email?: string;
  isRoleAccount?: boolean;
  roleWeight?: number;
  linkedinUrl?: string;
  phone?: string;
  discoveryLayer?: string;
  confidence: number;
  releaseGate: "green_auto" | "yellow_review" | "red_blocked";
  evidence?: {
    sourceUrl: string;
    rawExcerpt: string;
    patternSampleEmail?: string;
  };
  verification?: {
    syntaxOk: boolean;
    disposable: boolean;
    mxValid: boolean;
    mxHost?: string;
    spfValid: boolean;
    dmarcValid: boolean;
    smtpStatus: string;
    byokVerified: boolean;
    checkedAt: string;
  };
}

export interface DmuEnricherResult {
  topDmu?: DmuEnrichedContactBrief;
  contacts?: DmuEnrichedContactBrief[];
  totalContacts: number;
  gateSummary?: {
    greenAuto: number;
    yellowReview: number;
    redBlocked: number;
    noEmailClues: number;
  };
  dmuReachability?: number;
  updatedIcebreaker?: string;
  costUsd?: number;
  tokensUsed?: number;
}

export type A3DmuEnricherHook = (params: {
  runId: string;
  rootDomain: string;
  profile: AccountProfile;
  qualification: Stage2Qualification;
  crawl: SiteCrawlResult;
  icp: IcpProfile;
  company: CompanyProfile;
  signal?: AbortSignal;
}) => Promise<DmuEnricherResult | null>;

export interface HunterEngineAdapters {
  searchExecutor?: CustomSearchExecutor;
  cloudAgentExecutor?: CustomCloudAgentExecutor;
  llmCompleter?: CustomLlmCompleter;
  a3DmuEnricher?: A3DmuEnricherHook;
  dnsLookup?: (hostname: string, timeoutMs: number) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  fetchFn?: typeof fetch;
  /** Optional override for test base URLs (e.g., mapping domains to local HTTP fixture servers) */
  resolveOriginForDomain?: (rootDomain: string) => string;
  /** Disable env-variable LLM auto-discovery (for hermetic offline tests) */
  disableEnvLlm?: boolean;
}

export interface QualificationContext {
  config: HunterRunConfig;
  icp: IcpProfile;
  company: CompanyProfile;
  feedbackRules: FeedbackRule[];
  queryPack: QueryPack;
}

export interface DomainPipelineOutcome {
  rootDomain: string;
  stage: "step0_cache" | "guard" | "s1_filter" | "s2_judge" | "qualified";
  eliminated?: {
    reasonCode: Stage1FilterResult["reasonCode"];
    reasonText: string;
  };
  stage1?: Stage1FilterResult;
  stage2?: Stage2Qualification;
  account?: AccountProfile;
  dmuVerified?: boolean;
  dmuGreenCount?: number;
  dmuYellowCount?: number;
  costUsd: number;
  tokensUsed?: number;
  cacheHits: number;
  latencyMs: number;
}
