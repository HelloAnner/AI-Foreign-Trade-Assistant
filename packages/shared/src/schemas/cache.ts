import { z } from "zod";

export const SearchCacheEntrySchema = z.object({
  key: z.string().min(1),
  provider: z.string().min(1),
  query: z.string().min(1),
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string().default(""),
      domain: z.string().optional(),
    }),
  ),
  cachedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type SearchCacheEntry = z.infer<typeof SearchCacheEntrySchema>;

export const PageCacheMetaSchema = z.object({
  key: z.string().min(1),
  url: z.string().url(),
  rootDomain: z.string(),
  provider: z.string(),
  title: z.string().default(""),
  markdownPath: z.string(),
  contentSha256: z.string(),
  cachedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type PageCacheMeta = z.infer<typeof PageCacheMetaSchema>;

export const RegistryCacheEntrySchema = z.object({
  key: z.string().min(1),
  source: z.string().min(1),
  lookupQuery: z.string().min(1),
  data: z.unknown(),
  cachedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type RegistryCacheEntry = z.infer<typeof RegistryCacheEntrySchema>;

export const MxCacheEntrySchema = z.object({
  domain: z.string().min(3),
  mxOk: z.boolean(),
  mxHosts: z.array(z.string()).default([]),
  hasSpf: z.boolean().default(false),
  hasDmarc: z.boolean().default(false),
  isCatchAll: z.boolean().optional(),
  cachedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type MxCacheEntry = z.infer<typeof MxCacheEntrySchema>;

export const ScannedDomainVerdictSchema = z.enum([
  "qualified_buyer",
  "peer_factory",
  "dead_site",
  "directory_noise",
  "b2c_shop",
  "out_of_scope",
]);
export type ScannedDomainVerdict = z.infer<typeof ScannedDomainVerdictSchema>;

export const ScannedDomainEntrySchema = z.object({
  rootDomain: z.string().min(3),
  verdict: ScannedDomainVerdictSchema,
  reason: z.string().default(""),
  source: z.string().default("A1"),
  scannedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type ScannedDomainEntry = z.infer<typeof ScannedDomainEntrySchema>;
