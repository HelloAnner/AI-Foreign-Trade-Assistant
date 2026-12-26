import { NextRequest } from "next/server";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  const radar = await getRadarOrchestrator();
  const run = await radar.watchlist.getRun(decodeURIComponent(runId));
  if (!run) {
    return jsonError(`Radar run '${runId}' not found`, 404);
  }
  return jsonOk({ ok: true, run });
}
