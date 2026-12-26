import { NextRequest } from "next/server";
import { HunterRunConfigSchema } from "@fta/shared";
import { getHunterOrchestrator } from "@/lib/hunter-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const limit = Math.min(100, Math.max(1, Number(req.nextUrl.searchParams.get("limit") ?? "30") || 30));
  const hunter = await getHunterOrchestrator();
  const runs = await hunter.listRuns(limit);
  return jsonOk({ ok: true, runs });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = HunterRunConfigSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Invalid Hunter run config", 400, parsed.error.flatten());
  }

  const hunter = await getHunterOrchestrator();
  const run = await hunter.startRun(parsed.data);
  return jsonOk(
    {
      ok: true,
      runId: run.runId,
      run,
      streamUrl: `/api/hunter/runs/${run.runId}/stream`,
    },
    201,
  );
}
