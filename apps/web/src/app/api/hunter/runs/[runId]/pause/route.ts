import { NextRequest } from "next/server";
import { getHunterOrchestrator } from "@/lib/hunter-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  let reason: string | undefined;
  try {
    const body = (await req.json()) as { reason?: string };
    if (typeof body?.reason === "string" && body.reason.trim()) {
      reason = body.reason.trim();
    }
  } catch {
    // Optional body
  }

  const hunter = await getHunterOrchestrator();
  const state = await hunter.pauseRun(decodeURIComponent(runId), reason);
  if (!state) {
    return jsonError(`Hunter run '${runId}' not found`, 404);
  }
  return jsonOk({ ok: true, state });
}
