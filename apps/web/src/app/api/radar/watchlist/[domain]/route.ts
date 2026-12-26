import { NextRequest } from "next/server";
import { PatchWatchlistInputSchema } from "@fta/radar-engine";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const radar = await getRadarOrchestrator();

  const item = await radar.runtime.db.getWatchlistItem(decoded);
  if (!item) {
    return jsonError(`Watchlist target '${decoded}' not found`, 404);
  }

  const [snapshots, alerts] = await Promise.all([
    radar.runtime.db.listRadarSnapshots(item.rootDomain),
    radar.watchlist.listAlerts({ domain: item.rootDomain, limit: 30 }),
  ]);

  return jsonOk({
    ok: true,
    item,
    snapshots: snapshots.slice(0, 30),
    alerts,
  });
}

export async function PATCH(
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

  const parsed = PatchWatchlistInputSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const radar = await getRadarOrchestrator();
  const updated = await radar.watchlist.patchWatchlistTarget(decoded, parsed.data);
  if (!updated) {
    return jsonError(`Watchlist target '${decoded}' not found`, 404);
  }

  return jsonOk({ ok: true, item: updated });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const radar = await getRadarOrchestrator();

  const deleted = await radar.watchlist.removeWatchlistTarget(decoded);
  if (!deleted) {
    return jsonError(`Watchlist target '${decoded}' not found`, 404);
  }

  return jsonOk({ ok: true, deleted: true, domain: decoded });
}
