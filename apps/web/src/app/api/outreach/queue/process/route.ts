import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

const ProcessQueueBodySchema = z.object({
  jobId: z.string().optional(),
  forceSendNow: z.boolean().default(false),
  dryRun: z.boolean().default(false),
  skipMxLiveCheck: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(20),
});

export async function POST(req: NextRequest) {
  try {
    const raw = await req.json().catch(() => ({}));
    const parsed = ProcessQueueBodySchema.safeParse(raw);
    if (!parsed.success) {
      return jsonError("Invalid process queue options.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const report = await service.processQueue(parsed.data);
    const quota = await service.sendQueue.getQuotaSummary();
    return jsonOk({ ok: true, report, quota });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
