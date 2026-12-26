import { NextRequest } from "next/server";
import type { ReplyIntent } from "@fta/shared";
import type { UnifiedReplyInboxItem } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const service = await getOutreachService();
    const { searchParams } = new URL(req.url);
    const intent = (searchParams.get("intent") || undefined) as ReplyIntent | undefined;
    const status = (searchParams.get("status") || undefined) as UnifiedReplyInboxItem["status"] | undefined;
    const rootDomain = searchParams.get("rootDomain") || undefined;

    const items = await service.listInbox({ intent, status, rootDomain });
    const allItems = await service.listInbox();
    const byIntent: Record<string, number> = {};
    for (const item of allItems) {
      byIntent[item.intent] = (byIntent[item.intent] ?? 0) + 1;
    }

    return jsonOk({
      ok: true,
      count: items.length,
      unreadCount: allItems.filter((i) => i.status === "unread").length,
      byIntent,
      items,
    });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
