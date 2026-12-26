import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const fta = await getFtaRuntime();
  const sp = req.nextUrl.searchParams;
  const lastEventId = req.headers.get("last-event-id") ?? sp.get("lastEventId") ?? undefined;

  const stream = fta.eventBus.createWebStream({
    filter: {
      topic: sp.get("topic") ?? undefined,
      taskId: sp.get("taskId") ?? undefined,
      rootDomain: sp.get("rootDomain") ?? undefined,
      lastEventId,
    },
    signal: req.signal,
    heartbeatIntervalMs: 15_000,
    retryMs: 2_000,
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
