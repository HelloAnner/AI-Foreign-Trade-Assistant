import type {
  DashboardOverviewData,
  InboxCountsSummary,
  InboxIntentCategory,
  UnifiedInboxThread,
} from "./types";
import { createSeedDashboardOverview, createSeedInboxThreads } from "./seed-data";

const STORAGE_INBOX_KEY = "tradepilot.d5.unified_inbox.v1";

function readLocal<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocal<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function computeClientInboxCounts(threads: UnifiedInboxThread[]): InboxCountsSummary {
  const byIntent: Record<InboxIntentCategory, number> = {
    positive_rfq: 0,
    question: 0,
    not_now: 0,
    auto_ooo: 0,
    unsubscribe: 0,
    bounce: 0,
  };
  let unread = 0;
  let needsReply = 0;
  for (const t of threads) {
    byIntent[t.intent] += 1;
    if (t.unread) unread += 1;
    if (t.status === "needs_reply") needsReply += 1;
  }
  return { total: threads.length, unread, needsReply, byIntent };
}

export function getCachedInboxUnreadSummary(): { unread: number; highIntent: number } {
  const threads = readLocal<UnifiedInboxThread[]>(STORAGE_INBOX_KEY, createSeedInboxThreads());
  const counts = computeClientInboxCounts(threads);
  return {
    unread: counts.unread,
    highIntent: counts.byIntent.positive_rfq,
  };
}

export async function fetchDashboardOverview(): Promise<{
  overview: DashboardOverviewData;
  backendLive: boolean;
}> {
  try {
    const res = await fetch("/api/dashboard/overview", {
      credentials: "include",
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as { ok?: boolean; overview?: DashboardOverviewData };
      if (json.ok && json.overview) {
        return { overview: json.overview, backendLive: true };
      }
    }
  } catch {
    // fallback cleanly
  }
  return { overview: createSeedDashboardOverview(), backendLive: false };
}

export async function fetchUnifiedInbox(): Promise<{
  threads: UnifiedInboxThread[];
  counts: InboxCountsSummary;
  dataMode: "live" | "hybrid" | "demo";
  backendLive: boolean;
}> {
  try {
    const res = await fetch("/api/inbox", {
      credentials: "include",
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as {
        ok?: boolean;
        threads?: UnifiedInboxThread[];
        counts?: InboxCountsSummary;
        dataMode?: "live" | "hybrid" | "demo";
      };
      if (json.ok && Array.isArray(json.threads)) {
        writeLocal(STORAGE_INBOX_KEY, json.threads);
        return {
          threads: json.threads,
          counts: json.counts ?? computeClientInboxCounts(json.threads),
          dataMode: json.dataMode ?? "demo",
          backendLive: true,
        };
      }
    }
  } catch {
    // fallback cleanly
  }
  const fallback = readLocal<UnifiedInboxThread[]>(STORAGE_INBOX_KEY, createSeedInboxThreads());
  return {
    threads: fallback,
    counts: computeClientInboxCounts(fallback),
    dataMode: "demo",
    backendLive: false,
  };
}

export async function submitInboxThreadAction(input: {
  threadId: string;
  action: "adopt_and_send" | "mark_resolved" | "archive" | "switch_backup_dmu" | "mark_read";
  draftId?: string;
  subject?: string;
  bodyText?: string;
  attachments?: string[];
  currentThreads: UnifiedInboxThread[];
}): Promise<{
  threads: UnifiedInboxThread[];
  updated: UnifiedInboxThread | null;
  backendLive: boolean;
}> {
  try {
    const res = await fetch(`/api/inbox/${encodeURIComponent(input.threadId)}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        action: input.action,
        draftId: input.draftId,
        subject: input.subject,
        bodyText: input.bodyText,
        attachments: input.attachments,
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { ok?: boolean; thread?: UnifiedInboxThread };
      if (json.ok && json.thread) {
        const next = input.currentThreads.map((t) =>
          t.id === json.thread!.id ? json.thread! : t
        );
        writeLocal(STORAGE_INBOX_KEY, next);
        return { threads: next, updated: json.thread, backendLive: true };
      }
    }
  } catch {
    // fallback optimistic update
  }

  const now = new Date().toISOString();
  let updatedThread: UnifiedInboxThread | null = null;
  const next = input.currentThreads.map((t) => {
    if (t.id !== input.threadId) return t;
    const copy: UnifiedInboxThread = { ...t, unread: false };
    if (input.action === "archive") {
      copy.status = "archived";
    } else if (input.action === "mark_resolved") {
      copy.status = "replied";
    } else if (input.action === "switch_backup_dmu" && copy.backupDmuSuggestion) {
      copy.backupDmuSuggestion = { ...copy.backupDmuSuggestion, switched: true };
      copy.status = "replied";
    } else if (input.action === "adopt_and_send" && input.bodyText?.trim()) {
      copy.status = "replied";
      copy.adoptedDraftId = input.draftId;
      copy.messages = [
        ...copy.messages,
        {
          id: `msg_local_${Date.now().toString(36)}`,
          direction: "outbound",
          from: copy.senderEmail,
          to: copy.backupDmuSuggestion?.switched
            ? copy.backupDmuSuggestion.email
            : copy.contactEmail,
          subject: input.subject || `Re: ${copy.companyName}`,
          bodyText: input.bodyText.trim(),
          timestamp: now,
          stepTag: "MANUAL_REPLY",
          attachments: input.attachments ?? [],
        },
      ];
      copy.lastMessageAt = now;
    }
    updatedThread = copy;
    return copy;
  });
  writeLocal(STORAGE_INBOX_KEY, next);
  return { threads: next, updated: updatedThread, backendLive: false };
}
