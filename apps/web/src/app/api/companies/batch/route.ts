import { NextRequest } from "next/server";
import { BatchAccountActionRequestSchema } from "@fta/csv-crm";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = BatchAccountActionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const hub = await getCustomerHubService();
  const result = await hub.executeBatchAction(parsed.data);
  return jsonOk({ ok: true, ...result });
}
