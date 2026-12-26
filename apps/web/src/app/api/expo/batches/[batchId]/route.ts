import { NextRequest } from "next/server";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ batchId: string }> },
) {
  const { batchId } = await context.params;
  const expo = await getExpoOrchestrator();
  const batch = await expo.getBatch(batchId);
  if (!batch) {
    return jsonError(`Expo batch "${batchId}" not found`, 404);
  }
  return jsonOk({ ok: true, batch });
}
