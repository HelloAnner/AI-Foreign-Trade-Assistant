import { NextRequest } from "next/server";
import { z } from "zod";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ExhibitorImportJsonSchema = z
  .object({
    expoName: z.string().min(1).default("Trade Show Exhibitor Directory"),
    expoDate: z.string().optional(),
    location: z.string().optional(),
    url: z.string().url().optional(),
    fileName: z.string().optional(),
    fileBase64: z.string().optional(),
    maxExhibitors: z.number().int().min(1).max(100).default(100),
    maxPages: z.number().int().min(1).max(8).default(5),
    concurrency: z.number().int().min(1).max(12).default(6),
    runS2Backcheck: z.boolean().default(true),
  })
  .refine((v) => Boolean(v.url || v.fileBase64), {
    message: "请提供参展商目录网页 URL 或上传 Excel/CSV 文件",
  });

/**
 * POST /api/expo/exhibitors/import
 * Universal trade show exhibitor directory scraper (URL 3-tier adaptive + Excel/CSV upload).
 * Extracts company/booth/country/category/website, resolves missing websites, and feeds into S2 backcheck.
 */
export async function POST(req: NextRequest) {
  const expo = await getExpoOrchestrator();
  const contentType = req.headers.get("content-type") ?? "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const expoName = String(form.get("expoName") || "Trade Show Exhibitor Directory").trim();
      const expoDate = form.get("expoDate") ? String(form.get("expoDate")) : undefined;
      const location = form.get("location") ? String(form.get("location")) : undefined;
      const runS2Backcheck = form.get("runS2Backcheck") !== "false";
      const maxExhibitors = Math.min(100, Math.max(1, Number(form.get("maxExhibitors") || 100) || 100));
      const file = form.get("file");

      if (!(file instanceof File) || file.size === 0) {
        return jsonError("请上传有效的 .xlsx 或 .csv 参展商名单文件（字段名 file）", 400);
      }
      const fileBuffer = Buffer.from(await file.arrayBuffer());
      const res = await expo.scrapeAndEnrichExhibitors({
        expoName,
        expoDate,
        location,
        fileName: file.name,
        fileBuffer,
        maxExhibitors,
        runS2Backcheck,
      });
      return jsonOk({ ok: true, ...res }, 201);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
    const parsed = ExhibitorImportJsonSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Validation failed", 400, parsed.error.flatten());
    }

    const res = await expo.scrapeAndEnrichExhibitors(parsed.data);
    return jsonOk({ ok: true, ...res }, 201);
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
