import { z } from "zod";

export const ExpoCardItemSchema = z.object({
  id: z.string().min(1),
  rawImagePath: z.string(),
  voiceNoteTranscript: z.string().optional(),
  extractedName: z.string().optional(),
  extractedTitle: z.string().optional(),
  extractedCompany: z.string().optional(),
  extractedEmail: z.string().optional(),
  extractedPhone: z.string().optional(),
  extractedWebsite: z.string().optional(),
  matchedRootDomain: z.string().optional(),
  mergedExistingAccount: z.boolean().default(false),
  upgradedGrade: z.boolean().default(false),
  customPdfPath: z.string().optional(),
  whatsappScript: z.string().optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  status: z.enum(["pending", "ocr_done", "enriched", "pdf_ready", "failed"]).default("pending"),
  error: z.string().optional(),
});
export type ExpoCardItem = z.infer<typeof ExpoCardItemSchema>;

export const ExpoBatchSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  id: z.string().min(1),
  expoName: z.string().min(1),
  expoDate: z.string(),
  location: z.string().optional(),
  mode: z.enum(["booth_qr_live", "post_expo_batch_ocr"]).default("post_expo_batch_ocr"),
  totalCards: z.number().int().nonnegative().default(0),
  processedCards: z.number().int().nonnegative().default(0),
  mergedExistingCount: z.number().int().nonnegative().default(0),
  upgradedToACount: z.number().int().nonnegative().default(0),
  status: z.enum(["queued", "running", "completed", "failed"]).default("queued"),
  cards: z.array(ExpoCardItemSchema).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ExpoBatch = z.infer<typeof ExpoBatchSchema>;
