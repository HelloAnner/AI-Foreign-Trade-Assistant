/* ==========================================================================
   Scene 1: Keyword Hunter Workbench & Multi-Agent Runtime Protocol Types
   Strictly aligned with WDWNFAXK (子专题一：官网深潜、真买家甄别与邮箱验活设计)
   Sections 01–05: A1–A6 7-State Lifecycle, Dual-Layer Persistence & 12-Event SSE
   ========================================================================== */

export type AgentId = "A1" | "A2" | "A3" | "A4" | "A5" | "A6";

export type AgentLifecycleState =
  | "idle"
  | "queued"
  | "thinking"
  | "calling_tool"
  | "streaming_output"
  | "waiting_human"
  | "paused"
  | "completed"
  | "degraded"
  | "error";

export interface AgentRuntimeStatus {
  agentId: AgentId;
  runId: string | null;
  state: AgentLifecycleState;
  activeDomain: string | null;
  stepIndex: number;
  maxSteps: number;
  currentTool: string | null;
  actionSummary: string;
  elapsedMs: number;
  tokensUsed: number;
  costUsd: number;
  updatedAt: string;
}

export interface AgentPacketEvent {
  id: string;
  seq: number;
  fromAgent: AgentId | "DATA_BUS";
  toAgent: AgentId | "DATA_BUS";
  packetType: "domains" | "qualified_buyer" | "dmu_verified" | "evidence" | "outreach" | "radar";
  label: string;
  count: number;
  artifactPath: string;
  ts: string;
}

export interface AgentStepRecord {
  stepId: string;
  seq: number;
  agentId: AgentId;
  state: AgentLifecycleState;
  domain: string | null;
  thoughtSummary: string;
  toolName: string | null;
  toolArgsBrief: string | null;
  toolResultBrief: string | null;
  packetOut?: {
    toAgent: string;
    label: string;
    count: number;
  };
  writtenFiles: string[];
  cacheHit: boolean;
  durationMs: number;
  costUsd: number;
  ts: string;
}

export interface AgentToolSpec {
  name: string;
  signature: string;
  purpose: string;
  triggerPolicy: string;
}

export interface AgentInspectorSpec {
  agentId: AgentId;
  nameZh: string;
  subtitle: string;
  maxSteps: number;
  defaultState: AgentLifecycleState;
  systemPrompt: string;
  tools: AgentToolSpec[];
}

/* --- Native-Language Query Pack (User Highlight p.5: Avoid Generic English Only) --- */

export interface QueryPackSlot {
  id: string;
  slotLabel: string; // e.g. "Q1 · 德语品牌"
  targetBuyerType: string; // e.g. "欧洲工业品牌商 / 贴牌"
  language: string; // "DE" | "EN" | "FR" | "ES" | "JA" | "AR"
  isNative: boolean;
  query: string;
  channelAnchors: string[];
  negativeOperators: string[];
  enabled: boolean;
}

export type CostRoutingMode = "free_opensource_first" | "commercial_fast_hosted";

export interface HunterRunConfig {
  category: string;
  targetCountry: string; // "DE" | "US" | "FR" | "ES" | "JP" | "AE"
  targetBloc: string; // "DACH" | "USMCA" | "EU-27" | "GCC"
  targetCount: 50 | 100;
  budgetUsd: number;
  routingMode: CostRoutingMode;
  queryPack: QueryPackSlot[];
  negativeOperators: string[];
  engineMode: "auto" | "live_demo";
}

/* --- Funnel & Cost Telemetry --- */

export interface FunnelStats {
  targetCount: number;
  scanned: number;
  cacheHits: number;
  deadKilled: number;
  peersCut: number;
  retailOrDirectoryCut: number;
  escalatedTinyAgent: number;
  qualifiedA: number;
  qualifiedB: number;
  dmuGreenCount: number;
  dmuYellowCount: number;
  spentUsd: number;
  budgetUsd: number;
  cacheSavedPct: number;
  elapsedSec: number;
}

/* --- Left Column ReAct Live Stream & Eliminated Noise --- */

export type StreamLogKind =
  | "system"
  | "thought"
  | "tool_call"
  | "tool_result"
  | "eliminated"
  | "qualified"
  | "dmu"
  | "budget";

export interface StreamLogEntry {
  id: string;
  seq: number;
  kind: StreamLogKind;
  agentId?: AgentId;
  domain?: string;
  step?: number;
  maxSteps?: number;
  title: string;
  detail: string;
  toolName?: string;
  latencyMs?: number;
  cacheHit?: boolean;
  status?: "running" | "ok" | "warn" | "eliminated" | "error";
  reasonCode?: EliminationReasonCode;
  ts: string;
}

export type EliminationReasonCode =
  | "peer_factory"
  | "dead_or_blocked"
  | "b2c_retail"
  | "freight_forwarder"
  | "directory_yellowpage"
  | "cached_eliminated"
  | "irrelevant_category";

export interface EliminatedDomainItem {
  id: string;
  seq: number;
  domain: string;
  companyHint?: string;
  stage: "step0_cache" | "guard_5s" | "s1_fast_filter";
  reasonCode: EliminationReasonCode;
  reasonText: string;
  latencyMs: number;
  cacheHit: boolean;
  sourceUrl?: string;
  feedbackSubmitted?: boolean;
  ts: string;
}

/* --- Right Column Qualified Buyer Cards, Evidence Drawer & DMU --- */

export interface EvidenceClaim {
  id: string;
  field: "channel_tier" | "oem_signal" | "product_fit" | "volume" | "compliance";
  claim: string;
  sourceUrl: string;
  cachedPagePath: string;
  rawExcerpt: string;
  verifiedInCache: boolean;
}

export type DmuDiscoveryLayer =
  | "L1_website_statutory"
  | "L2_open_registry"
  | "L3_public_dmu_search"
  | "L4_pattern_inferred";

export type SmtpVerificationStatus =
  | "valid"
  | "invalid_550"
  | "catch_all"
  | "port25_blocked"
  | "skipped";

export type ReleaseGate = "green_auto" | "yellow_review" | "red_blocked";

export interface BuyerDmuContact {
  id: string;
  fullName: string;
  title: string;
  localizedTitle?: string;
  roleWeight: number; // 0.25 .. 1.00
  email: string;
  isRoleAccount: boolean;
  linkedinUrl?: string;
  phone?: string;
  discoveryLayer: DmuDiscoveryLayer;
  evidence: {
    sourceUrl: string;
    rawExcerpt: string;
    patternSampleEmail?: string;
  };
  verification: {
    syntaxOk: boolean;
    disposable: boolean;
    mxValid: boolean;
    mxHost?: string;
    spfValid: boolean;
    dmarcValid: boolean;
    smtpStatus: SmtpVerificationStatus;
    byokVerified: boolean;
    checkedAt: string;
  };
  confidence: number; // 0..100
  releaseGate: ReleaseGate;
}

export interface QualifiedBuyerCard {
  domain: string;
  companyName: string;
  legalName?: string;
  countryCode: string;
  tradeBloc: string;
  city?: string;
  websiteUrl: string;
  channelTier:
    | "brand_owner"
    | "oem_private_label"
    | "distributor"
    | "wholesaler"
    | "tier1_mfg"
    | "epc";
  channelTierLabel: string;
  tier: "A" | "B";
  scores: {
    categoryFit: number;
    oemPotential: number;
    volumeSignal: number;
    dmuReachability: number;
    total: number;
  };
  scaleLabel: string; // e.g. "120-280 人 · 年采 $3.5M+"
  shippingMode: "FCL 40HQ" | "FCL 20GP" | "LCL / FCL";
  oemSignals: string[];
  certifications: string[];
  vatNumber?: string;
  registrySource?: string;
  registryStatus?: "active" | "verified" | "pending";
  icebreakerLine: string;
  fetchMode: "http_3page_free" | "tiny_fetch_only" | "escalated_tiny_agent";
  cacheHit: boolean;
  evidenceClaims: EvidenceClaim[];
  dmuStatus: "pending" | "verifying" | "ready";
  topDmu?: BuyerDmuContact;
  contacts: BuyerDmuContact[];
  sentToOutreach?: boolean;
  addedToRadar?: boolean;
  flaggedFalsePositive?: boolean;
  qualifiedAt: string;
  justVerifiedDmu?: boolean;
}

/* --- Canonical 12-Event SSE Protocol (WDWNFAXK Table 7) --- */

export type HunterSseEventType =
  | "run.started"
  | "agent.state_changed"
  | "agent.packet_sent"
  | "funnel.stats"
  | "agent.thought"
  | "tool.call"
  | "tool.result"
  | "domain.eliminated"
  | "buyer.qualified"
  | "dmu.verified"
  | "budget.warning"
  | "run.completed";

export interface HunterSseEnvelope<T extends HunterSseEventType = HunterSseEventType, P = Record<string, unknown>> {
  seq: number;
  runId: string;
  ts: string;
  type: T;
  payload: P;
}

export type RunStatus = "idle" | "running" | "paused" | "completed" | "cancelled";

export interface RunSessionSnapshot {
  runId: string;
  status: RunStatus;
  lastSeq: number;
  config: HunterRunConfig;
  funnel: FunnelStats;
  agents: Record<AgentId, AgentRuntimeStatus>;
  agentSteps: Record<AgentId, AgentStepRecord[]>;
  packets: AgentPacketEvent[];
  streamLogs: StreamLogEntry[];
  eliminated: EliminatedDomainItem[];
  buyers: QualifiedBuyerCard[];
  budgetAlert: {
    level: "warn_80pct" | "hard_stop";
    spentUsd: number;
    limitUsd: number;
    message: string;
  } | null;
  startedAt: string | null;
  completedAt: string | null;
  modeUsed: "backend_sse" | "live_demo";
}
