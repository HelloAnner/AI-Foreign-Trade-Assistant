import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import {
  AccountScoringInputSchema,
  evaluateAccountScoreAndIcebreaker,
} from "@fta/contact-score";
import { resolveLlmConfig } from "@fta/s0-playbook";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const ScoreBodySchema = AccountScoringInputSchema.extend({
  persistToDb: z.boolean().default(true),
});

/**
 * POST /api/contacts/score
 * Runs transparent 4-dimension A/B/C/D scoring, anti-hallucination evidence check,
 * and S0-anchored 1-sentence icebreaker generation.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = ScoreBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const llmConfig = parsed.data.useLlmIcebreaker ? await resolveLlmConfig() : null;

  const scoring = await evaluateAccountScoreAndIcebreaker({
    input: parsed.data,
    dataDir: runtime.dataDir,
    llmConfig,
  });

  if (parsed.data.persistToDb) {
    await runtime.db.upsertAccount({
      rootDomain: scoring.rootDomain,
      companyName: scoring.companyName,
      countryCode: parsed.data.countryCode,
      tradeBloc: parsed.data.tradeBloc,
      channelTier: parsed.data.channelTier,
      grade: scoring.grade,
      status: scoring.knockedOut ? "disqualified" : "qualified",
      disqualifyReason: scoring.knockedOut ? scoring.knockoutReasons.join("; ") : undefined,
      score: {
        total: scoring.totalScore,
        categoryFit: scoring.breakdown.categoryFit.raw,
        oemPotential: scoring.breakdown.oemPotential.raw,
        volumeFit: scoring.breakdown.volumeFit.raw,
        dmuReachability: scoring.breakdown.dmuReachability.raw,
      },
      icebreakerReason: scoring.icebreaker.icebreakerLine,
      productCategories: parsed.data.products,
      certifications: parsed.data.certifications,
    });

    runtime.eventBus.publish({
      type: "account.updated",
      topic: "companies",
      rootDomain: scoring.rootDomain,
      agentId: "A3",
      data: {
        domain: scoring.rootDomain,
        grade: scoring.grade,
        totalScore: scoring.totalScore,
        icebreakerLine: scoring.icebreaker.icebreakerLine,
      },
    });
  }

  return jsonOk({ ok: true, scoring });
}
