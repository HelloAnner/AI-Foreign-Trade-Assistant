import { NextRequest } from "next/server";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const { jobId } = await context.params;
    const service = await getOutreachService();
    const job = await service.sendQueue.cancelJob(jobId);
    if (!job) {
      return jsonError(`Queue job "${jobId}" not found.`, 404);
    }
    return jsonOk({ ok: true, job });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
