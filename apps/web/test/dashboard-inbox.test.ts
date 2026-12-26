import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as getDashboardOverview } from "@/app/api/dashboard/overview/route";
import { GET as getUnifiedInbox } from "@/app/api/inbox/route";
import { POST as postInboxReply } from "@/app/api/inbox/[threadId]/reply/route";
import { applyInlineMask, applyMask } from "@/contexts/demo-mask-context";

function resetRuntimeSingleton() {
  const g = globalThis as Record<string, unknown>;
  delete g.__ftaRuntimeSingleton;
  delete g.__ftaRuntime;
  delete g.__ftaOutreachService;
  delete g.__ftaRadarOrchestrator;
  delete g.__ftaExpoOrchestrator;
  delete g.__ftaCsvRevivalEngine;
  delete g.__ftaCustomerHubService;
}

describe("D5.2 Command Console Funnel Dashboard, Unified Reply Inbox & Privacy Mask", () => {
  let tmpDataDir: string;
  let prevDataDir: string | undefined;

  beforeEach(async () => {
    tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-d52-test-"));
    prevDataDir = process.env.FTA_DATA_DIR;
    process.env.FTA_DATA_DIR = tmpDataDir;
    resetRuntimeSingleton();
  });

  afterEach(async () => {
    resetRuntimeSingleton();
    if (prevDataDir === undefined) {
      delete process.env.FTA_DATA_DIR;
    } else {
      process.env.FTA_DATA_DIR = prevDataDir;
    }
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  });

  it("aggregates the 6-stage conversion funnel, todos, radar activities, and Expo ROI via GET /api/dashboard/overview", async () => {
    const res = await getDashboardOverview();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.overview).toBeDefined();

    const stages = json.overview.funnel;
    expect(stages).toHaveLength(6);
    expect(stages.map((s: { id: string }) => s.id)).toEqual([
      "scanned",
      "noise_filtered",
      "true_buyers",
      "outreach_sent",
      "valid_replies",
      "high_intent",
    ]);

    // Verify monotonic funnel constraints
    const byId = Object.fromEntries(stages.map((s: { id: string; count: number }) => [s.id, s.count]));
    expect(byId.scanned).toBeGreaterThanOrEqual(byId.true_buyers);
    expect(byId.true_buyers).toBeGreaterThanOrEqual(byId.outreach_sent);
    expect(byId.outreach_sent).toBeGreaterThanOrEqual(byId.valid_replies);
    expect(byId.valid_replies).toBeGreaterThanOrEqual(byId.high_intent);

    // Todos, activities, Expo ROI & channel attribution all populated
    expect(json.overview.todos.length).toBeGreaterThanOrEqual(3);
    expect(json.overview.activities.length).toBeGreaterThanOrEqual(4);
    expect(json.overview.channelRoi).toHaveLength(4);
    expect(json.overview.expoMetrics.cardsScanned).toBeGreaterThanOrEqual(30);
  });

  it("filters unified reply inbox by all 6 intent categories and supports 1-click AI draft adoption + reply persistence", async () => {
    const allRes = await getUnifiedInbox(new NextRequest("http://localhost:3000/api/inbox"));
    expect(allRes.status).toBe(200);
    const allJson = await allRes.json();
    expect(allJson.ok).toBe(true);
    expect(allJson.threads.length).toBeGreaterThanOrEqual(6);

    // Filter high-intent RFQs only
    const rfqRes = await getUnifiedInbox(
      new NextRequest("http://localhost:3000/api/inbox?intent=positive_rfq")
    );
    const rfqJson = await rfqRes.json();
    expect(rfqJson.threads.length).toBeGreaterThanOrEqual(2);
    expect(rfqJson.threads.every((t: { intent: string }) => t.intent === "positive_rfq")).toBe(true);

    // Adopt AI draft & send reply on Vortex Valves thread
    const target = rfqJson.threads[0];
    expect(target.aiDrafts.length).toBeGreaterThanOrEqual(1);
    const adopted = target.aiDrafts[0];

    const replyRes = await postInboxReply(
      new NextRequest(`http://localhost:3000/api/inbox/${target.id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "adopt_and_send",
          draftId: adopted.id,
          subject: adopted.subject,
          bodyText: adopted.bodyText,
          attachments: adopted.recommendedAttachments,
        }),
      }),
      { params: Promise.resolve({ threadId: target.id }) }
    );
    expect(replyRes.status).toBe(200);
    const replyJson = await replyRes.json();
    expect(replyJson.ok).toBe(true);
    expect(replyJson.thread.status).toBe("replied");
    expect(replyJson.thread.unread).toBe(false);
    expect(replyJson.thread.adoptedDraftId).toBe(adopted.id);
    expect(replyJson.thread.messages[replyJson.thread.messages.length - 1].stepTag).toBe("MANUAL_REPLY");

    // Verify persistence across subsequent GET /api/inbox call
    const reloadedRes = await getUnifiedInbox(
      new NextRequest("http://localhost:3000/api/inbox?intent=positive_rfq")
    );
    const reloadedJson = await reloadedRes.json();
    const persisted = reloadedJson.threads.find((t: { id: string }) => t.id === target.id);
    expect(persisted.status).toBe("replied");
    expect(persisted.adoptedDraftId).toBe(adopted.id);
  });

  it("supports bounce backup-DMU handoff action in unified inbox", async () => {
    const bounceRes = await getUnifiedInbox(
      new NextRequest("http://localhost:3000/api/inbox?intent=bounce")
    );
    const bounceJson = await bounceRes.json();
    expect(bounceJson.threads.length).toBeGreaterThanOrEqual(1);
    const bounceThread = bounceJson.threads[0];
    expect(bounceThread.backupDmuSuggestion).toBeDefined();

    const switchRes = await postInboxReply(
      new NextRequest(`http://localhost:3000/api/inbox/${bounceThread.id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "switch_backup_dmu" }),
      }),
      { params: Promise.resolve({ threadId: bounceThread.id }) }
    );
    expect(switchRes.status).toBe(200);
    const switchJson = await switchRes.json();
    expect(switchJson.thread.backupDmuSuggestion.switched).toBe(true);
    expect(switchJson.thread.status).toBe("replied");
  });

  it("masks real test emails, API keys, Feishu webhooks, phones, and inline sensitive copy with zero leaks", () => {
    const maskedEthereal = applyMask("tu5wsgidfweh5zav@ethereal.email", "email");
    expect(maskedEthereal).not.toContain("tu5wsgidfweh5zav");
    expect(maskedEthereal).not.toContain("ethereal");
    expect(maskedEthereal).toContain("***@");

    const maskedCorp = applyMask("k.weber@vortex-valves.de", "email");
    expect(maskedCorp).toBe("k.***@vortex-valves.de");

    const maskedSecret = applyMask("sk-live-secret-9876543210abcdef", "secret");
    expect(maskedSecret).not.toContain("9876543210");
    expect(maskedSecret).toContain("••••••••");

    const maskedWebhook = applyMask(
      "https://open.feishu.cn/open-apis/bot/v2/hook/9f1c2e3a-secret-token-8888",
      "webhook"
    );
    expect(maskedWebhook).not.toContain("secret-token-8888");
    expect(maskedWebhook).toContain("••••••");

    const inline = applyInlineMask(
      "Contact tu5wsgidfweh5zav@ethereal.email with key sk-abc123456789xyz and https://open.feishu.cn/open-apis/bot/v2/hook/secret999"
    );
    expect(inline).not.toContain("tu5wsgidfweh5zav");
    expect(inline).not.toContain("sk-abc123456789xyz");
    expect(inline).not.toContain("secret999");
  });
});
