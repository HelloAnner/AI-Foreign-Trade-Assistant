import { NextRequest } from "next/server";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await context.params;
  const decoded = decodeURIComponent(draftId);
  const radar = await getRadarOrchestrator();

  const draft = await radar.watchlist.getDraft(decoded);
  if (!draft) {
    return jsonError(`Radar draft '${decoded}' not found`, 404);
  }

  const alert = await radar.watchlist.getAlert(draft.alertId);
  return jsonOk({ ok: true, draft, alert });
}
