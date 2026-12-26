import { NextRequest } from "next/server";
import { z } from "zod";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SchedulerActionSchema = z.object({
  action: z.enum(["start", "stop", "tick"]),
  pollIntervalMs: z.number().int().min(5_000).max(3_600_000).optional(),
  dryRunWebhook: z.boolean().optional(),
  useLlm: z.boolean().optional(),
});

export async function GET() {
  const radar = await getRadarOrchestrator();
  const status = await radar.scheduler.getStatus();
  return jsonOk({ ok: true, status });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = SchedulerActionSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const radar = await getRadarOrchestrator();
  let tickResult = null;

  if (parsed.data.action === "start") {
    radar.scheduler.start(parsed.data.pollIntervalMs ?? 60_000);
  } else if (parsed.data.action === "stop") {
    radar.scheduler.stop();
  } else if (parsed.data.action === "tick") {
    tickResult = await radar.scheduler.tickDue({
      dryRunWebhook: parsed.data.dryRunWebhook,
      useLlm: parsed.data.useLlm,
    });
  }

  const status = await radar.scheduler.getStatus();
  return jsonOk({
    ok: true,
    status,
    ...(tickResult ? { run: tickResult.run, alertsCount: tickResult.alerts.length } : {}),
  });
}
