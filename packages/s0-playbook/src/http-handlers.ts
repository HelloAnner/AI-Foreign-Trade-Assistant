import { ZodError, z } from "zod";
import {
  BatchConnectivityTestSchema,
  CompanyProfilePatchSchema,
  FeedbackSubmissionSchema,
  IcpSimulateRequestSchema,
  PdfAssetBindSchema,
  PdfAssetUpdateSchema,
  ProductLineInputSchema,
  ReverseIcpRequestSchema,
} from "./schemas.js";
import { AssetValidationError } from "./pdf-assets.js";
import { S0PlaybookService } from "./service.js";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function errorResponse(err: unknown): Response {
  if (err instanceof ZodError) {
    return jsonResponse(
      {
        ok: false,
        error: "Validation failed",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      400,
    );
  }
  if (err instanceof AssetValidationError) {
    return jsonResponse({ ok: false, error: err.message }, err.statusCode);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return jsonResponse({ ok: false, error: msg }, 500);
}

function encodeSseEvent(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

function parseCommaList(val: FormDataEntryValue | null): string[] {
  if (typeof val !== "string" || !val.trim()) return [];
  try {
    const parsed = JSON.parse(val);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {
    // fallback to comma split
  }
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Creates framework-agnostic Web Fetch API handlers for all S0 REST endpoints.
 * Used directly by Next.js 15 App Router routes (`apps/web/src/app/api/s0/**`)
 * as well as Vitest API integration tests.
 */
export function createS0Handlers(service: S0PlaybookService) {
  return {
    // ---- GET /api/s0/health ----
    async getHealth(): Promise<Response> {
      try {
        return jsonResponse({ ok: true, ...(await service.getHealthSummary()) });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/PUT/PATCH /api/s0/company ----
    async getCompany(): Promise<Response> {
      try {
        const data = await service.getCompanyProfile();
        return jsonResponse({ ok: true, ...data });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async putCompany(req: Request): Promise<Response> {
      try {
        const body = await req.json();
        const profile = await service.replaceCompanyProfile(body);
        return jsonResponse({ ok: true, profile });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async patchCompany(req: Request): Promise<Response> {
      try {
        const body = CompanyProfilePatchSchema.parse(await req.json());
        const profile = await service.patchCompanyProfile(body);
        return jsonResponse({ ok: true, profile });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/POST /api/s0/company/products ----
    async listProducts(): Promise<Response> {
      try {
        const products = await service.listProducts();
        return jsonResponse({ ok: true, products });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async createProduct(req: Request): Promise<Response> {
      try {
        const body = ProductLineInputSchema.parse(await req.json());
        const product = await service.createProduct(body);
        return jsonResponse({ ok: true, product }, 201);
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- PUT/PATCH/DELETE /api/s0/company/products/:productId ----
    async updateProduct(req: Request, productId: string): Promise<Response> {
      try {
        const body = ProductLineInputSchema.partial().parse(await req.json());
        const product = await service.updateProduct(productId, body);
        if (!product) return jsonResponse({ ok: false, error: "Product not found" }, 404);
        return jsonResponse({ ok: true, product });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async deleteProduct(productId: string): Promise<Response> {
      try {
        const deleted = await service.deleteProduct(productId);
        if (!deleted) return jsonResponse({ ok: false, error: "Product not found" }, 404);
        return jsonResponse({ ok: true, deleted: true, productId });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- POST /api/s0/company/extract (multipart or JSON, supports SSE stream) ----
    async extractCompany(req: Request): Promise<Response> {
      try {
        const contentType = req.headers.get("content-type") || "";
        const wantsSse = (req.headers.get("accept") || "").includes("text/event-stream");

        let buffer: Buffer | undefined;
        let fileName: string | undefined;
        let mimeType: string | undefined;
        let rawText: string | undefined;
        let autoSaveAsset = true;
        let mergeIntoProfile = true;
        let streamMode = wantsSse;

        if (contentType.includes("multipart/form-data")) {
          const form = await req.formData();
          const file = form.get("file");
          if (file && typeof file !== "string") {
            buffer = Buffer.from(await file.arrayBuffer());
            fileName = file.name;
            mimeType = file.type;
          }
          const textVal = form.get("text");
          if (typeof textVal === "string" && textVal.trim()) rawText = textVal;
          if (form.get("autoSaveAsset") === "false") autoSaveAsset = false;
          if (form.get("mergeIntoProfile") === "false") mergeIntoProfile = false;
          if (form.get("stream") === "true") streamMode = true;
        } else {
          const body = (await req.json()) as {
            fileName?: string;
            contentBase64?: string;
            mimeType?: string;
            text?: string;
            autoSaveAsset?: boolean;
            mergeIntoProfile?: boolean;
            stream?: boolean;
          };
          if (body.contentBase64) {
            buffer = Buffer.from(body.contentBase64, "base64");
          }
          fileName = body.fileName;
          mimeType = body.mimeType;
          rawText = body.text;
          if (body.autoSaveAsset === false) autoSaveAsset = false;
          if (body.mergeIntoProfile === false) mergeIntoProfile = false;
          if (body.stream === true) streamMode = true;
        }

        if (!buffer && !rawText) {
          return jsonResponse(
            { ok: false, error: "Provide a file upload (multipart/form-data or contentBase64) or raw text." },
            400,
          );
        }

        if (streamMode) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                const result = await service.extractFromDocument({
                  buffer,
                  fileName,
                  mimeType,
                  rawText,
                  autoSaveAsset,
                  mergeIntoProfile,
                  onProgress: (ev) => controller.enqueue(encodeSseEvent(ev.type, ev)),
                });
                controller.enqueue(encodeSseEvent("result", { ok: true, ...result }));
              } catch (err) {
                controller.enqueue(
                  encodeSseEvent("error", {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  }),
                );
              } finally {
                controller.close();
              }
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
            },
          });
        }

        const result = await service.extractFromDocument({
          buffer,
          fileName,
          mimeType,
          rawText,
          autoSaveAsset,
          mergeIntoProfile,
        });
        return jsonResponse({ ok: true, ...result });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/POST /api/s0/company/diagnostics ----
    async getDiagnostics(): Promise<Response> {
      try {
        const diagnostics = await service.runDiagnostics({ useLlm: false });
        return jsonResponse({ ok: true, diagnostics });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async postDiagnostics(req: Request): Promise<Response> {
      try {
        let useLlm = true;
        try {
          const body = (await req.json()) as { useLlm?: boolean };
          if (typeof body.useLlm === "boolean") useLlm = body.useLlm;
        } catch {
          // empty body ok
        }
        const diagnostics = await service.runDiagnostics({ useLlm });
        return jsonResponse({ ok: true, diagnostics });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/POST /api/s0/assets ----
    async listAssets(req: Request): Promise<Response> {
      try {
        const url = new URL(req.url);
        const assets = await service.listAssets({
          productId: url.searchParams.get("productId") || undefined,
          category: url.searchParams.get("category") || undefined,
          language: url.searchParams.get("language") || undefined,
          tag: url.searchParams.get("tag") || undefined,
        });
        return jsonResponse({ ok: true, assets });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async uploadAsset(req: Request): Promise<Response> {
      try {
        const contentType = req.headers.get("content-type") || "";
        if (contentType.includes("multipart/form-data")) {
          const form = await req.formData();
          const file = form.get("file");
          if (!file || typeof file === "string") {
            return jsonResponse({ ok: false, error: "Missing multipart PDF file field `file`." }, 400);
          }
          const buffer = Buffer.from(await file.arrayBuffer());
          const uploaded = await service.uploadAsset({
            buffer,
            originalFileName: file.name || "catalog.pdf",
            title: typeof form.get("title") === "string" ? (form.get("title") as string) : undefined,
            language: typeof form.get("language") === "string" ? (form.get("language") as string) : "en",
            category:
              typeof form.get("category") === "string"
                ? (form.get("category") as "catalog" | "brochure" | "certification" | "quotation" | "test_report" | "other")
                : "catalog",
            skuTags: parseCommaList(form.get("skuTags")),
            boundProductIds: parseCommaList(form.get("boundProductIds")),
            description:
              typeof form.get("description") === "string" ? (form.get("description") as string) : "",
          });
          return jsonResponse({ ok: true, asset: uploaded.asset, pageCount: uploaded.asset.pageCount }, 201);
        }

        const body = z
          .object({
            fileName: z.string().min(1),
            contentBase64: z.string().min(4),
            title: z.string().optional(),
            language: z.string().optional(),
            category: z
              .enum(["catalog", "brochure", "certification", "quotation", "test_report", "other"])
              .optional(),
            skuTags: z.array(z.string()).optional(),
            boundProductIds: z.array(z.string()).optional(),
            description: z.string().optional(),
          })
          .parse(await req.json());

        const uploaded = await service.uploadAsset({
          buffer: Buffer.from(body.contentBase64, "base64"),
          originalFileName: body.fileName,
          title: body.title,
          language: body.language,
          category: body.category,
          skuTags: body.skuTags,
          boundProductIds: body.boundProductIds,
          description: body.description,
        });
        return jsonResponse({ ok: true, asset: uploaded.asset, pageCount: uploaded.asset.pageCount }, 201);
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/PATCH/DELETE /api/s0/assets/:assetId ----
    async getAsset(assetId: string): Promise<Response> {
      try {
        const asset = await service.getAsset(assetId);
        if (!asset) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        return jsonResponse({ ok: true, asset });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async patchAsset(req: Request, assetId: string): Promise<Response> {
      try {
        const patch = PdfAssetUpdateSchema.parse(await req.json());
        const asset = await service.updateAsset(assetId, patch);
        if (!asset) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        return jsonResponse({ ok: true, asset });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async deleteAsset(assetId: string): Promise<Response> {
      try {
        const deleted = await service.deleteAsset(assetId);
        if (!deleted) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        return jsonResponse({ ok: true, deleted: true, assetId });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET /api/s0/assets/:assetId/preview ----
    async previewAsset(req: Request, assetId: string): Promise<Response> {
      try {
        const found = await service.readAssetBuffer(assetId);
        if (!found) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        const url = new URL(req.url);
        const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
        const encodedName = encodeURIComponent(found.asset.originalFileName);
        return new Response(new Uint8Array(found.buffer), {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "content-length": String(found.buffer.length),
            "content-disposition": `${disposition}; filename="${found.asset.originalFileName}"; filename*=UTF-8''${encodedName}`,
            "x-asset-id": found.asset.id,
            "x-asset-sha256": found.asset.sha256,
            "cache-control": "private, max-age=3600",
          },
        });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- POST/DELETE /api/s0/assets/:assetId/bind ----
    async bindAsset(req: Request, assetId: string): Promise<Response> {
      try {
        const body = PdfAssetBindSchema.parse(await req.json());
        const asset = await service.bindAsset(assetId, body.productIds);
        if (!asset) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        return jsonResponse({ ok: true, asset });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async unbindAsset(req: Request, assetId: string): Promise<Response> {
      try {
        const body = PdfAssetBindSchema.parse(await req.json());
        const asset = await service.unbindAsset(assetId, body.productIds);
        if (!asset) return jsonResponse({ ok: false, error: "PDF asset not found" }, 404);
        return jsonResponse({ ok: true, asset });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/PUT/PATCH /api/s0/icp ----
    async getIcp(): Promise<Response> {
      try {
        const data = await service.getIcpProfile();
        return jsonResponse({ ok: true, ...data });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async saveIcp(req: Request): Promise<Response> {
      try {
        const body = await req.json();
        const icp = await service.saveIcpProfile(body);
        return jsonResponse({ ok: true, icp });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/POST /api/s0/icp/templates ----
    async listTemplates(): Promise<Response> {
      try {
        return jsonResponse({ ok: true, templates: service.listTemplates() });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async applyTemplate(req: Request): Promise<Response> {
      try {
        const body = z
          .object({
            templateId: z.string().min(1),
            scope: z.enum(["both", "company", "icp"]).optional().default("both"),
          })
          .parse(await req.json());
        const applied = await service.applyTemplate(body.templateId, body.scope);
        if (!applied) return jsonResponse({ ok: false, error: "Industry template not found" }, 404);
        return jsonResponse({ ok: true, ...applied });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- POST /api/s0/icp/reverse ----
    async reverseIcp(req: Request): Promise<Response> {
      try {
        const body = ReverseIcpRequestSchema.parse(await req.json());
        const wantsSse =
          body.stream || (req.headers.get("accept") || "").includes("text/event-stream");

        if (wantsSse) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                const result = await service.reverseEngineerIcp(body, {
                  onProgress: (ev) => controller.enqueue(encodeSseEvent(ev.type, ev)),
                });
                controller.enqueue(encodeSseEvent("result", { ok: true, ...result }));
              } catch (err) {
                controller.enqueue(
                  encodeSseEvent("error", {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  }),
                );
              } finally {
                controller.close();
              }
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
            },
          });
        }

        const result = await service.reverseEngineerIcp(body);
        return jsonResponse({ ok: true, ...result });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- POST /api/s0/icp/simulate ----
    async simulateIcp(req: Request): Promise<Response> {
      try {
        const body = IcpSimulateRequestSchema.parse(await req.json());
        const result = await service.simulateIcp(body);
        return jsonResponse({ ok: true, result });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- GET/POST /api/s0/icp/feedback & PATCH/DELETE /api/s0/icp/feedback/:ruleId ----
    async listFeedback(): Promise<Response> {
      try {
        const rules = await service.listFeedbackRules();
        return jsonResponse({ ok: true, rules });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async submitFeedback(req: Request): Promise<Response> {
      try {
        const body = FeedbackSubmissionSchema.parse(await req.json());
        const res = await service.submitFeedback(body);
        return jsonResponse({ ok: true, ...res }, 201);
      } catch (err) {
        return errorResponse(err);
      }
    },

    async patchFeedback(req: Request, ruleId: string): Promise<Response> {
      try {
        const body = z
          .object({ status: z.enum(["pending", "accepted", "rejected"]) })
          .parse(await req.json());
        const res = await service.updateFeedbackStatus(ruleId, body.status);
        if (!res) return jsonResponse({ ok: false, error: "Feedback rule not found" }, 404);
        return jsonResponse({ ok: true, ...res });
      } catch (err) {
        return errorResponse(err);
      }
    },

    async deleteFeedback(ruleId: string): Promise<Response> {
      try {
        const deleted = await service.deleteFeedback(ruleId);
        if (!deleted) return jsonResponse({ ok: false, error: "Feedback rule not found" }, 404);
        return jsonResponse({ ok: true, deleted: true, ruleId });
      } catch (err) {
        return errorResponse(err);
      }
    },

    // ---- POST /api/s0/connectivity/test ----
    async testConnectivity(req: Request): Promise<Response> {
      try {
        const body = BatchConnectivityTestSchema.parse(await req.json());
        if ("tests" in body) {
          const results = await service.testConnectivityBatch(body.tests);
          const allOk = results.every((r) => r.ok);
          return jsonResponse({ ok: true, allOk, results });
        }
        const result = await service.testConnectivity(body);
        return jsonResponse({ ok: true, result });
      } catch (err) {
        return errorResponse(err);
      }
    },
  };
}

export type S0Handlers = ReturnType<typeof createS0Handlers>;
