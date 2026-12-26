import { NextRequest } from "next/server";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const radar = await getRadarOrchestrator();
  const active = await radar.cooldown.listActive();
  return jsonOk({
    ok: true,
    count: active.length,
    entries: active,
  });
}

export async function DELETE(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const dedupKey = searchParams.get("dedupKey") ?? undefined;
  const rootDomain = searchParams.get("domain") ?? undefined;

  const radar = await getRadarOrchestrator();
  const removed = await radar.cooldown.clear({
    dedupKey,
    rootDomain,
  });

  return jsonOk({
    ok: true,
    removed,
  });
}
