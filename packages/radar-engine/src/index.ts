export {
  normalizeForRadarDiff,
  stripHtmlBoilerplate,
  computeChunkDiff,
  normalizeCooldownEntity,
  computeCooldownDedupKey,
  sha256Hex,
  type NormalizedRadarContent,
  type ChunkDiffResult,
} from "./normalizer.js";

export { CooldownLedger } from "./cooldown-ledger.js";

export {
  adjudicateDiffDeterministic,
  adjudicateSemanticDiff,
  draftRadarOutreachEmail,
  type HistoricalCompanyContext,
  type SemanticDiffAdjudication,
} from "./signal-detector.js";

export {
  buildDefaultSearchSpecs,
  formatExternalHitsAsMarkdown,
  executePublicSignalSearch,
  type ExternalSignalSearchHit,
  type ExternalSignalSearchSpec,
  type ExternalSignalSearchExecutor,
} from "./external-signals.js";

export {
  computeFeishuSignature,
  getSignalLabelZh,
  buildFeishuInteractiveCardPayload,
  buildWeComMarkdownCardPayload,
  resolveWebhookTargets,
  pushRadarAlertCards,
  type ResolvedWebhookTarget,
  type WebhookPushOptions,
} from "./webhook-pusher.js";

export {
  RadarWatchlistService,
  UpsertWatchlistInputSchema,
  PatchWatchlistInputSchema,
  ImportFromCrmInputSchema,
  buildDefaultWatchUrls,
  isWatchlistItemDue,
  newRadarId,
  type UpsertWatchlistInput,
  type PatchWatchlistInput,
  type ImportFromCrmInput,
  type RadarWatchlistOverview,
} from "./watchlist-service.js";

export {
  RadarOrchestrator,
  RadarScheduler,
  type RadarInspectionOptions,
  type RadarInspectionResult,
  type RadarOrchestratorOptions,
} from "./inspector.js";
