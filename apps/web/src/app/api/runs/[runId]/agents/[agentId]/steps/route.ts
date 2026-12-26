import { NextRequest } from "next/server";
import { CoreAgentIdSchema } from "@fta/shared";
import { getHunterOrchestrator } from "@/lib/hunter-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ runId: string; agentId: string }> },
) {
  const { runId, agentId } = await context.params;
  const parsed = CoreAgentIdSchema.safeParse(agentId.toUpperCase());
  if (!parsed.success) {
    return jsonError(`Unknown agentId '${agentId}'. Expected A1..A6.`, 400);
  }
  const hunter = await getHunterOrchestrator();
  const steps = await hunter.getAgentSteps(decodeURIComponent(runId), parsed.data);
  return jsonOk({
    ok: true,
    runId: decodeURIComponent(runId),
    agentId: parsed.data,
    steps,
  });
}
