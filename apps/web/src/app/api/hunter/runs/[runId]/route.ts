import { NextRequest } from "next/server";
import { getHunterOrchestrator } from "@/lib/hunter-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  const hunter = await getHunterOrchestrator();
  const snapshot = await hunter.getRunSnapshot(decodeURIComponent(runId));
  if (!snapshot) {
    return jsonError(`Hunter run '${runId}' not found`, 404);
  }
  return jsonOk({ ok: true, ...snapshot });
}
