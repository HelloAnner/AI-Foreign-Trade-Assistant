import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SequenceTickInputSchema = z.object({
  action: z.enum(["tick", "start", "stop"]).default("tick"),
  pollIntervalMs: z.number().int().min(10_000).max(3_600_000).optional(),
  rootDomain: z.string().optional(),
  leadWindowMinutes: z.number().int().min(0).max(43_200).optional(),
  forceNextStep: z.boolean().optional(),
  autoProcessQueue: z.boolean().optional(),
  forceSendNow: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  skipMxLiveCheck: z.boolean().optional(),
  useLlm: z.boolean().optional(),
  nowIso: z.string().datetime().optional(),
});

export async function GET() {
  try {
    const service = await getOutreachService();
    return jsonOk({ ok: true, scheduler: service.sequences.getStatus() });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}

export async function POST(req: NextRequest) {
  let body: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = SequenceTickInputSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const { action } = parsed.data;
    if (action === "start") {
      service.sequences.start(parsed.data.pollIntervalMs ?? 60_000);
      return jsonOk({ ok: true, scheduler: service.sequences.getStatus() });
    }
    if (action === "stop") {
      service.sequences.stop();
      return jsonOk({ ok: true, scheduler: service.sequences.getStatus() });
    }

    const report = await service.tickDueSequences({
      now: parsed.data.nowIso ? new Date(parsed.data.nowIso) : undefined,
      rootDomain: parsed.data.rootDomain,
      leadWindowMinutes: parsed.data.leadWindowMinutes,
      forceNextStep: parsed.data.forceNextStep,
      autoProcessQueue: parsed.data.autoProcessQueue,
      forceSendNow: parsed.data.forceSendNow,
      dryRun: parsed.data.dryRun,
      skipMxLiveCheck: parsed.data.skipMxLiveCheck,
      useLlm: parsed.data.useLlm,
    });
    return jsonOk({
      ok: true,
      report,
      scheduler: service.sequences.getStatus(),
    });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
