import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/expo/batches/[batchId]/stream
 * Real-time SSE progress stream for a specific expo card/exhibitor batch with Last-Event-ID replay.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ batchId: string }> },
) {
  const { batchId } = await context.params;
  const fta = await getFtaRuntime();
  const lastEventId =
    req.headers.get("last-event-id") ?? req.nextUrl.searchParams.get("lastEventId") ?? undefined;

  const stream = fta.eventBus.createWebStream({
    filter: {
      topic: "expo",
      taskId: batchId,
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
