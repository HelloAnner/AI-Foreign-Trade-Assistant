import { NextRequest } from "next/server";
import { UpdateDraftInputSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ draftId: string }> },
) {
  try {
    const { draftId } = await context.params;
    const body = await req.json();
    const parsed = UpdateDraftInputSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid draft update payload.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const draft = await service.updateDraft(draftId, parsed.data);
    return jsonOk({ ok: true, draft });
  } catch (err) {
    const msg = (err as Error).message;
    const status = /not found/i.test(msg) ? 404 : 400;
    return jsonError(msg, status);
  }
}
