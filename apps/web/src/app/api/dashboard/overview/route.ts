import { jsonError, jsonOk } from "@/lib/http";
import { buildDashboardOverview } from "@/lib/dashboard/server-aggregator";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const overview = await buildDashboardOverview();
    return jsonOk({ ok: true, overview });
  } catch (err) {
    return jsonError(`Failed to aggregate command console overview: ${(err as Error).message}`, 500);
  }
}
