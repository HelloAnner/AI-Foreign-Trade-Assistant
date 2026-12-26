import { NextRequest } from "next/server";
import { getHunterOrchestrator } from "@/lib/hunter-runtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  const hunter = await getHunterOrchestrator();
  const sp = req.nextUrl.searchParams;
  const rawAfter = req.headers.get("last-event-id") ?? sp.get("afterSeq") ?? "0";
  const afterSeq = Number.isFinite(Number(rawAfter)) ? Math.max(0, Number(rawAfter)) : 0;

  const stream = hunter.createRunSseStream(decodeURIComponent(runId), {
    afterSeq,
    signal: req.signal,
    heartbeatIntervalMs: 15_000,
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
