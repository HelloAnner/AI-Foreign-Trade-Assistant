import { NextRequest } from "next/server";
import { jsonError, jsonOk } from "@/lib/http";
import { getUnifiedInboxThreads } from "@/lib/dashboard/server-aggregator";
import type { InboxIntentCategory, InboxThreadStatus } from "@/lib/dashboard/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const intentFilter = searchParams.get("intent") as InboxIntentCategory | "all" | null;
    const statusFilter = searchParams.get("status") as InboxThreadStatus | "all" | null;
    const q = (searchParams.get("q") ?? "").trim().toLowerCase();

    const { threads, counts, dataMode } = await getUnifiedInboxThreads();

    const filtered = threads.filter((t) => {
      if (intentFilter && intentFilter !== "all" && t.intent !== intentFilter) return false;
      if (statusFilter && statusFilter !== "all" && t.status !== statusFilter) return false;
      if (q) {
        const hay = `${t.companyName} ${t.rootDomain} ${t.contactName} ${t.contactEmail} ${t.intentSummaryZh} ${t.messages
          .map((m) => `${m.subject} ${m.bodyText}`)
          .join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return jsonOk({
      ok: true,
      dataMode,
      counts,
      threads: filtered,
    });
  } catch (err) {
    return jsonError(`Failed to load unified reply inbox: ${(err as Error).message}`, 500);
  }
}
