import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseXlsxBuffer } from "@fta/csv-crm";
import { POST as previewImportRoute } from "../src/app/api/imports/preview/route";
import { GET as listImportsRoute, POST as createImportRoute } from "../src/app/api/imports/route";
import { GET as getImportRoute } from "../src/app/api/imports/[batchId]/route";
import { GET as exportImportRoute } from "../src/app/api/imports/[batchId]/export/route";
import { GET as listCompaniesRoute, POST as upsertCompanyRoute } from "../src/app/api/companies/route";
import { GET as getCompanyRoute, PATCH as patchCompanyRoute } from "../src/app/api/companies/[domain]/route";
import { GET as getCompanyFilesRoute } from "../src/app/api/companies/[domain]/files/route";
import { POST as addCompanyNoteRoute } from "../src/app/api/companies/[domain]/notes/route";
import { POST as submitCompanyFeedbackRoute } from "../src/app/api/companies/[domain]/feedback/route";
import { POST as batchCompanyActionRoute } from "../src/app/api/companies/batch/route";
import { POST as exportCompaniesRoute } from "../src/app/api/companies/export/route";

let tmpDataDir = "";
let prevDataDir: string | undefined;

beforeEach(async () => {
  tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-web-csv-crm-api-"));
  prevDataDir = process.env.FTA_DATA_DIR;
  process.env.FTA_DATA_DIR = tmpDataDir;
  // Reset cached singletons across test cases
  const g = globalThis as Record<string, unknown>;
  delete g.__ftaRuntime;
  delete g.__ftaCsvRevivalEngine;
  delete g.__ftaCustomerHubService;
  delete g.__ftaCsvCrmDataDir;
});

afterEach(async () => {
  if (prevDataDir === undefined) delete process.env.FTA_DATA_DIR;
  else process.env.FTA_DATA_DIR = prevDataDir;
  const g = globalThis as Record<string, unknown>;
  delete g.__ftaRuntime;
  delete g.__ftaCsvRevivalEngine;
  delete g.__ftaCustomerHubService;
  delete g.__ftaCsvCrmDataDir;
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
});

describe("Next.js Entry ③ Import & Unified 360° Customer Asset Hub API Routes", () => {
  it("handles preview, company 360° CRUD/notes/files/feedback/batch/export end-to-end", async () => {
    // 1. POST /api/imports/preview
    const sampleCsv = [
      "Consignee Name,Buyer Website,Email 1,Country,HS Code,FOB USD",
      "Apex Valves GmbH,https://apex-valves.de,buy@apex-valves.de,DE,8481.80,150000",
      "Apex Valves GmbH,apex-valves.de,buy@apex-valves.de,DE,8481.80,95000",
    ].join("\n");

    const previewRes = await previewImportRoute(
      new NextRequest("http://localhost:3000/api/imports/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileName: "customs.csv", text: sampleCsv }),
      }),
    );
    expect(previewRes.status).toBe(200);
    const previewJson = await previewRes.json();
    expect(previewJson.ok).toBe(true);
    expect(previewJson.preview.detectedSourceKind).toBe("customs_bol");
    expect(previewJson.preview.estimatedUniqueDomains).toBe(1);
    expect(previewJson.preview.estimatedDuplicateRows).toBe(1);

    // 2. POST /api/imports (unresolved-only row runs fast offline & exercises export + GET routes)
    const offlineCsv = "Consignee Name,Email 1,Country,HS Code\nPending Buyer,lead@gmail.com,DE,8481.80\n";
    const createImpRes = await createImportRoute(
      new NextRequest("http://localhost:3000/api/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fileName: "pending.csv",
          text: offlineCsv,
          batchName: "API冒烟批次",
          verifyDmu: false,
          runSync: true,
        }),
      }),
    );
    expect(createImpRes.status).toBe(201);
    const createdBatch = (await createImpRes.json()).batch;
    expect(createdBatch.status).toBe("completed");
    expect(createdBatch.stats.unresolvedNoDomain).toBe(1);

    const listImpRes = await listImportsRoute();
    expect((await listImpRes.json()).batches.length).toBe(1);

    const getImpRes = await getImportRoute(
      new NextRequest(`http://localhost:3000/api/imports/${createdBatch.id}`),
      { params: Promise.resolve({ batchId: createdBatch.id }) },
    );
    expect(getImpRes.status).toBe(200);

    const exportImpRes = await exportImportRoute(
      new NextRequest(`http://localhost:3000/api/imports/${createdBatch.id}/export?format=xlsx`),
      { params: Promise.resolve({ batchId: createdBatch.id }) },
    );
    expect(exportImpRes.status).toBe(200);
    expect(exportImpRes.headers.get("content-type")).toContain("spreadsheetml");
    const impXlsx = Buffer.from(await exportImpRes.arrayBuffer());
    expect(parseXlsxBuffer(impXlsx).sheetNames).toEqual(["已复活真买家", "淘汰与缓存跳过明细", "批次清洗报告"]);

    // 3. POST /api/companies + GET /api/companies (multi-dim filters)
    const upsertRes = await upsertCompanyRoute(
      new NextRequest("http://localhost:3000/api/companies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rootDomain: "apex-valves.de",
          companyName: "Apex Valves GmbH",
          countryCode: "DE",
          tradeBloc: "DACH",
          channelTier: "brand_owner",
          grade: "A",
          score: { total: 88, categoryFit: 90, oemPotential: 86, volumeFit: 88, dmuReachability: 86 },
          sources: ["keyword_search", "csv_revival"],
          status: "qualified",
        }),
      }),
    );
    expect(upsertRes.status).toBe(201);

    const listCompRes = await listCompaniesRoute(
      new NextRequest("http://localhost:3000/api/companies?countryCodes=DE&grades=A&multiSourceOnly=true"),
    );
    const listCompJson = await listCompRes.json();
    expect(listCompJson.ok).toBe(true);
    expect(listCompJson.accounts).toHaveLength(1);
    expect(listCompJson.distribution.multiSourceUpgradedCount).toBe(1);

    // 4. Add expo note + inspect 360° archive + read native file
    const noteRes = await addCompanyNoteRoute(
      new NextRequest("http://localhost:3000/api/companies/apex-valves.de/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "expo",
          expoName: "Valve World 2026",
          boothNo: "H3-A12",
          note: "需求 316L 高压球阀报价",
        }),
      }),
      { params: Promise.resolve({ domain: "apex-valves.de" }) },
    );
    expect(noteRes.status).toBe(201);

    const detailRes = await getCompanyRoute(
      new NextRequest("http://localhost:3000/api/companies/apex-valves.de"),
      { params: Promise.resolve({ domain: "apex-valves.de" }) },
    );
    const detailJson = await detailRes.json();
    expect(detailJson.ok).toBe(true);
    expect(detailJson.archive.expoNotes).toHaveLength(1);
    expect(detailJson.archive.timeline.length).toBeGreaterThanOrEqual(2);

    const fileRes = await getCompanyFilesRoute(
      new NextRequest("http://localhost:3000/api/companies/apex-valves.de/files?path=profile.json"),
      { params: Promise.resolve({ domain: "apex-valves.de" }) },
    );
    expect(fileRes.status).toBe(200);
    expect((await fileRes.json()).file.content).toContain("Apex Valves GmbH");

    // 5. PATCH manual override + POST feedback -> ICP rule repo + batch action + Excel export
    const patchRes = await patchCompanyRoute(
      new NextRequest("http://localhost:3000/api/companies/apex-valves.de", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ addTags: ["vip-q1"] }),
      }),
      { params: Promise.resolve({ domain: "apex-valves.de" }) },
    );
    expect((await patchRes.json()).account.tags).toContain("vip-q1");

    const fbRes = await submitCompanyFeedbackRoute(
      new NextRequest("http://localhost:3000/api/companies/apex-valves.de/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          feedbackType: "false_negative",
          newGrade: "A",
          userReason: '标杆德国阀门品牌，具备 "PED 2014/68/EU" 认证硬需求',
          autoAccept: true,
        }),
      }),
      { params: Promise.resolve({ domain: "apex-valves.de" }) },
    );
    expect(fbRes.status).toBe(201);
    const fbJson = await fbRes.json();
    expect(fbJson.icpUpdated).toBe(true);
    expect(fbJson.rule.proposedValue).toBe("PED 2014/68/EU");

    const batchRes = await batchCompanyActionRoute(
      new NextRequest("http://localhost:3000/api/companies/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domains: ["apex-valves.de"], action: "add_to_radar" }),
      }),
    );
    expect((await batchRes.json()).succeeded).toEqual(["apex-valves.de"]);

    const exportCompRes = await exportCompaniesRoute(
      new NextRequest("http://localhost:3000/api/companies/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domains: ["apex-valves.de"], format: "xlsx" }),
      }),
    );
    expect(exportCompRes.status).toBe(200);
    const compXlsx = Buffer.from(await exportCompRes.arrayBuffer());
    expect(parseXlsxBuffer(compXlsx).rows[0]?.["规范主域"]).toBe("apex-valves.de");
  });
});
