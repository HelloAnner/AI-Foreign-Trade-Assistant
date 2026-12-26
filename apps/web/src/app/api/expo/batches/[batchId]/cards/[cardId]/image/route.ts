import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/expo/batches/[batchId]/cards/[cardId]/image
 * Serves the normalized business card image for Page 05 thumbnail wall & quick-fix zoom panel.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ batchId: string; cardId: string }> },
) {
  const { batchId, cardId } = await context.params;
  const side = req.nextUrl.searchParams.get("side") === "back" ? "back" : "front";
  const expo = await getExpoOrchestrator();
  const batch = await expo.getBatch(batchId);
  if (!batch) return jsonError("Batch not found", 404);

  const card = batch.cards.find((c) => c.id === cardId);
  if (!card) return jsonError("Card not found", 404);

  const relPath = side === "back" ? card.backImagePath : (card.normalizedImagePath || card.rawImagePath);
  if (!relPath) return jsonError("Image not stored for this card", 404);

  const dataRoot = path.resolve(expo.runtime.dataDir);
  const absPath = path.resolve(dataRoot, relPath);
  if (!absPath.startsWith(`${dataRoot}${path.sep}`)) {
    return jsonError("Forbidden image path", 403);
  }

  try {
    const buf = await fs.readFile(absPath);
    const ext = path.extname(absPath).toLowerCase();
    const contentType =
      ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return jsonError("Card image file not found on disk", 404);
  }
}
