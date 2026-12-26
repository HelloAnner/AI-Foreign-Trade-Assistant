import { z } from "zod";
import { AgentIdSchema } from "./tasks.js";

export const SseEventTypeSchema = z.enum([
  "connected",
  "heartbeat",
  "task.queued",
  "task.started",
  "task.progress",
  "task.completed",
  "task.failed",
  "task.cancelled",
  "agent.step",
  "agent.tool_call",
  "agent.tool_result",
  "agent.self_repair",
  "account.updated",
  "dmu.verified",
  "outreach.sent",
  "outreach.circuit_broken",
  "radar.alert",
  "cache.hit",
]);
export type SseEventType = z.infer<typeof SseEventTypeSchema>;

export const SseEventEnvelopeSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive(),
  topic: z.string().min(1).default("global"),
  type: SseEventTypeSchema,
  timestamp: z.string().datetime(),
  taskId: z.string().optional(),
  rootDomain: z.string().optional(),
  agentId: AgentIdSchema.optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type SseEventEnvelope = z.infer<typeof SseEventEnvelopeSchema>;
