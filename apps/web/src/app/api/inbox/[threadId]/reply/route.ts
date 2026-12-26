import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { applyInboxThreadAction } from "@/lib/dashboard/server-aggregator";

export const dynamic = "force-dynamic";

const ReplyActionSchema = z.object({
  action: z
    .enum(["adopt_and_send", "mark_resolved", "archive", "switch_backup_dmu", "mark_read"])
    .default("adopt_and_send"),
  draftId: z.string().optional(),
  subject: z.string().optional(),
  bodyText: z.string().optional(),
  attachments: z.array(z.string()).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ threadId: string }> }
) {
  try {
    const { threadId } = await context.params;
    const raw = await req.json().catch(() => ({}));
    const parsed = ReplyActionSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonError("Invalid inbox action payload", 400, parsed.error.flatten());
    }

    const res = await applyInboxThreadAction({
      threadId: decodeURIComponent(threadId),
      ...parsed.data,
    });

    if (!res.ok) {
      return jsonError(res.error, 404);
    }

    return jsonOk({ ok: true, thread: res.thread });
  } catch (err) {
    return jsonError(`Failed to apply inbox reply action: ${(err as Error).message}`, 500);
  }
}
