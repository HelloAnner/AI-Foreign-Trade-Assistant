import { NextRequest } from "next/server";
import { z } from "zod";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PushAlertBodySchema = z.object({
  channels: z.array(z.enum(["feishu", "wecom"])).optional(),
  dryRun: z.boolean().optional(),
  appBaseUrl: z.string().url().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ alertId: string }> },
) {
  const { alertId } = await context.params;
  const decoded = decodeURIComponent(alertId);

  let rawBody: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
  }

  const parsed = PushAlertBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const radar = await getRadarOrchestrator();
  const origin = req.headers.get("origin") || undefined;
  const result = await radar.pushAlertById(decoded, {
    ...parsed.data,
    appBaseUrl: parsed.data.appBaseUrl ?? origin,
  });

  if (!result) {
    return jsonError(`Radar alert '${decoded}' not found`, 404);
  }

  return jsonOk({ ok: true, alert: result.alert, deliveries: result.deliveries });
}
