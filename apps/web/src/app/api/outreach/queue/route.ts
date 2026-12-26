import { NextRequest } from "next/server";
import { OutreachQueueJobStatusSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const rootDomain = sp.get("rootDomain") || undefined;
    const statusRaw = sp.get("status");
    const status = statusRaw ? OutreachQueueJobStatusSchema.parse(statusRaw) : undefined;

    const service = await getOutreachService();
    const [jobs, quota] = await Promise.all([
      service.sendQueue.listJobs({ rootDomain, status }),
      service.sendQueue.getQuotaSummary(),
    ]);
    return jsonOk({ ok: true, count: jobs.length, jobs, quota });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
