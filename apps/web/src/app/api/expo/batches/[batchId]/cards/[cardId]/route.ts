import { NextRequest } from "next/server";
import { ExpoCardQuickFixInputSchema } from "@fta/shared";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * PATCH /api/expo/batches/[batchId]/cards/[cardId]
 * 3-second in-place quick-fix for low-confidence (<80) yellow-box fields & booth notes.
 * Immediately triggers domain resolution, atomic domain merge & monotonic grade upgrade.
 */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ batchId: string; cardId: string }> },
) {
  const { batchId, cardId } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = ExpoCardQuickFixInputSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const expo = await getExpoOrchestrator();
  try {
    const res = await expo.quickFixCard(batchId, cardId, parsed.data);
    return jsonOk({
      ok: true,
      merged: res.merged,
      card: res.card,
      batch: res.batch,
    });
  } catch (err) {
    const msg = (err as Error).message;
    const status = /not found/i.test(msg) ? 404 : 400;
    return jsonError(msg, status);
  }
}
