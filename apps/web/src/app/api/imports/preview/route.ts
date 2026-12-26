import { NextRequest } from "next/server";
import { getCsvRevivalEngine } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") ?? "";
    let buffer: Buffer | undefined;
    let fileName = "upload.csv";
    let preferredSheet: string | undefined;
    let useLlmMapping = false;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return jsonError("Missing multipart file field `file`", 400);
      }
      buffer = Buffer.from(await file.arrayBuffer());
      fileName = file.name || fileName;
      const sheetVal = form.get("sheet");
      if (typeof sheetVal === "string" && sheetVal.trim()) preferredSheet = sheetVal.trim();
      if (form.get("useLlmMapping") === "true") useLlmMapping = true;
    } else {
      const body = (await req.json()) as {
        fileName?: string;
        contentBase64?: string;
        text?: string;
        sheet?: string;
        useLlmMapping?: boolean;
      };
      if (body.fileName) fileName = body.fileName;
      if (body.contentBase64) {
        buffer = Buffer.from(body.contentBase64, "base64");
      } else if (typeof body.text === "string") {
        buffer = Buffer.from(body.text, "utf8");
      }
      preferredSheet = body.sheet;
      useLlmMapping = Boolean(body.useLlmMapping);
    }

    if (!buffer || buffer.length === 0) {
      return jsonError("Provide a non-empty CSV or XLSX file (`file`, `contentBase64`, or `text`).", 400);
    }

    const engine = await getCsvRevivalEngine();
    const preview = await engine.previewImport({
      buffer,
      fileName,
      preferredSheet,
      useLlmMapping,
    });

    return jsonOk({ ok: true, preview });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 400);
  }
}
