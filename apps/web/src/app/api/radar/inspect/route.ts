import { NextRequest } from "next/server";
import { z } from "zod";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const InspectRequestSchema = z.object({
  domains: z.array(z.string().min(3)).optional(),
  dueOnly: z.boolean().optional(),
  includeSearchSignals: z.boolean().optional(),
  useLlm: z.boolean().optional(),
  dryRunWebhook: z.boolean().optional(),
  skipWebhookPush: z.boolean().optional(),
  bypassCooldown: z.boolean().optional(),
  appBaseUrl: z.string().url().optional(),
  simulatedContentByUrl: z.record(z.string(), z.string()).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
});

export async function POST(req: NextRequest) {
  let rawBody: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
  }

  const parsed = InspectRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const radar = await getRadarOrchestrator();
  const origin = req.headers.get("origin") || undefined;

  try {
    const result = await radar.runInspection({
      trigger: "manual",
      ...parsed.data,
      appBaseUrl: parsed.data.appBaseUrl ?? origin,
    });
    return jsonOk({
      ok: true,
      run: result.run,
      alerts: result.alerts,
      drafts: result.drafts,
      snapshotCount: result.snapshots.length,
    });
  } catch (err) {
    return jsonError((err as Error).message || "Radar inspection failed", 500);
  }
}
