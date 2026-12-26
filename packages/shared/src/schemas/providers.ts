import { z } from "zod";

export const LlmProviderKindSchema = z.enum([
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "openrouter",
  "openai_compatible",
]);
export type LlmProviderKind = z.infer<typeof LlmProviderKindSchema>;

export const SearchProviderKindSchema = z.enum([
  "searxng",
  "duckduckgo",
  "deepseek_search",
  "osm_overpass",
  "tinyfish_search",
  "tavily",
  "serper",
  "exa",
  "brave",
]);
export type SearchProviderKind = z.infer<typeof SearchProviderKindSchema>;

export const FetchProviderKindSchema = z.enum([
  "local_http_turndown",
  "tinyfish_fetch",
  "jina",
  "firecrawl",
]);
export type FetchProviderKind = z.infer<typeof FetchProviderKindSchema>;

export const LlmProviderSlotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: LlmProviderKindSchema,
  baseUrl: z.string().url().optional(),
  defaultModel: z.string().min(1),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(100).default(10),
  dailyBudgetUsd: z.number().nonnegative().default(5),
  secretRef: z.string().min(1),
});
export type LlmProviderSlot = z.infer<typeof LlmProviderSlotSchema>;

export const SearchProviderSlotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: SearchProviderKindSchema,
  baseUrl: z.string().url().optional(),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(100).default(10),
  dailyBudgetUsd: z.number().nonnegative().default(3),
  secretRef: z.string().min(1),
});
export type SearchProviderSlot = z.infer<typeof SearchProviderSlotSchema>;

export const FetchProviderSlotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: FetchProviderKindSchema,
  baseUrl: z.string().url().optional(),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(100).default(10),
  dailyBudgetUsd: z.number().nonnegative().default(3),
  secretRef: z.string().min(1),
});
export type FetchProviderSlot = z.infer<typeof FetchProviderSlotSchema>;

export const CloudAgentSlotSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.literal("tinyfish_agent").default("tinyfish_agent"),
  baseUrl: z.string().url().default("https://agent.tinyfish.ai"),
  maxStepsPerSite: z.number().int().min(1).max(15).default(5),
  dailyBudgetUsd: z.number().nonnegative().default(5),
  secretRef: z.string().default("cloudAgent.tinyfish"),
});
export type CloudAgentSlot = z.infer<typeof CloudAgentSlotSchema>;

export const MailAccountConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  fromName: z.string().min(1),
  fromEmail: z.string().email(),
  smtpHost: z.string().min(1),
  smtpPort: z.number().int().min(1).max(65535).default(465),
  smtpSecure: z.boolean().default(true),
  smtpUser: z.string().min(1),
  smtpSecretRef: z.string().min(1),
  imapHost: z.string().optional(),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  imapUser: z.string().optional(),
  imapSecretRef: z.string().optional(),
  dailyLimit: z.number().int().min(1).max(200).default(40),
  minIntervalSec: z.number().int().min(30).max(1800).default(180),
  maxIntervalSec: z.number().int().min(60).max(3600).default(480),
  enabled: z.boolean().default(true),
});
export type MailAccountConfig = z.infer<typeof MailAccountConfigSchema>;

export const NotificationWebhookSlotSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["feishu", "wecom"]),
  label: z.string().min(1),
  enabled: z.boolean().default(true),
  secretRef: z.string().min(1),
  signSecretRef: z.string().min(1).optional(),
});
export type NotificationWebhookSlot = z.infer<typeof NotificationWebhookSlotSchema>;

export const VerifierConfigSchema = z.object({
  reacherEnabled: z.boolean().default(false),
  reacherUrl: z.string().url().default("http://127.0.0.1:8080"),
  reacherSecretRef: z.string().optional(),
  byokEnricher: z.enum(["none", "hunter", "apollo"]).default("none"),
  byokSecretRef: z.string().optional(),
});
export type VerifierConfig = z.infer<typeof VerifierConfigSchema>;

export const RoleModelRoutingSchema = z.object({
  fastFilterSlotId: z.string().optional(),
  deepReasoningSlotId: z.string().optional(),
  outreachDraftSlotId: z.string().optional(),
  boothLiveSlotId: z.string().optional(),
});
export type RoleModelRouting = z.infer<typeof RoleModelRoutingSchema>;

export const ProviderConfigFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  llmSlots: z.array(LlmProviderSlotSchema).default([]),
  roleRouting: RoleModelRoutingSchema.default({}),
  searchSlots: z.array(SearchProviderSlotSchema).default([]),
  fetchSlots: z.array(FetchProviderSlotSchema).default([]),
  cloudAgent: CloudAgentSlotSchema.default({}),
  mailAccounts: z.array(MailAccountConfigSchema).default([]),
  webhooks: z.array(NotificationWebhookSlotSchema).default([]),
  verifier: VerifierConfigSchema.default({}),
  dailyBudgetCapUsd: z.number().nonnegative().default(20),
  updatedAt: z.string().datetime(),
});
export type ProviderConfigFile = z.infer<typeof ProviderConfigFileSchema>;

export const UpsertSecretInputSchema = z.object({
  secretRef: z.string().min(1).max(128).regex(/^[a-zA-Z0-9._-]+$/),
  value: z.string().min(1),
});
export type UpsertSecretInput = z.infer<typeof UpsertSecretInputSchema>;

export const ProviderHealthResultSchema = z.object({
  slotId: z.string(),
  category: z.enum(["llm", "search", "fetch", "cloudAgent", "smtp", "imap", "webhook", "reacher"]),
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  message: z.string(),
  checkedAt: z.string().datetime(),
});
export type ProviderHealthResult = z.infer<typeof ProviderHealthResultSchema>;
