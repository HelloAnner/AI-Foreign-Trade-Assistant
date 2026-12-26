import { NextRequest } from "next/server";
import { GenerateDraftInputSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = GenerateDraftInputSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid draft generation payload.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const draft = await service.generateDraft(parsed.data);
    return jsonOk({ ok: true, draft }, 201);
  } catch (err) {
    const msg = (err as Error).message;
    const status = /not found/i.test(msg) ? 404 : 400;
    return jsonError(msg, status);
  }
}
