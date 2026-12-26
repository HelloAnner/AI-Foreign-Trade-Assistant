import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/contacts/[domain]
 * Returns persisted DMU contacts, gate summary, and account scoring/icebreaker summary.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const runtime = await getFtaRuntime();

  const [profile, dmuFile] = await Promise.all([
    runtime.db.getAccount(decoded),
    runtime.db.getDmuContacts(decoded),
  ]);

  if (!profile && dmuFile.contacts.length === 0) {
    return jsonError(`No contacts or account profile found for '${decoded}'`, 404);
  }

  const contacts = dmuFile.contacts;
  const gateSummary = {
    total: contacts.length,
    greenAuto: contacts.filter((c) => c.verification.gateDecision === "auto_send").length,
    yellowReview: contacts.filter((c) => c.verification.gateDecision === "manual_review").length,
    redBlocked: contacts.filter((c) => c.verification.gateDecision === "hard_blocked").length,
  };

  return jsonOk({
    ok: true,
    rootDomain: dmuFile.rootDomain,
    emailPattern: dmuFile.emailPattern ?? null,
    gateSummary,
    contacts,
    accountSummary: profile
      ? {
          companyName: profile.companyName,
          grade: profile.grade,
          score: profile.score,
          icebreakerReason: profile.icebreakerReason,
          registryVerification: profile.registryVerification,
        }
      : null,
  });
}
