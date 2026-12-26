import { NextRequest } from "next/server";
import { EnqueueDraftsInputSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = EnqueueDraftsInputSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid enqueue payload.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const result = await service.enqueueDrafts(parsed.data);
    const status = result.enqueued.length > 0 ? 201 : 422;
    return jsonOk({ ok: result.enqueued.length > 0, ...result }, status);
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
