import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import {
  ChannelTierSchema,
  TradeBlocSchema,
} from "@fta/shared";
import {
  ContactScoreEngine,
  EmailVerifierService,
  WebsitePageInputSchema,
} from "@fta/contact-score";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const DiscoverBodySchema = z.object({
  runId: z.string().optional(),
  rootDomain: z.string().min(3),
  companyName: z.string().min(1),
  websiteUrl: z.string().url().optional(),
  countryCode: z.string().min(2).max(3).default("DE"),
  tradeBloc: TradeBlocSchema.optional(),
  channelTier: ChannelTierSchema.default("regional_distributor"),
  pages: z.array(WebsitePageInputSchema).default([]),
  vatNumber: z.string().optional(),
  registrationId: z.string().optional(),
  extraDmuTitles: z.array(z.string()).optional(),
  enableL2Registry: z.boolean().default(true),
  enableL3PublicSearch: z.boolean().default(true),
  enableL4PatternInference: z.boolean().default(true),
  enableByokEnricher: z.boolean().default(true),
  persistToDb: z.boolean().default(true),
});

/**
 * POST /api/contacts/discover
 * Runs A3 L1-L4 DMU extraction & enrichment + optional BYOK Hunter/Apollo + G1-G4 email verification.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = DiscoverBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const providerConfig = await runtime.providers.getRawConfig();
  const reacherApiKey = providerConfig.verifier.reacherSecretRef
    ? (await runtime.vault.getSecret(providerConfig.verifier.reacherSecretRef)) ?? undefined
    : undefined;

  const verifier = new EmailVerifierService({
    cache: runtime.cache,
    reacherEnabled: providerConfig.verifier.reacherEnabled,
    reacherUrl: providerConfig.verifier.reacherUrl,
    reacherApiKey,
  });

  const engine = new ContactScoreEngine({
    dataDir: runtime.dataDir,
    db: runtime.db,
    cache: runtime.cache,
    eventBus: runtime.eventBus,
    providerService: runtime.providers,
    verifier,
  });

  try {
    const discovery = await engine.discoverAndVerifyContacts(parsed.data);
    return jsonOk({ ok: true, discovery });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
