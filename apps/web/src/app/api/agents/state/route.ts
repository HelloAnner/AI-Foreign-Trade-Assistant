import { getHunterOrchestrator } from "@/lib/hunter-runtime";
import { jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const hunter = await getHunterOrchestrator();
  const agents = await hunter.getAllAgentStatuses();
  return jsonOk({ ok: true, agents });
}
