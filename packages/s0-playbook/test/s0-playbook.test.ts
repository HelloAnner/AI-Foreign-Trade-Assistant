import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  S0PlaybookService,
  createS0Handlers,
  encryptJsonAesGcm,
  decryptJsonAesGcm,
  MAX_PDF_SIZE_BYTES,
} from "../src/index.js";

/**
 * Generates a syntactically valid 1-page PDF buffer containing real extractable text.
 */
function buildMinimalPdf(lines: string[]): Buffer {
  const escaped = lines
    .map((line, i) => {
      const safe = line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      return i === 0 ? `(${safe}) Tj` : `0 -16 Td (${safe}) Tj`;
    })
    .join("\n");
  const stream = `BT\n/F1 11 Tf\n40 760 Td\n${escaped}\nET\n`;

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

describe("@fta/s0-playbook — S0 Weaponry, PDF Bookshelf, 8-Dim ICP, Reverse-ICP & Connectivity", () => {
  let tmpDir: string;
  let service: S0PlaybookService;
  let handlers: ReturnType<typeof createS0Handlers>;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-s0-test-"));
    service = new S0PlaybookService(tmpDir);
    handlers = createS0Handlers(service);
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("AES-256-GCM credential helper round-trips secrets cleanly", () => {
    const envelope = encryptJsonAesGcm({ llm: { apiKey: "sk-test-123" } }, "my-secret-key");
    expect(envelope.alg).toBe("aes-256-gcm");
    expect(envelope.ciphertext).not.toContain("sk-test-123");
    const decrypted = decryptJsonAesGcm<{ llm: { apiKey: string } }>(envelope, "my-secret-key");
    expect(decrypted.llm.apiKey).toBe("sk-test-123");
  });

  it("lists and applies built-in foreign-trade industry templates (valves, auto-parts, lighting, consumer)", async () => {
    const listRes = await handlers.listTemplates();
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { ok: boolean; templates: Array<{ id: string }> };
    expect(listJson.ok).toBe(true);
    expect(listJson.templates.map((t) => t.id)).toEqual(
      expect.arrayContaining(["industrial-valves", "auto-parts", "led-lighting", "consumer-home"]),
    );

    const applyRes = await handlers.applyTemplate(
      new Request("http://localhost/api/s0/icp/templates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ templateId: "industrial-valves", scope: "both" }),
      }),
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as {
      ok: boolean;
      company: { process: { hsCodes: string[] } };
      icp: {
        dmuAndSignals: { targetDmuRoles: Array<{ titleEn: string; localizedTitles: { de?: string } }> };
        multiLangSearchQueries: Array<{ country: string; fullQuery: string }>;
      };
    };
    expect(applied.company.process.hsCodes).toContain("8481.80");
    expect(applied.icp.dmuAndSignals.targetDmuRoles.some((r) => r.localizedTitles.de === "Einkaufsleiter")).toBe(true);
    expect(applied.icp.multiLangSearchQueries.some((q) => q.fullQuery.includes("-alibaba"))).toBe(true);
  });

  it("supports uploading, previewing, binding, and unbinding multiple product catalog PDFs (DoD #1)", async () => {
    // 1. Create two product lines
    const p1Res = await handlers.createProduct(
      new Request("http://localhost/api/s0/company/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "SS316L Flanged Ball Valve DN50",
          skuCode: "BV-316L-DN50",
          hsCode: "8481.80",
          materials: ["SS316L"],
          moq: "50 pcs",
        }),
      }),
    );
    expect(p1Res.status).toBe(201);
    const p1 = ((await p1Res.json()) as { product: { id: string } }).product;

    const p2Res = await handlers.createProduct(
      new Request("http://localhost/api/s0/company/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Pneumatic Wafer Butterfly Valve PN16",
          skuCode: "BF-PN16-100",
          hsCode: "8481.80",
          materials: ["SS304", "EPDM"],
          moq: "100 pcs",
        }),
      }),
    );
    expect(p2Res.status).toBe(201);
    const p2 = ((await p2Res.json()) as { product: { id: string } }).product;

    // 2. Reject invalid non-PDF upload
    const badRes = await handlers.uploadAsset(
      new Request("http://localhost/api/s0/assets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fileName: "fake.pdf",
          contentBase64: Buffer.from("not-a-pdf").toString("base64"),
        }),
      }),
    );
    expect(badRes.status).toBe(400);

    // 3. Reject oversized PDF (> 10MB)
    const oversizedBuf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(MAX_PDF_SIZE_BYTES + 16)]);
    await expect(
      service.uploadAsset({ buffer: oversizedBuf, originalFileName: "huge.pdf" }),
    ).rejects.toThrow(/maximum allowed size/i);

    // 4. Upload 2 real PDF catalogs (one via JSON base64, one via multipart/form-data)
    const pdf1Buf = buildMinimalPdf([
      "Wenzhou Apex Fluid Control Co., Ltd.",
      "2026 Stainless Steel Ball Valve Catalog - SS316L PN40 CE PED API 6D",
      "HS Code: 8481.80 | MOQ: 50 pcs | Sample lead time: 10 days",
      "Model: BV-316L-DN50 - Full Bore Flanged Ball Valve",
    ]);
    const pdf2Buf = buildMinimalPdf([
      "Wenzhou Apex Fluid Control Co., Ltd.",
      "Butterfly Valve & Pneumatic Actuator Engineering Handbook",
      "ISO 9001 & DIN EN 10204 3.1 Traceable Production",
    ]);

    const up1Res = await handlers.uploadAsset(
      new Request("http://localhost/api/s0/assets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fileName: "apex-ball-valve-catalog-2026.pdf",
          contentBase64: pdf1Buf.toString("base64"),
          title: "2026 316L Ball Valve Catalog (EN)",
          language: "en",
          category: "catalog",
          skuTags: ["BV-316L-DN50", "SS316L"],
          boundProductIds: [p1.id],
        }),
      }),
    );
    expect(up1Res.status).toBe(201);
    const asset1 = ((await up1Res.json()) as { asset: { id: string; pageCount: number; boundProductIds: string[] } }).asset;
    expect(asset1.pageCount).toBeGreaterThanOrEqual(1);
    expect(asset1.boundProductIds).toContain(p1.id);

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(pdf2Buf)], { type: "application/pdf" }), "apex-butterfly-handbook.pdf");
    form.append("title", "Butterfly Valve Engineering Handbook");
    form.append("language", "en");
    form.append("category", "brochure");
    form.append("skuTags", "BF-PN16-100,PN16");
    const up2Res = await handlers.uploadAsset(
      new Request("http://localhost/api/s0/assets", {
        method: "POST",
        body: form,
      }),
    );
    expect(up2Res.status).toBe(201);
    const asset2 = ((await up2Res.json()) as { asset: { id: string } }).asset;

    // 5. Bind asset2 to BOTH p1 and p2
    const bindRes = await handlers.bindAsset(
      new Request(`http://localhost/api/s0/assets/${asset2.id}/bind`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productIds: [p1.id, p2.id] }),
      }),
      asset2.id,
    );
    expect(bindRes.status).toBe(200);
    const boundAsset2 = ((await bindRes.json()) as { asset: { boundProductIds: string[] } }).asset;
    expect(boundAsset2.boundProductIds).toEqual(expect.arrayContaining([p1.id, p2.id]));

    // Verify two-way binding synced to products
    const products = await service.listProducts();
    const p1Reloaded = products.find((p) => p.id === p1.id)!;
    expect(p1Reloaded.boundAssetIds).toEqual(expect.arrayContaining([asset1.id, asset2.id]));

    // 6. Preview PDF stream (inline + download)
    const previewRes = await handlers.previewAsset(
      new Request(`http://localhost/api/s0/assets/${asset1.id}/preview`),
      asset1.id,
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("content-type")).toBe("application/pdf");
    expect(previewRes.headers.get("content-disposition")).toContain("inline");
    const previewBytes = Buffer.from(await previewRes.arrayBuffer());
    expect(previewBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(previewBytes.equals(pdf1Buf)).toBe(true);

    // 7. Filter assets by productId
    const filteredRes = await handlers.listAssets(
      new Request(`http://localhost/api/s0/assets?productId=${p2.id}`),
    );
    const filtered = (await filteredRes.json()) as { assets: Array<{ id: string }> };
    expect(filtered.assets.map((a) => a.id)).toEqual([asset2.id]);
  });

  it("extracts company fields with sourcePage provenance via SSE & runs AI profile diagnostics", async () => {
    const catalogPdf = buildMinimalPdf([
      "Zhejiang Titan Precision Valves Co., Ltd.",
      "Established in 2008 | 18,500 sqm factory | 12 production lines",
      "OEM & ODM Manufacturer of SS316L Industrial Ball Valves (HS 8481.80)",
      "Certifications: CE, PED, API 6D, ISO 9001, RoHS",
      "MOQ: 50 pcs | Sample lead time: 7 days | Delivery: 30 days | FOB CIF DDP | T/T L/C",
      "Model: TV-900 - High Pressure 316L Trunnion Ball Valve",
      "Contact: export@titan-valves.cn | WhatsApp: +86 138 0013 8000",
    ]);

    const res = await handlers.extractCompany(
      new Request("http://localhost/api/s0/company/extract", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          fileName: "titan-2026-catalog.pdf",
          contentBase64: catalogPdf.toString("base64"),
          stream: true,
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await res.text();
    expect(sseBody).toContain("event: scan_page");
    expect(sseBody).toContain("event: diagnostics");
    expect(sseBody).toContain("event: result");

    const companyRes = await handlers.getCompany();
    const companyData = (await companyRes.json()) as {
      profile: {
        factory: { companyNameEn: string; foundedYear: number | null; factoryAreaSqm: number | null };
        certifications: { productCertifications: string[]; systemCertifications: string[] };
        fieldProvenance: Record<string, { sourcePage?: number }>;
      };
      diagnostics: { completenessScore: number; grade: string };
    };
    expect(companyData.profile.factory.companyNameEn).toContain("Titan");
    expect(companyData.profile.factory.foundedYear).toBe(2008);
    expect(companyData.profile.factory.factoryAreaSqm).toBe(18500);
    expect(companyData.profile.certifications.productCertifications).toEqual(
      expect.arrayContaining(["CE", "API 6D"]),
    );
    expect(Object.keys(companyData.profile.fieldProvenance).length).toBeGreaterThan(3);
    expect(companyData.diagnostics.completenessScore).toBeGreaterThanOrEqual(65);
  });

  it("scores prospects with DMU (采购决策人) priority, hard knock-outs, and self-learning feedback rules", async () => {
    // Prospect A: German distributor with named Einkaufsleiter (DMU) -> should score Grade A
    const simGoodRes = await handlers.simulateIcp(
      new Request("http://localhost/api/s0/icp/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prospect: {
            domain: "vortex-armaturen.de",
            companyName: "Vortex Industriearmaturen GmbH",
            country: "DE",
            channelTier: "regional_distributor",
            websiteText:
              "Vortex Armaturen Großhandel für Kugelhahn 316L, butterfly valve, DIN EN 10204 3.1, CE PED, Impressum Geschäftsführer",
            products: ["ball valve", "Kugelhahn", "butterfly valve"],
            certifications: ["CE", "PED 2014/68/EU", "ISO 9001"],
            signals: ["impressum", "PED"],
            estimatedAnnualImportUsd: 800000,
            dmuContacts: [
              {
                name: "Markus Schneider",
                title: "Einkaufsleiter (Head of Procurement)",
                email: "m.schneider@vortex-armaturen.de",
                verifiedConfidence: 94,
              },
            ],
          },
        }),
      }),
    );
    const simGood = ((await simGoodRes.json()) as {
      result: {
        score: number;
        grade: string;
        knockedOut: boolean;
        dimensionBreakdown: { dmuReachability: { raw: number } };
      };
    }).result;
    expect(simGood.knockedOut).toBe(false);
    expect(simGood.grade).toBe("A");
    expect(simGood.dimensionBreakdown.dmuReachability.raw).toBeGreaterThanOrEqual(90);

    // Same buyer but with ONLY generic info@ inbox -> DMU reachability must be penalized!
    const simGenericRes = await handlers.simulateIcp(
      new Request("http://localhost/api/s0/icp/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prospect: {
            domain: "vortex-armaturen.de",
            companyName: "Vortex Industriearmaturen GmbH",
            country: "DE",
            channelTier: "regional_distributor",
            websiteText: "Kugelhahn ball valve CE PED",
            products: ["ball valve"],
            certifications: ["CE"],
            signals: [],
            dmuContacts: [{ title: "General Contact", email: "info@vortex-armaturen.de", verifiedConfidence: 90 }],
          },
        }),
      }),
    );
    const simGeneric = ((await simGenericRes.json()) as {
      result: { dimensionBreakdown: { dmuReachability: { raw: number } } };
    }).result;
    expect(simGeneric.dimensionBreakdown.dmuReachability.raw).toBeLessThan(50);

    // Prospect B: Competitor factory -> Hard Knock-out -> score 0, Grade D
    const simCompRes = await handlers.simulateIcp(
      new Request("http://localhost/api/s0/icp/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prospect: {
            domain: "wz-valve-factory.cn",
            companyName: "Wenzhou Valve Factory Co., Ltd",
            country: "CN",
            channelTier: "competitor_factory",
            websiteText: "Leading China valve factory OEM foundry in Wenzhou",
            products: ["ball valve"],
            certifications: ["CE"],
            signals: [],
            dmuContacts: [],
          },
        }),
      }),
    );
    const simComp = ((await simCompRes.json()) as {
      result: { score: number; grade: string; knockedOut: boolean; knockoutReasons: string[] };
    }).result;
    expect(simComp.knockedOut).toBe(true);
    expect(simComp.score).toBe(0);
    expect(simComp.grade).toBe("D");

    // Self-learning feedback rule: submit false_positive -> accept -> immediately knocks out matching prospect!
    const fbRes = await handlers.submitFeedback(
      new Request("http://localhost/api/s0/icp/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          feedbackType: "false_positive",
          domain: "dropship-plumbing.de",
          companyName: "Dropship Plumbing Shop",
          userReason: '该站实为小型零售五金网店，特征词 "Baumarkt Filiale"',
          autoAccept: false,
        }),
      }),
    );
    expect(fbRes.status).toBe(201);
    const fbRule = ((await fbRes.json()) as { rule: { id: string; proposedValue: string; status: string } }).rule;
    expect(fbRule.status).toBe("pending");
    expect(fbRule.proposedValue).toBe("Baumarkt Filiale");

    const acceptRes = await handlers.patchFeedback(
      new Request(`http://localhost/api/s0/icp/feedback/${fbRule.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "accepted" }),
      }),
      fbRule.id,
    );
    expect(acceptRes.status).toBe(200);

    const simAfterPatchRes = await handlers.simulateIcp(
      new Request("http://localhost/api/s0/icp/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prospect: {
            domain: "another-shop.de",
            companyName: "Mini Plumbing",
            country: "DE",
            channelTier: "regional_distributor",
            websiteText: "Kugelhahn kaufen in unserer Baumarkt Filiale vor Ort",
            products: ["Kugelhahn"],
            certifications: [],
            signals: [],
            dmuContacts: [],
          },
        }),
      }),
    );
    const simAfterPatch = ((await simAfterPatchRes.json()) as {
      result: { knockedOut: boolean; knockoutReasons: string[] };
    }).result;
    expect(simAfterPatch.knockedOut).toBe(true);
    expect(simAfterPatch.knockoutReasons.some((r) => r.includes("Baumarkt Filiale"))).toBe(true);
  });

  it("tests LLM / Search / Fetch / SMTP / IMAP / Feishu / WeCom connectivity with clear diagnostics (DoD #3)", async () => {
    // Spin up a local mock HTTP server to deterministically verify real HTTP probe requests & diagnostics
    const mockServer = http.createServer((req, res) => {
      const url = req.url || "/";
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (url === "/v1/chat/completions") {
          if (req.headers.authorization !== "Bearer sk-valid-key") {
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              model: "deepseek-chat",
              choices: [{ message: { content: "OK" } }],
            }),
          );
          return;
        }
        if (url === "/search") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ results: [{ title: "Test Valve Buyer" }] }));
          return;
        }
        if (url === "/feishu-ok") {
          const parsed = JSON.parse(body || "{}") as { sign?: string; timestamp?: string };
          if (!parsed.sign || !parsed.timestamp) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ code: 19021, msg: "sign match fail" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: 0, msg: "success" }));
          return;
        }
        if (url === "/feishu-bad-sign") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: 19021, msg: "sign match fail" }));
          return;
        }
        if (url === "/wecom-ok") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
          return;
        }
        if (url === "/wecom-bad-key") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ errcode: 93000, errmsg: "invalid webhook url" }));
          return;
        }
        res.writeHead(404);
        res.end("Not found");
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = mockServer.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const batchRes = await handlers.testConnectivity(
        new Request("http://localhost/api/s0/connectivity/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tests: [
              {
                channel: "llm",
                provider: "deepseek",
                config: { baseUrl: `${base}/v1`, apiKey: "sk-valid-key", model: "deepseek-chat" },
              },
              {
                channel: "llm",
                provider: "deepseek",
                config: { baseUrl: `${base}/v1`, apiKey: "sk-wrong-key", model: "deepseek-chat" },
              },
              {
                channel: "search",
                provider: "tavily",
                config: { baseUrl: `${base}/search`, apiKey: "tvly-test-key" },
              },
              {
                channel: "feishu",
                config: { webhookUrl: `${base}/feishu-ok`, secret: "test-secret" },
              },
              {
                channel: "feishu",
                config: { webhookUrl: `${base}/feishu-bad-sign`, secret: "wrong-secret" },
              },
              {
                channel: "wecom",
                config: { webhookUrl: `${base}/wecom-ok` },
              },
              {
                channel: "wecom",
                config: { webhookUrl: `${base}/wecom-bad-key` },
              },
              {
                channel: "smtp",
                config: { host: "127.0.0.1", port: 1, secure: false, user: "a@b.com", pass: "secret" },
                timeoutMs: 2500,
              },
              {
                channel: "imap",
                config: { host: "127.0.0.1", port: 1, secure: false, user: "a@b.com", pass: "secret" },
                timeoutMs: 2500,
              },
            ],
          }),
        }),
      );

      expect(batchRes.status).toBe(200);
      const data = (await batchRes.json()) as {
        ok: boolean;
        results: Array<{
          channel: string;
          ok: boolean;
          statusCode: number | null;
          diagnostic: string;
          suggestion: string;
        }>;
      };
      expect(data.results).toHaveLength(9);

      // LLM valid -> ok
      expect(data.results[0]!.ok).toBe(true);
      // LLM 401 -> diagnostic explains auth failure
      expect(data.results[1]!.ok).toBe(false);
      expect(data.results[1]!.statusCode).toBe(401);
      expect(data.results[1]!.diagnostic).toContain("鉴权失败");
      // Search -> ok
      expect(data.results[2]!.ok).toBe(true);
      // Feishu valid with HMAC sign -> ok
      expect(data.results[3]!.ok).toBe(true);
      // Feishu bad sign (19021) -> explicit sign suggestion
      expect(data.results[4]!.ok).toBe(false);
      expect(data.results[4]!.suggestion).toContain("19021");
      // WeCom ok
      expect(data.results[5]!.ok).toBe(true);
      // WeCom invalid key (93000) -> explicit suggestion
      expect(data.results[6]!.ok).toBe(false);
      expect(data.results[6]!.suggestion).toContain("93000");
      // SMTP refused -> explicit diagnostic
      expect(data.results[7]!.ok).toBe(false);
      expect(data.results[7]!.diagnostic).toMatch(/拒绝连接|ECONNREFUSED|超时/);
      // IMAP refused -> explicit diagnostic
      expect(data.results[8]!.ok).toBe(false);
      expect(data.results[8]!.diagnostic).toMatch(/拒绝连接|ECONNREFUSED|超时/);
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it("reverse-engineers structured 8-dim ICP, competitor exclusions & DMU roles from 2 real overseas buyer URLs in < 30s (DoD #2)", async () => {
    const t0 = Date.now();
    const res = await handlers.reverseIcp(
      new Request("http://localhost/api/s0/icp/reverse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          urls: [
            "https://www.gemu-group.com",
            "https://www.ari-armaturen.com",
          ],
          apply: true,
          hintIndustry: "Industrial Valves & Fluid Control",
          timeoutMs: 25000,
        }),
      }),
    );
    const elapsedMs = Date.now() - t0;

    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(30000);

    const payload = (await res.json()) as {
      ok: boolean;
      durationMs: number;
      mode: string;
      appliedToIcp: boolean;
      benchmarkEvidences: Array<{
        normalizedDomain: string;
        detectedCountry: string;
        pagesFetched: Array<{ status: string; chars: number }>;
      }>;
      competitorExclusionKeywords: string[];
      recommendedDmuRoles: Array<{ titleEn: string; priorityWeight: number }>;
      multiLangSearchQueries: Array<{ fullQuery: string }>;
    };

    expect(payload.ok).toBe(true);
    expect(payload.durationMs).toBeLessThan(30000);
    expect(payload.appliedToIcp).toBe(true);
    expect(payload.benchmarkEvidences).toHaveLength(2);
    expect(payload.benchmarkEvidences.some((e) => e.pagesFetched.some((p) => p.status !== "failed"))).toBe(true);
    expect(payload.competitorExclusionKeywords.length).toBeGreaterThanOrEqual(5);
    expect(payload.recommendedDmuRoles.length).toBeGreaterThanOrEqual(2);
    expect(payload.multiLangSearchQueries.length).toBeGreaterThanOrEqual(1);

    // Second run should hit local 14-day Markdown page cache in data/cache/pages/
    const healthRes = await handlers.getHealth();
    const health = (await healthRes.json()) as { cachedPagesCount: number; targetDmuRolesCount: number };
    expect(health.cachedPagesCount).toBeGreaterThan(0);
    expect(health.targetDmuRolesCount).toBeGreaterThanOrEqual(2);
  });
});
