import path from "node:path";
import { NextRequest } from "next/server";
import { z } from "zod";
import { VisionSlotGuardrailError } from "@fta/expo-engine";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { getSessionFromRequest, jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const BoothScanJsonSchema = z.object({
  boothToken: z.string().optional(),
  expoName: z.string().min(1).default("Live Trade Show Booth"),
  expoDate: z.string().optional(),
  location: z.string().optional(),
  voiceNoteTranscript: z.string().optional(),
  boothNotes: z.string().optional(),
  boothNo: z.string().optional(),
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  imageData: z.string().optional(),
  imageBase64: z.string().optional(),
  backImageData: z.string().optional(),
  runS2Backcheck: z.boolean().default(true),
});

/**
 * POST /api/expo/booth/scan
 * WeChat Booth QR 55-second live single-card pipeline:
 * Validates Booth QR scoped token OR Admin session, executes shared A4 multimodal extraction +
 * parallel S0 asset match & fast site backcheck, renders 1-2p tailored PDF & WhatsApp wa.me script.
 */
export async function POST(req: NextRequest) {
  const expo = await getExpoOrchestrator();
  const contentType = req.headers.get("content-type") ?? "";
  const authHeader = req.headers.get("authorization") ?? "";
  const headerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;

  try {
    let boothToken = headerToken;
    let expoName = "Live Trade Show Booth";
    let expoDate: string | undefined;
    let location: string | undefined;
    let voiceNoteTranscript: string | undefined;
    let boothNotes: string | undefined;
    let boothNo: string | undefined;
    let runS2Backcheck = true;
    let imageData: Buffer | string | undefined;
    let backImageData: Buffer | string | undefined;
    let fileName: string | undefined;
    let mimeType: string | undefined;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      boothToken = boothToken || (form.get("boothToken") ? String(form.get("boothToken")) : undefined);
      expoName = String(form.get("expoName") || expoName).trim() || expoName;
      expoDate = form.get("expoDate") ? String(form.get("expoDate")) : undefined;
      location = form.get("location") ? String(form.get("location")) : undefined;
      voiceNoteTranscript = form.get("voiceNoteTranscript")
        ? String(form.get("voiceNoteTranscript"))
        : undefined;
      boothNotes = form.get("boothNotes") ? String(form.get("boothNotes")) : undefined;
      boothNo = form.get("boothNo") ? String(form.get("boothNo")) : undefined;
      if (form.get("runS2Backcheck") === "false") runS2Backcheck = false;

      const file = form.get("file") ?? form.get("card");
      if (!(file instanceof File) || file.size === 0) {
        return jsonError("请拍摄并上传名片照片（字段名 file 或 card）", 400);
      }
      imageData = Buffer.from(await file.arrayBuffer());
      fileName = file.name;
      mimeType = file.type || undefined;

      const backFile = form.get("backFile");
      if (backFile instanceof File && backFile.size > 0) {
        backImageData = Buffer.from(await backFile.arrayBuffer());
      }
    } else {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return jsonError("Invalid JSON body", 400);
      }
      const parsed = BoothScanJsonSchema.safeParse(body);
      if (!parsed.success) {
        return jsonError("Validation failed", 400, parsed.error.flatten());
      }
      boothToken = boothToken || parsed.data.boothToken;
      expoName = parsed.data.expoName;
      expoDate = parsed.data.expoDate;
      location = parsed.data.location;
      voiceNoteTranscript = parsed.data.voiceNoteTranscript;
      boothNotes = parsed.data.boothNotes;
      boothNo = parsed.data.boothNo;
      runS2Backcheck = parsed.data.runS2Backcheck;
      imageData = parsed.data.imageData || parsed.data.imageBase64;
      backImageData = parsed.data.backImageData;
      fileName = parsed.data.fileName;
      mimeType = parsed.data.mimeType;

      if (!imageData) {
        return jsonError("缺少名片图像数据（imageData 或 imageBase64）", 400);
      }
    }

    // Verify Booth QR token if provided; otherwise require admin session if auth is active
    if (boothToken) {
      const verified = await expo.runtime.auth.verifyBoothToken(boothToken);
      if (!verified) {
        return jsonError("展会扫码令牌无效、已过期或已被吊销", 401);
      }
      if (verified.expoName && expoName === "Live Trade Show Booth") {
        expoName = verified.expoName;
      }
    } else {
      const session = await getSessionFromRequest(req);
      if (!session && process.env.FTA_REQUIRE_BOOTH_AUTH === "true") {
        return jsonError("缺少有效的展会扫码 Token 或登录会话", 401);
      }
    }

    const res = await expo.runBoothLiveScan({
      expoName,
      expoDate,
      location,
      voiceNoteTranscript,
      boothNotes,
      runS2Backcheck,
      card: {
        fileName,
        mimeType,
        imageData,
        backImageData,
        boothNo,
        boothNotes,
        voiceNoteTranscript,
      },
    });

    const proposalUrl =
      res.customPdfPath && res.card.matchedRootDomain
        ? `/api/expo/proposals/${encodeURIComponent(res.card.matchedRootDomain)}/${encodeURIComponent(path.basename(res.customPdfPath))}`
        : undefined;

    return jsonOk(
      {
        ok: true,
        ...res,
        proposalUrl,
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
