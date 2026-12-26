import { z } from "zod";

export const RadarSignalTypeSchema = z.enum([
  "new_product_line",
  "factory_expansion",
  "executive_change",
  "rfq_tender",
  "dual_sourcing",
  "hiring_sourcing",
  "trade_show_announcement",
  "other",
]);
export type RadarSignalType = z.infer<typeof RadarSignalTypeSchema>;

export const RadarWatchlistItemSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  watchUrls: z.array(z.string().url()).min(1),
  cadenceHours: z.number().int().min(1).max(720).default(24),
  active: z.boolean().default(true),
  lastCheckedAt: z.string().datetime().optional(),
  nextCheckAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RadarWatchlistItem = z.infer<typeof RadarWatchlistItemSchema>;

export const RadarWatchlistFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  items: z.array(RadarWatchlistItemSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type RadarWatchlistFile = z.infer<typeof RadarWatchlistFileSchema>;

export const RadarSnapshotSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  watchUrl: z.string().url(),
  contentSha256: z.string(),
  changed: z.boolean().default(false),
  signalType: RadarSignalTypeSchema.optional(),
  severity: z.enum(["low", "medium", "high"]).default("low"),
  diffSummary: z.string().default(""),
  suggestedOutreachAngle: z.string().optional(),
  feishuNotifiedAt: z.string().datetime().optional(),
  capturedAt: z.string().datetime(),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;
