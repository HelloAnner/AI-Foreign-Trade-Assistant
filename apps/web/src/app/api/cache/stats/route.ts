import { getFtaRuntime } from "@fta/core";
import { jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const runtime = await getFtaRuntime();
  const stats = await runtime.cache.getStats();
  return jsonOk({ ok: true, stats });
}
