import { NextRequest } from "next/server";
import { z } from "zod";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchAlertSchema = z.object({
  status: z.enum(["unread", "reviewed", "queued_for_outreach", "dismissed"]),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ alertId: string }> },
) {
  const { alertId } = await context.params;
  const decoded = decodeURIComponent(alertId);
  const radar = await getRadarOrchestrator();

  const alert = await radar.watchlist.getAlert(decoded);
  if (!alert) {
    return jsonError(`Radar alert '${decoded}' not found`, 404);
  }
  const draft = await radar.watchlist.getDraft(alert.draftId);
  return jsonOk({ ok: true, alert, draft });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ alertId: string }> },
) {
  const { alertId } = await context.params;
  const decoded = decodeURIComponent(alertId);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = PatchAlertSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const radar = await getRadarOrchestrator();
  const updated = await radar.watchlist.updateAlert(decoded, { status: parsed.data.status });
  if (!updated) {
    return jsonError(`Radar alert '${decoded}' not found`, 404);
  }

  return jsonOk({ ok: true, alert: updated });
}
