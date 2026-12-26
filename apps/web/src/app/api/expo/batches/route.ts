import { NextRequest } from "next/server";
import { z } from "zod";
import { VisionSlotGuardrailError, type RawCardImageInput } from "@fta/expo-engine";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const JsonCardSchema = z.object({
  id: z.string().optional(),
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  imageBase64: z.string().optional(),
  imageData: z.string().optional(),
  backImageBase64: z.string().optional(),
  backImageData: z.string().optional(),
  backMimeType: z.string().optional(),
  boothNotes: z.string().optional(),
  voiceNoteTranscript: z.string().optional(),
  boothNo: z.string().optional(),
});

const CreateBatchJsonSchema = z.object({
  expoName: z.string().min(1).default("International Trade Show"),
  expoDate: z.string().optional(),
  location: z.string().optional(),
  mode: z.enum(["booth_qr_live", "post_expo_batch_ocr"]).default("post_expo_batch_ocr"),
  concurrency: z.number().int().min(1).max(12).default(6),
  runS2Backcheck: z.boolean().default(true),
  async: z.boolean().default(true),
  cards: z.array(JsonCardSchema).min(1).max(100),
});

/**
 * GET /api/expo/batches
 * Lists all expo card & exhibitor batches ordered newest-first.
 */
export async function GET() {
  const expo = await getExpoOrchestrator();
  const batches = await expo.listBatches();
  return jsonOk({
    ok: true,
    count: batches.length,
    batches,
  });
}

/**
 * POST /api/expo/batches
 * Accepts multipart/form-data (drag-and-drop 30+ business card images) OR JSON base64 payloads.
 * Runs A4 native multimodal direct recognition (concurrency=6) + 2-level website resolution + S2 merge/upgrade.
 */
export async function POST(req: NextRequest) {
  const expo = await getExpoOrchestrator();
  const contentType = req.headers.get("content-type") ?? "";

  try {
    let expoName = "International Trade Show";
    let expoDate: string | undefined;
    let location: string | undefined;
    let mode: "booth_qr_live" | "post_expo_batch_ocr" = "post_expo_batch_ocr";
    let concurrency = 6;
    let runS2Backcheck = true;
    let runAsync = true;
    const cards: RawCardImageInput[] = [];

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      expoName = String(form.get("expoName") || expoName).trim() || expoName;
      expoDate = form.get("expoDate") ? String(form.get("expoDate")) : undefined;
      location = form.get("location") ? String(form.get("location")) : undefined;
      if (form.get("mode") === "booth_qr_live") mode = "booth_qr_live";
      if (form.get("concurrency")) {
        concurrency = Math.min(12, Math.max(1, Number(form.get("concurrency")) || 6));
      }
      if (form.get("runS2Backcheck") === "false") runS2Backcheck = false;
      if (form.get("async") === "false") runAsync = false;

      const sharedNotes = form.get("boothNotes") ? String(form.get("boothNotes")) : undefined;
      const files = [
        ...form.getAll("files"),
        ...form.getAll("cards"),
        ...form.getAll("file"),
      ].filter((v): v is File => v instanceof File && v.size > 0);

      if (files.length === 0) {
        return jsonError("请至少上传 1 张名片图片（字段名 files 或 cards）", 400);
      }

      for (const file of files.slice(0, 100)) {
        const buf = Buffer.from(await file.arrayBuffer());
        cards.push({
          fileName: file.name,
          mimeType: file.type || undefined,
          imageData: buf,
          boothNotes: sharedNotes,
        });
      }
    } else {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return jsonError("Invalid JSON body", 400);
      }
      const parsed = CreateBatchJsonSchema.safeParse(body);
      if (!parsed.success) {
        return jsonError("Validation failed", 400, parsed.error.flatten());
      }
      expoName = parsed.data.expoName;
      expoDate = parsed.data.expoDate;
      location = parsed.data.location;
      mode = parsed.data.mode;
      concurrency = parsed.data.concurrency;
      runS2Backcheck = parsed.data.runS2Backcheck;
      runAsync = parsed.data.async;

      for (const c of parsed.data.cards) {
        const img = c.imageData || c.imageBase64;
        if (!img) {
          return jsonError("每张名片必须包含 imageData 或 imageBase64", 400);
        }
        cards.push({
          id: c.id,
          fileName: c.fileName,
          mimeType: c.mimeType,
          imageData: img,
          backImageData: c.backImageData || c.backImageBase64,
          backMimeType: c.backMimeType,
          boothNotes: c.boothNotes,
          voiceNoteTranscript: c.voiceNoteTranscript,
          boothNo: c.boothNo,
        });
      }
    }

    const batch = runAsync
      ? await expo.startCardBatch({
          expoName,
          expoDate,
          location,
          mode,
          concurrency,
          runS2Backcheck,
          cards,
        })
      : await expo.createAndRunCardBatch({
          expoName,
          expoDate,
          location,
          mode,
          concurrency,
          runS2Backcheck,
          cards,
        });

    return jsonOk(
      {
        ok: true,
        batchId: batch.id,
        batch,
        streamUrl: `/api/expo/batches/${batch.id}/stream`,
      },
      201,
    );
  } catch (err) {
    if (err instanceof VisionSlotGuardrailError) {
      return jsonError(err.message, 422, {
        code: err.code,
        rejectedSlots: err.rejectedSlots,
      });
    }
    return jsonError((err as Error).message, 500);
  }
}
