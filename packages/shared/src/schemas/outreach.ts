import { z } from "zod";

export const SequenceStatusSchema = z.enum([
  "draft_review",
  "queued_throttled",
  "in_progress",
  "replied_circuit_broken",
  "completed",
  "unsubscribed",
  "paused",
]);
export type SequenceStatus = z.infer<typeof SequenceStatusSchema>;

export const SequenceStepStatusSchema = z.enum([
  "pending",
  "scheduled",
  "sent",
  "cancelled_by_reply",
  "failed",
  "skipped",
]);
export type SequenceStepStatus = z.infer<typeof SequenceStepStatusSchema>;

export const SequenceStepSchema = z.object({
  stepKey: z.enum(["D0", "D3", "D7", "D14"]),
  dayOffset: z.number().int().nonnegative(),
  channel: z.enum(["email", "whatsapp"]).default("email"),
  subject: z.string().default(""),
  bodyText: z.string().default(""),
  bodyHtml: z.string().optional(),
  attachmentAssetIds: z.array(z.string()).default([]),
  status: SequenceStepStatusSchema.default("pending"),
  scheduledAt: z.string().datetime().optional(),
  sentAt: z.string().datetime().optional(),
  messageId: z.string().optional(),
  error: z.string().optional(),
});
export type SequenceStep = z.infer<typeof SequenceStepSchema>;

export const OutreachSequenceSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  contactId: z.string().min(1),
  contactEmail: z.string().email(),
  senderAccountId: z.string().optional(),
  status: SequenceStatusSchema.default("draft_review"),
  currentStepIndex: z.number().int().nonnegative().default(0),
  timezone: z.string().default("UTC"),
  sendWindowStart: z.string().default("08:30"),
  sendWindowEnd: z.string().default("17:30"),
  steps: z.array(SequenceStepSchema).default([]),
  circuitBrokenAt: z.string().datetime().optional(),
  circuitBrokenByMessageId: z.string().optional(),
  replyIntent: z.enum(["positive_rfq", "question", "not_now", "unsubscribe", "auto_ooo", "unknown"]).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OutreachSequence = z.infer<typeof OutreachSequenceSchema>;

export const OutreachMessageSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  sequenceId: z.string().optional(),
  contactId: z.string().optional(),
  direction: z.enum(["outbound", "inbound"]),
  channel: z.enum(["email", "whatsapp"]).default("email"),
  from: z.string().min(1),
  to: z.string().min(1),
  subject: z.string().default(""),
  bodyText: z.string().default(""),
  bodyHtml: z.string().optional(),
  rfcMessageId: z.string().optional(),
  inReplyTo: z.string().optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        path: z.string(),
        sizeBytes: z.number().int().nonnegative(),
      }),
    )
    .default([]),
  senderAccountId: z.string().optional(),
  deliveryStatus: z.enum(["queued", "sent", "delivered", "bounced", "received", "failed"]).default("queued"),
  sentOrReceivedAt: z.string().datetime(),
});
export type OutreachMessage = z.infer<typeof OutreachMessageSchema>;
