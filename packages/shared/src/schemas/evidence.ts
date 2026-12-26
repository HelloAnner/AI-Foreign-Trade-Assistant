import { z } from "zod";

export const EvidenceKindSchema = z.enum([
  "official_page",
  "impressum_legal",
  "product_catalog_pdf",
  "registry_record",
  "news_release",
  "expo_card_ocr",
  "custom_proposal",
  "buying_signal",
]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const EvidenceItemSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  kind: EvidenceKindSchema,
  sourceUrl: z.string().optional(),
  cachedPagePath: z.string().optional(),
  title: z.string().default(""),
  excerpt: z.string().min(1),
  matchedDimensions: z.array(z.string()).default([]),
  capturedByAgent: z.enum(["A1", "A2", "A3", "A4", "A5", "A6", "S0", "manual"]).default("A2"),
  sha256: z.string().optional(),
  capturedAt: z.string().datetime(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const EvidenceFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rootDomain: z.string().min(3),
  items: z.array(EvidenceItemSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type EvidenceFile = z.infer<typeof EvidenceFileSchema>;
