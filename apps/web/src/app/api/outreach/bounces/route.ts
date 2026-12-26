import { NextRequest } from "next/server";
import type { BounceAlertRecord } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const service = await getOutreachService();
    const { searchParams } = new URL(req.url);
    const rootDomain = searchParams.get("rootDomain") || undefined;
    const status = (searchParams.get("status") || undefined) as BounceAlertRecord["status"] | undefined;

    const alerts = await service.listBounceAlerts({ rootDomain, status });
    return jsonOk({
      ok: true,
      count: alerts.length,
      alerts,
    });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
