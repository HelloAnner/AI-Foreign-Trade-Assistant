import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import {
  EmailVerifierService,
  EmailVerifyRequestSchema,
} from "@fta/contact-score";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const VerifyBodySchema = z.union([
  EmailVerifyRequestSchema,
  z.object({
    emails: z.array(EmailVerifyRequestSchema).min(1).max(100),
  }),
]);

/**
 * POST /api/contacts/verify
 * Runs G1-G4 no-send email verification (Syntax + Disposable + DNS MX/SPF/DMARC + optional Reacher SMTP + 85/55 gate).
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = VerifyBodySchema.safeParse(body);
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

  if ("emails" in parsed.data) {
    const results = await verifier.verifyBatch(parsed.data.emails);
    const summary = {
      total: results.length,
      greenAuto: results.filter((r) => r.gateDecision === "auto_send").length,
      yellowReview: results.filter((r) => r.gateDecision === "manual_review").length,
      redBlocked: results.filter((r) => r.gateDecision === "hard_blocked").length,
    };
    return jsonOk({ ok: true, summary, results });
  }

  const result = await verifier.verify(parsed.data);
  return jsonOk({ ok: true, result });
}
