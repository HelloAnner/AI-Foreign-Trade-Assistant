import { NextRequest } from "next/server";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") ?? 20) || 20));
  const radar = await getRadarOrchestrator();
  const runs = await radar.watchlist.listRuns(limit);
  return jsonOk({ ok: true, runs });
}
