import { z } from "zod";

export const AgentIdSchema = z.enum(["A1", "A2", "A3", "A4", "A5", "A6", "S0"]);
export type AgentId = z.infer<typeof AgentIdSchema>;

export const TaskTypeSchema = z.enum([
  "A1_discovery",
  "A2_qualifier",
  "A3_dmu_verify",
  "A4_booth_live",
  "A5_radar_scan",
  "A6_outreach",
  "s0_parse_catalog",
  "s0_reverse_icp",
  "provider_health_check",
  "generic",
]);
export type TaskType = z.infer<typeof TaskTypeSchema>;

export const TaskStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskBudgetSchema = z.object({
  maxSteps: z.number().int().min(1).max(30).default(8),
  maxTokens: z.number().int().min(500).max(500_000).default(40_000),
  timeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
});
export type TaskBudget = z.infer<typeof TaskBudgetSchema>;

export const TaskUsageSchema = z.object({
  stepsUsed: z.number().int().nonnegative().default(0),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  cacheHits: z.number().int().nonnegative().default(0),
});
export type TaskUsage = z.infer<typeof TaskUsageSchema>;

export const TaskRecordSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  type: TaskTypeSchema,
  agentId: AgentIdSchema.optional(),
  status: TaskStatusSchema.default("queued"),
  rootDomain: z.string().optional(),
  title: z.string().default(""),
  payload: z.record(z.string(), z.unknown()).default({}),
  result: z.unknown().optional(),
  error: z.string().optional(),
  progress: z.number().min(0).max(100).default(0),
  budget: TaskBudgetSchema.default({}),
  usage: TaskUsageSchema.default({}),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime(),
});
export type TaskRecord = z.infer<typeof TaskRecordSchema>;

export const AgentTraceEntrySchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  agentId: AgentIdSchema,
  rootDomain: z.string().optional(),
  step: z.number().int().nonnegative(),
  kind: z.enum(["thought", "tool_call", "tool_result", "self_repair", "final_output", "error"]),
  toolName: z.string().optional(),
  summary: z.string(),
  payload: z.unknown().optional(),
  tokensDelta: z.number().int().nonnegative().default(0),
  elapsedMs: z.number().int().nonnegative().default(0),
  timestamp: z.string().datetime(),
});
export type AgentTraceEntry = z.infer<typeof AgentTraceEntrySchema>;
