import { NextRequest } from "next/server";
import { AddCompanyNoteRequestSchema } from "@fta/csv-crm";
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

  const parsed = AddCompanyNoteRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const hub = await getCustomerHubService();
  const note = await hub.addCompanyNote(decoded, parsed.data);
  if (!note) {
    return jsonError(`Company workspace '${decoded}' not found`, 404);
  }
  return jsonOk({ ok: true, note }, 201);
}
