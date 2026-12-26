import { z } from "zod";
import { ChannelTierSchema, TradeBlocSchema } from "./accounts.js";

/**
 * Unified 7-state (+ error/paused/degraded) Agent Lifecycle State Machine
 * Spec: PDF #2 (WDWNFAXK) §5.1 & PDF #1 (F4TMC8FR) §3.4
 */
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

export const CoreAgentIdSchema = z.enum(["A1", "A2", "A3", "A4", "A5", "A6"]);
export type CoreAgentId = z.infer<typeof CoreAgentIdSchema>;

/**
 * Layer 1 hot snapshot: data/runtime/agents/<agentId>/status.json
 * Atomically overwritten on every state transition so Hero Canvas restores in <50ms.
 */
export const AgentRuntimeStatusSchema = z.object({
  agentId: CoreAgentIdSchema,
  runId: z.string().nullable().default(null),
  state: AgentLifecycleStateSchema.default("idle"),
  activeDomain: z.string().nullable().default(null),
  stepIndex: z.number().int().nonnegative().default(0),
  maxSteps: z.number().int().positive().default(8),
  currentTool: z.string().nullable().default(null),
  actionSummary: z.string().max(200).default("待命中"),
  elapsedMs: z.number().int().nonnegative().default(0),
  tokensUsed: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  updatedAt: z.string().datetime(),
});
export type AgentRuntimeStatus = z.infer<typeof AgentRuntimeStatusSchema>;

/**
 * Layer 2 full step audit log: data/runs/<runId>/agent-steps/<agentId>.jsonl
 * Append-only JSONL driving the Agent Inspector Modal.
 */
export const AgentStepRecordSchema = z.object({
  stepId: z.string().min(1),
  seq: z.number().int().positive(),
  agentId: CoreAgentIdSchema,
  state: AgentLifecycleStateSchema,
  domain: z.string().nullable().default(null),
  thoughtSummary: z.string().max(400),
  toolName: z.string().nullable().default(null),
  toolArgsBrief: z.string().max(300).nullable().default(null),
  toolResultBrief: z.string().max(400).nullable().default(null),
  packetOut: z
    .object({
      toAgent: z.string(),
      label: z.string(),
      count: z.number().int().nonnegative(),
    })
    .optional(),
  writtenFiles: z.array(z.string()).default([]),
  cacheHit: z.boolean().default(false),
  durationMs: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  ts: z.string().datetime(),
});
export type AgentStepRecord = z.infer<typeof AgentStepRecordSchema>;

/**
 * 12-Event Strong SSE Protocol (PDF #2 WDWNFAXK Table 7)
 * Shared by Page 01 Hero Command Canvas and Page 04 Hunter Workbench.
 */
export const HunterSseEventTypeSchema = z.enum([
  "run.started",
  "agent.state_changed",
  "agent.packet_sent",
  "funnel.stats",
  "agent.thought",
  "tool.call",
  "tool.result",
  "domain.eliminated",
  "buyer.qualified",
  "dmu.verified",
  "budget.warning",
  "run.completed",
]);
export type HunterSseEventType = z.infer<typeof HunterSseEventTypeSchema>;

export const HunterSseEnvelopeSchema = z.object({
  seq: z.number().int().positive(),
  runId: z.string().min(1),
  ts: z.string().datetime(),
  type: HunterSseEventTypeSchema,
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type HunterSseEnvelope = z.infer<typeof HunterSseEnvelopeSchema>;

/**
 * Multi-Language Query Pack (PDF #2 WDWNFAXK §2.1 & Table 3)
 * Directly honors user highlight: never use generic English alone for non-English industrial markets.
 */
export const QueryPackSlotSchema = z.object({
  slotId: z.string().min(1), // e.g. Q1_native_brand, Q2_native_distributor, Q3_native_epc, Q4_english_bilingual, Q5_map_cluster
  buyerTarget: z.string().min(1),
  language: z.string().min(2).max(10),
  channel: z.enum(["web", "map"]).default("web"),
  query: z.string().min(2),
  nativeTerms: z.array(z.string()).default([]),
  channelAnchors: z.array(z.string()).default([]),
  negativeOperators: z.array(z.string()).default([]),
  regionHint: z.string().optional(),
});
export type QueryPackSlot = z.infer<typeof QueryPackSlotSchema>;

export const QueryPackSchema = z.object({
  categoryInput: z.string().min(1),
  countryCode: z.string().min(2).max(3),
  tradeBloc: TradeBlocSchema,
  primaryLanguage: z.string().min(2).max(10),
  slots: z.array(QueryPackSlotSchema).min(1),
  generatedBy: z.enum(["llm", "lexicon", "hybrid"]).default("lexicon"),
  generatedAt: z.string().datetime(),
});
export type QueryPack = z.infer<typeof QueryPackSchema>;

/**
 * Anti-hallucination evidence claim verified against cached Markdown pages.
 */
export const HunterEvidenceClaimSchema = z.object({
  field: z.enum(["channel_tier", "oem_signal", "product_fit", "volume", "compliance"]),
  claim: z.string().min(4).max(240),
  sourceUrl: z.string().url(),
  rawExcerpt: z.string().min(8).max(320),
  verifiedInCache: z.boolean(),
  cachedPagePath: z.string().optional(),
});
export type HunterEvidenceClaim = z.infer<typeof HunterEvidenceClaimSchema>;

/**
 * Stage 1 Fast Coarse Filter output
 */
export const Stage1ReasonCodeSchema = z.enum([
  "qualified_candidate",
  "spa_needs_escalation",
  "dead_or_blocked",
  "parked_domain",
  "dns_failed",
  "peer_factory",
  "b2c_retail",
  "freight_forwarder",
  "directory_noise",
  "irrelevant_category",
  "feedback_rule_knockout",
  "cached_eliminated",
]);
export type Stage1ReasonCode = z.infer<typeof Stage1ReasonCodeSchema>;

export const Stage1FilterResultSchema = z.object({
  rootDomain: z.string().min(3),
  decision: z.enum(["reject", "pass_static", "escalate_js"]),
  reasonCode: Stage1ReasonCodeSchema,
  reasonText: z.string().min(1).max(280),
  confidence: z.number().min(0).max(100),
  spaDetected: z.boolean().default(false),
  pdfUrls: z.array(z.string()).default([]),
  judgeMode: z.enum(["rule_guard", "fast_llm", "heuristic"]).default("heuristic"),
  costUsd: z.number().nonnegative().default(0),
  tokensUsed: z.number().int().nonnegative().default(0),
});
export type Stage1FilterResult = z.infer<typeof Stage1FilterResultSchema>;

/**
 * Stage 2 Deep Judge output contract (PDF #2 WDWNFAXK §3.3)
 */
export const Stage2QualificationSchema = z.object({
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  legalName: z.string().optional(),
  countryCode: z.string().min(2).max(3),
  vatNumber: z.string().nullable().default(null),
  channelTier: ChannelTierSchema,
  scores: z.object({
    categoryFit: z.number().min(0).max(100),
    oemPotential: z.number().min(0).max(100),
    volumeSignal: z.number().min(0).max(100),
    dmuReachability: z.number().min(0).max(100),
    total: z.number().min(0).max(100),
  }),
  tier: z.enum(["A", "B", "C", "D"]),
  summary: z.string().default(""),
  icebreakerLine: z.string().min(10).max(320),
  productCategories: z.array(z.string()).default([]),
  certifications: z.array(z.string()).default([]),
  evidenceClaims: z.array(HunterEvidenceClaimSchema).min(1),
  fetchMode: z.enum(["local_http_only", "cloud_fetch_fallback", "escalated_tiny_agent"]),
  disqualifyReason: z.string().optional(),
  judgeMode: z.enum(["deep_llm", "pi_agent", "heuristic"]).default("heuristic"),
  costUsd: z.number().nonnegative().default(0),
  tokensUsed: z.number().int().nonnegative().default(0),
  updatedAt: z.string().datetime(),
});
export type Stage2Qualification = z.infer<typeof Stage2QualificationSchema>;

export const HunterRoutingModeSchema = z.enum(["free_oss_first", "commercial_fast"]);
export type HunterRoutingMode = z.infer<typeof HunterRoutingModeSchema>;

export const HunterRunConfigSchema = z.object({
  category: z.string().min(1).max(160),
  countryCode: z.string().min(2).max(3).default("DE"),
  countryName: z.string().optional(),
  tradeBloc: TradeBlocSchema.optional(),
  targetCount: z.number().int().min(1).max(150).default(50),
  budgetUsd: z.number().positive().max(100).default(1.0),
  routingMode: HunterRoutingModeSchema.default("free_oss_first"),
  maxConcurrency: z.number().int().min(1).max(16).default(8),
  enableEscalation: z.boolean().default(true),
  maxEscalationRatio: z.number().min(0).max(0.5).default(0.15),
  bypassCache: z.boolean().default(false),
  seedDomains: z.array(z.string()).optional(), // Optional override/testing candidate domains
});
export type HunterRunConfig = z.infer<typeof HunterRunConfigSchema>;

export const HunterFunnelStatsSchema = z.object({
  discoveredRaw: z.number().int().nonnegative().default(0),
  candidatesTotal: z.number().int().nonnegative().default(0),
  scanned: z.number().int().nonnegative().default(0),
  cacheHits: z.number().int().nonnegative().default(0),
  deadKilled: z.number().int().nonnegative().default(0),
  peersCut: z.number().int().nonnegative().default(0),
  retailOrDirectoryCut: z.number().int().nonnegative().default(0),
  escalatedJs: z.number().int().nonnegative().default(0),
  qualifiedA: z.number().int().nonnegative().default(0),
  qualifiedB: z.number().int().nonnegative().default(0),
  qualifiedC: z.number().int().nonnegative().default(0),
  disqualifiedD: z.number().int().nonnegative().default(0),
  dmuVerified: z.number().int().nonnegative().default(0),
  dmuGreenCount: z.number().int().nonnegative().default(0),
  dmuYellowCount: z.number().int().nonnegative().default(0),
  tokensUsed: z.number().int().nonnegative().default(0),
  spentUsd: z.number().nonnegative().default(0),
});
export type HunterFunnelStats = z.infer<typeof HunterFunnelStatsSchema>;

export const HunterRunStatusSchema = z.enum([
  "queued",
  "running",
  "paused",
  "completed",
  "cancelled",
  "failed",
]);
export type HunterRunStatus = z.infer<typeof HunterRunStatusSchema>;

export const HunterEliminatedDomainSchema = z.object({
  rootDomain: z.string(),
  stage: z.enum(["step0_cache", "guard", "s1_filter", "s2_judge"]),
  reasonCode: Stage1ReasonCodeSchema,
  reasonText: z.string(),
  latencyMs: z.number().int().nonnegative().default(0),
  at: z.string().datetime(),
});
export type HunterEliminatedDomain = z.infer<typeof HunterEliminatedDomainSchema>;

export const HunterRunStateSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  runId: z.string().min(1),
  status: HunterRunStatusSchema.default("queued"),
  config: HunterRunConfigSchema,
  queryPack: QueryPackSchema.nullable().default(null),
  funnel: HunterFunnelStatsSchema.default({}),
  pauseReason: z.string().optional(),
  error: z.string().optional(),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime(),
});
export type HunterRunState = z.infer<typeof HunterRunStateSchema>;

export const HunterCheckpointSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  runId: z.string().min(1),
  candidateDomains: z.array(z.string()).default([]),
  completedDomains: z.array(z.string()).default([]),
  pendingDomains: z.array(z.string()).default([]),
  qualifiedDomains: z.array(z.string()).default([]),
  eliminated: z.array(HunterEliminatedDomainSchema).default([]),
  escalationCount: z.number().int().nonnegative().default(0),
  spentUsd: z.number().nonnegative().default(0),
  budgetWarned80: z.boolean().default(false),
  updatedAt: z.string().datetime(),
});
export type HunterCheckpoint = z.infer<typeof HunterCheckpointSchema>;
