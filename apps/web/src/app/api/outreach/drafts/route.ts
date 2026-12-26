import { NextRequest } from "next/server";
import { OutreachDraftStatusSchema, OutreachScenarioSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const rootDomain = sp.get("rootDomain") || undefined;
    const scenarioRaw = sp.get("scenario");
    const statusRaw = sp.get("status");

    const scenario = scenarioRaw ? OutreachScenarioSchema.parse(scenarioRaw) : undefined;
    const status = statusRaw ? OutreachDraftStatusSchema.parse(statusRaw) : undefined;

    const service = await getOutreachService();
    const drafts = await service.listDrafts({ rootDomain, scenario, status });
    return jsonOk({ ok: true, count: drafts.length, drafts });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
