import { NextRequest } from "next/server";
import { AccountFeedbackOverrideRequestSchema } from "@fta/csv-crm";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = AccountFeedbackOverrideRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const hub = await getCustomerHubService();
  const result = await hub.submitAccountFeedback(decoded, parsed.data);
  if (!result) {
    return jsonError(`Company workspace '${decoded}' not found`, 404);
  }
  return jsonOk({ ok: true, ...result }, 201);
}
