import { NextRequest } from "next/server";
import {
  CsvImportSourceKindSchema,
  type CsvCanonicalField,
  type CsvImportSourceKind,
} from "@fta/csv-crm";
import { getCsvRevivalEngine } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const engine = await getCsvRevivalEngine();
  const batches = await engine.listBatches();
  return jsonOk({ ok: true, batches });
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") ?? "";
    let buffer: Buffer | undefined;
    let fileName = "dead-list.csv";
    let batchName: string | undefined;
    let preferredSheet: string | undefined;
    let sourceKind: CsvImportSourceKind | undefined;
    let columnMapping: Record<string, CsvCanonicalField> | undefined;
    let category: string | undefined;
    let targetCountries: string[] | undefined;
    let verifyDmu = true;
    let useLlmMapping = false;
    let useLlmJudge = false;
    let runSync = false;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return jsonError("Missing multipart file field `file`", 400);
      }
      buffer = Buffer.from(await file.arrayBuffer());
      fileName = file.name || fileName;
      if (typeof form.get("batchName") === "string") batchName = String(form.get("batchName")).trim() || undefined;
      if (typeof form.get("sheet") === "string") preferredSheet = String(form.get("sheet")).trim() || undefined;
      if (typeof form.get("sourceKind") === "string") {
        const parsedKind = CsvImportSourceKindSchema.safeParse(form.get("sourceKind"));
        if (parsedKind.success) sourceKind = parsedKind.data;
      }
      if (typeof form.get("columnMapping") === "string" && String(form.get("columnMapping")).trim()) {
        columnMapping = JSON.parse(String(form.get("columnMapping"))) as Record<string, CsvCanonicalField>;
      }
      if (typeof form.get("category") === "string") category = String(form.get("category")).trim() || undefined;
      if (typeof form.get("targetCountries") === "string" && String(form.get("targetCountries")).trim()) {
        const raw = String(form.get("targetCountries")).trim();
        targetCountries = raw.startsWith("[")
          ? (JSON.parse(raw) as string[])
          : raw.split(",").map((s) => s.trim()).filter(Boolean);
      }
      if (form.get("verifyDmu") === "false") verifyDmu = false;
      if (form.get("useLlmMapping") === "true") useLlmMapping = true;
      if (form.get("useLlmJudge") === "true") useLlmJudge = true;
      if (form.get("runSync") === "true") runSync = true;
    } else {
      const body = (await req.json()) as {
        fileName?: string;
        contentBase64?: string;
        text?: string;
        batchName?: string;
        sheet?: string;
        sourceKind?: CsvImportSourceKind;
        columnMapping?: Record<string, CsvCanonicalField>;
        category?: string;
        targetCountries?: string[];
        verifyDmu?: boolean;
        useLlmMapping?: boolean;
        useLlmJudge?: boolean;
        runSync?: boolean;
      };
      if (body.fileName) fileName = body.fileName;
      if (body.contentBase64) {
        buffer = Buffer.from(body.contentBase64, "base64");
      } else if (typeof body.text === "string") {
        buffer = Buffer.from(body.text, "utf8");
      }
      batchName = body.batchName;
      preferredSheet = body.sheet;
      if (body.sourceKind) {
        const parsedKind = CsvImportSourceKindSchema.safeParse(body.sourceKind);
        if (parsedKind.success) sourceKind = parsedKind.data;
      }
      columnMapping = body.columnMapping;
      category = body.category;
      targetCountries = body.targetCountries;
      if (body.verifyDmu === false) verifyDmu = false;
      if (body.useLlmMapping === true) useLlmMapping = true;
      if (body.useLlmJudge === true) useLlmJudge = true;
      if (body.runSync === true) runSync = true;
    }

    if (!buffer || buffer.length === 0) {
      return jsonError("Provide a non-empty CSV or XLSX payload (`file`, `contentBase64`, or `text`).", 400);
    }

    const engine = await getCsvRevivalEngine();
    const batch = await engine.startImportBatch({
      buffer,
      fileName,
      batchName,
      preferredSheet,
      sourceKind,
      columnMapping,
      category,
      targetCountries,
      verifyDmu,
      useLlmMapping,
      useLlmJudge,
      runSync,
    });

    return jsonOk({ ok: true, batch }, 201);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 400);
  }
}
