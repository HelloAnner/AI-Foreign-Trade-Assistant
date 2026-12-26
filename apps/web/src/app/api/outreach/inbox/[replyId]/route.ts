import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpdateInboxItemSchema = z.object({
  status: z.enum(["unread", "reviewed", "replied", "archived"]).optional(),
  suggestedReplySubject: z.string().min(1).optional(),
  suggestedReplyDraft: z.string().min(1).optional(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ replyId: string }> },
) {
  const { replyId } = await context.params;
  try {
    const service = await getOutreachService();
    const item = await service.getInboxItem(replyId);
    if (!item) return jsonError("Reply inbox item not found", 404);
    return jsonOk({ ok: true, item });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ replyId: string }> },
) {
  const { replyId } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = UpdateInboxItemSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const item = await service.updateInboxItem(replyId, parsed.data);
    if (!item) return jsonError("Reply inbox item not found", 404);
    return jsonOk({ ok: true, item });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
