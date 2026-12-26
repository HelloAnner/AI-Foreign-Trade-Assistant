import { NextRequest } from "next/server";
import {
  RadarSeveritySchema,
  RadarSignalTypeSchema,
  RadarTargetTypeSchema,
} from "@fta/shared";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["unread", "reviewed", "queued_for_outreach", "dismissed"]);

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const domain = searchParams.get("domain") ?? undefined;
  const rawSeverity = searchParams.get("severity");
  const rawSignal = searchParams.get("signalType");
  const rawTargetType = searchParams.get("targetType");
  const rawStatus = searchParams.get("status");
  const limit = Math.min(200, Math.max(1, Number(searchParams.get("limit") ?? 50) || 50));

  const severity = rawSeverity ? RadarSeveritySchema.safeParse(rawSeverity) : null;
  if (rawSeverity && severity && !severity.success) {
    return jsonError(`Invalid severity: ${rawSeverity}`, 400);
  }
  const signalType = rawSignal ? RadarSignalTypeSchema.safeParse(rawSignal) : null;
  if (rawSignal && signalType && !signalType.success) {
    return jsonError(`Invalid signalType: ${rawSignal}`, 400);
  }
  const targetType = rawTargetType ? RadarTargetTypeSchema.safeParse(rawTargetType) : null;
  if (rawTargetType && targetType && !targetType.success) {
    return jsonError(`Invalid targetType: ${rawTargetType}`, 400);
  }
  if (rawStatus && !ALLOWED_STATUSES.has(rawStatus)) {
    return jsonError(`Invalid status: ${rawStatus}`, 400);
  }

  const radar = await getRadarOrchestrator();
  const alerts = await radar.watchlist.listAlerts({
    domain,
    severity: severity?.success ? severity.data : undefined,
    signalType: signalType?.success ? signalType.data : undefined,
    targetType: targetType?.success ? targetType.data : undefined,
    status: rawStatus as "unread" | "reviewed" | "queued_for_outreach" | "dismissed" | undefined,
    limit,
  });

  return jsonOk({
    ok: true,
    total: alerts.length,
    alerts,
  });
}
