import { NextRequest } from "next/server";
import type { OutreachSequence } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const service = await getOutreachService();
    const { searchParams } = new URL(req.url);
    const status = (searchParams.get("status") || undefined) as OutreachSequence["status"] | undefined;
    const rootDomain = searchParams.get("rootDomain") || undefined;

    const sequences = await service.listSequences({ status, rootDomain });
    const schedulerStatus = service.sequences.getStatus();
    return jsonOk({
      ok: true,
      count: sequences.length,
      sequences,
      scheduler: schedulerStatus,
    });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
