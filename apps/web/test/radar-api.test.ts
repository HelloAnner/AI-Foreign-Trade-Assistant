import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getFtaRuntime } from "@fta/core";
import { resetRadarOrchestratorForTest } from "@/lib/radar-runtime";
import { GET as getWatchlist, POST as postWatchlist } from "@/app/api/radar/watchlist/route";
import {
  GET as getWatchlistDomain,
  PATCH as patchWatchlistDomain,
  DELETE as deleteWatchlistDomain,
} from "@/app/api/radar/watchlist/[domain]/route";
import { POST as postInspect } from "@/app/api/radar/inspect/route";
import { GET as getRuns } from "@/app/api/radar/runs/route";
import { GET as getRunDetail } from "@/app/api/radar/runs/[runId]/route";
import { GET as getAlerts } from "@/app/api/radar/alerts/route";
import { GET as getAlertDetail, PATCH as patchAlertDetail } from "@/app/api/radar/alerts/[alertId]/route";
import { POST as postAlertPush } from "@/app/api/radar/alerts/[alertId]/push/route";
import { GET as getDraftDetail } from "@/app/api/radar/drafts/[draftId]/route";
import { GET as getCooldown, DELETE as deleteCooldown } from "@/app/api/radar/cooldown/route";
import { GET as getScheduler, POST as postScheduler } from "@/app/api/radar/scheduler/route";

let tempDir = "";
const prevDataDir = process.env.FTA_DATA_DIR;

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-radar-api-"));
  process.env.FTA_DATA_DIR = tempDir;
  delete (globalThis as Record<string, unknown>).__ftaRuntime;
  resetRadarOrchestratorForTest();
});

afterEach(async () => {
  resetRadarOrchestratorForTest();
  delete (globalThis as Record<string, unknown>).__ftaRuntime;
  if (prevDataDir === undefined) delete process.env.FTA_DATA_DIR;
  else process.env.FTA_DATA_DIR = prevDataDir;
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

describe("D4.1 Radar REST API (/api/radar/*)", () => {
  it("supports Watchlist CRUD, CRM A/B import, one-click inspect, alerts/drafts/cooldown/scheduler lifecycle", async () => {
    const runtime = await getFtaRuntime();
    await runtime.db.upsertAccount({
      rootDomain: "rhein-valves.de",
      companyName: "Rhein Valves GmbH",
      websiteUrl: "https://rhein-valves.de",
      countryCode: "DE",
      grade: "A",
      sources: ["keyword_search"],
    });
    await runtime.db.upsertAccount({
      rootDomain: "low-priority.com",
      companyName: "Low Priority LLC",
      countryCode: "US",
      grade: "C",
      sources: ["keyword_search"],
    });

    // 1. Import A/B buyers from CRM
    const importRes = await postWatchlist(
      new NextRequest("http://localhost:3000/api/radar/watchlist", {
        method: "POST",
        body: JSON.stringify({ mode: "import_from_crm", grades: ["A", "B"], includeSubpaths: false }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(importRes.status).toBe(201);
    const importJson = (await importRes.json()) as { ok: boolean; imported: Array<{ rootDomain: string }> };
    expect(importJson.imported.map((i) => i.rootDomain)).toEqual(["rhein-valves.de"]);

    // 2. Add a key competitor manually
    const addCompRes = await postWatchlist(
      new NextRequest("http://localhost:3000/api/radar/watchlist", {
        method: "POST",
        body: JSON.stringify({
          rootDomain: "rival-armaturen.de",
          companyName: "Rival Armaturen AG",
          targetType: "competitor",
          countryCode: "DE",
          watchUrls: ["https://rival-armaturen.de/news"],
          cadenceHours: 12,
          notes: "德国主力竞品，重点盯价格与交期波动",
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(addCompRes.status).toBe(201);

    // 3. List Watchlist & verify stats
    const listRes = await getWatchlist(new NextRequest("http://localhost:3000/api/radar/watchlist"));
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      stats: { total: number; buyers: number; competitors: number; gradeA: number };
    };
    expect(listJson.stats.total).toBe(2);
    expect(listJson.stats.buyers).toBe(1);
    expect(listJson.stats.competitors).toBe(1);
    expect(listJson.stats.gradeA).toBe(1);

    // 4. Patch watchlist target
    const patchRes = await patchWatchlistDomain(
      new NextRequest("http://localhost:3000/api/radar/watchlist/rhein-valves.de", {
        method: "PATCH",
        body: JSON.stringify({
          watchUrls: ["https://rhein-valves.de/news"],
          notes: "老客，关注 DN200 球阀扩产动态",
        }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ domain: "rhein-valves.de" }) },
    );
    expect(patchRes.status).toBe(200);

    // 5. Inspect Run 1 (Baseline)
    const inspect1Res = await postInspect(
      new NextRequest("http://localhost:3000/api/radar/inspect", {
        method: "POST",
        body: JSON.stringify({
          useLlm: false,
          includeSearchSignals: false,
          skipWebhookPush: true,
          simulatedContentByUrl: {
            "https://rhein-valves.de/news": "<h1>News</h1><p>Standard catalog available.</p>",
            "https://rival-armaturen.de/news": "<h1>News</h1><p>Normal lead times 6 weeks.</p>",
          },
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(inspect1Res.status).toBe(200);
    const inspect1 = (await inspect1Res.json()) as { run: { baselineCapturedCount: number }; alerts: unknown[] };
    expect(inspect1.run.baselineCapturedCount).toBe(2);
    expect(inspect1.alerts).toHaveLength(0);

    // 6. Inspect Run 2: buyer launches new product + competitor announces price hike & delay
    const inspect2Res = await postInspect(
      new NextRequest("http://localhost:3000/api/radar/inspect", {
        method: "POST",
        body: JSON.stringify({
          useLlm: false,
          includeSearchSignals: false,
          dryRunWebhook: true,
          simulatedContentByUrl: {
            "https://rhein-valves.de/news":
              "<h1>News</h1><p>Standard catalog available.</p><p>Rhein Valves announces new product line: 316L Cryogenic Ball Valve Series DN200.</p>",
            "https://rival-armaturen.de/news":
              "<h1>News</h1><p>Normal lead times 6 weeks.</p><p>Customer notice: 15% price increase and extended lead time of 18 weeks due to foundry disruption.</p>",
          },
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(inspect2Res.status).toBe(200);
    const inspect2 = (await inspect2Res.json()) as {
      run: { runId: string; alertsGeneratedCount: number };
      alerts: Array<{ id: string; draftId: string; rootDomain: string; primarySignalType: string }>;
    };
    expect(inspect2.run.alertsGeneratedCount).toBe(2);
    expect(inspect2.alerts.map((a) => a.primarySignalType).sort()).toEqual([
      "competitor_anomaly",
      "new_product_line",
    ]);

    const buyerAlert = inspect2.alerts.find((a) => a.rootDomain === "rhein-valves.de")!;

    // 7. Query runs, alerts, alert detail, draft detail, and update alert status
    const runsRes = await getRuns(new NextRequest("http://localhost:3000/api/radar/runs"));
    expect(((await runsRes.json()) as { runs: unknown[] }).runs.length).toBeGreaterThanOrEqual(2);

    const runDetailRes = await getRunDetail(
      new NextRequest(`http://localhost:3000/api/radar/runs/${inspect2.run.runId}`),
      { params: Promise.resolve({ runId: inspect2.run.runId }) },
    );
    expect(runDetailRes.status).toBe(200);

    const alertsRes = await getAlerts(
      new NextRequest("http://localhost:3000/api/radar/alerts?severity=high"),
    );
    const alertsJson = (await alertsRes.json()) as { total: number; alerts: Array<{ id: string }> };
    expect(alertsJson.total).toBe(1);
    expect(alertsJson.alerts[0]?.id).toBe(buyerAlert.id);

    const alertDetailRes = await getAlertDetail(
      new NextRequest(`http://localhost:3000/api/radar/alerts/${buyerAlert.id}`),
      { params: Promise.resolve({ alertId: buyerAlert.id }) },
    );
    expect(alertDetailRes.status).toBe(200);

    const draftRes = await getDraftDetail(
      new NextRequest(`http://localhost:3000/api/radar/drafts/${buyerAlert.draftId}`),
      { params: Promise.resolve({ draftId: buyerAlert.draftId }) },
    );
    expect(draftRes.status).toBe(200);
    const draftJson = (await draftRes.json()) as { draft: { id: string; deepLinkPath: string; bodyText: string } };
    expect(draftJson.draft.deepLinkPath).toBe(`/outreach?draftId=${buyerAlert.draftId}&source=radar`);
    expect(draftJson.draft.bodyText).toContain("老客，关注 DN200 球阀扩产动态");

    const patchAlertRes = await patchAlertDetail(
      new NextRequest(`http://localhost:3000/api/radar/alerts/${buyerAlert.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "reviewed" }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ alertId: buyerAlert.id }) },
    );
    expect(patchAlertRes.status).toBe(200);

    const pushRes = await postAlertPush(
      new NextRequest(`http://localhost:3000/api/radar/alerts/${buyerAlert.id}/push`, {
        method: "POST",
        body: JSON.stringify({ dryRun: true }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ alertId: buyerAlert.id }) },
    );
    expect(pushRes.status).toBe(200);

    // 8. Cooldown ledger inspection & clearing
    const cdRes = await getCooldown();
    const cdJson = (await cdRes.json()) as { count: number };
    expect(cdJson.count).toBe(2);

    const clearCdRes = await deleteCooldown(
      new NextRequest("http://localhost:3000/api/radar/cooldown?domain=rhein-valves.de", {
        method: "DELETE",
      }),
    );
    expect(((await clearCdRes.json()) as { removed: number }).removed).toBe(1);

    // 9. Scheduler API start/status/stop
    const startSchRes = await postScheduler(
      new NextRequest("http://localhost:3000/api/radar/scheduler", {
        method: "POST",
        body: JSON.stringify({ action: "start", pollIntervalMs: 60000 }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(((await startSchRes.json()) as { status: { running: boolean } }).status.running).toBe(true);

    const schStatusRes = await getScheduler();
    expect(((await schStatusRes.json()) as { status: { activeWatchlistCount: number } }).status.activeWatchlistCount).toBe(2);

    await postScheduler(
      new NextRequest("http://localhost:3000/api/radar/scheduler", {
        method: "POST",
        body: JSON.stringify({ action: "stop" }),
        headers: { "content-type": "application/json" },
      }),
    );

    // 10. Watchlist domain detail & delete
    const wlDetailRes = await getWatchlistDomain(
      new NextRequest("http://localhost:3000/api/radar/watchlist/rival-armaturen.de"),
      { params: Promise.resolve({ domain: "rival-armaturen.de" }) },
    );
    expect(wlDetailRes.status).toBe(200);

    const delRes = await deleteWatchlistDomain(
      new NextRequest("http://localhost:3000/api/radar/watchlist/rival-armaturen.de", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ domain: "rival-armaturen.de" }) },
    );
    expect(delRes.status).toBe(200);
  });
});
