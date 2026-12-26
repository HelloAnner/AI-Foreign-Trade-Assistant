import { NextRequest } from "next/server";
import { getCsvRevivalEngine } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ batchId: string }> },
) {
  const { batchId } = await context.params;
  const engine = await getCsvRevivalEngine();
  const batch = await engine.getBatch(decodeURIComponent(batchId));
  if (!batch) {
    return jsonError(`Import batch '${batchId}' not found`, 404);
  }
  return jsonOk({ ok: true, batch });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ batchId: string }> },
) {
  const { batchId } = await context.params;
  const engine = await getCsvRevivalEngine();
  const batch = await engine.cancelBatch(decodeURIComponent(batchId));
  if (!batch) {
    return jsonError(`Import batch '${batchId}' not found`, 404);
  }
  return jsonOk({ ok: true, batch });
}
