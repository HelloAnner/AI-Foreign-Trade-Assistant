import { NextRequest } from "next/server";
import { z } from "zod";
import { RadarTargetTypeSchema } from "@fta/shared";
import {
  ImportFromCrmInputSchema,
  UpsertWatchlistInputSchema,
} from "@fta/radar-engine";
import { getRadarOrchestrator } from "@/lib/radar-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BatchWatchlistActionSchema = z.object({
  mode: z.literal("import_from_crm"),
  grades: z.array(z.enum(["A", "B", "C", "D"])).optional(),
  domains: z.array(z.string().min(3)).optional(),
  targetType: RadarTargetTypeSchema.optional(),
  cadenceHours: z.number().int().min(1).max(720).optional(),
  includeSubpaths: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawType = searchParams.get("targetType");
  const targetTypeParsed = rawType ? RadarTargetTypeSchema.safeParse(rawType) : null;
  if (rawType && targetTypeParsed && !targetTypeParsed.success) {
    return jsonError(`Invalid targetType: ${rawType}`, 400);
  }
  const activeOnly = searchParams.get("activeOnly") === "true";
  const query = searchParams.get("query") ?? undefined;

  const radar = await getRadarOrchestrator();
  const overview = await radar.watchlist.getWatchlistOverview({
    targetType: targetTypeParsed?.success ? targetTypeParsed.data : undefined,
    activeOnly,
    query,
  });

  return jsonOk({ ok: true, ...overview });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const radar = await getRadarOrchestrator();

  // Mode 1: Batch import A/B buyers or explicit domains from CRM
  const batchParsed = BatchWatchlistActionSchema.safeParse(body);
  if (batchParsed.success) {
    const cfg = ImportFromCrmInputSchema.parse(batchParsed.data);
    const res = await radar.watchlist.importFromCrm(cfg);
    return jsonOk({ ok: true, ...res }, 201);
  }

  // Mode 2: Batch array of targets
  if (Array.isArray(body)) {
    const items = [];
    const errors = [];
    for (const entry of body) {
      const parsed = UpsertWatchlistInputSchema.safeParse(entry);
      if (!parsed.success) {
        errors.push({ entry, error: parsed.error.flatten() });
        continue;
      }
      try {
        items.push(await radar.watchlist.upsertWatchlistTarget(parsed.data));
      } catch (err) {
        errors.push({ entry, error: (err as Error).message });
      }
    }
    return jsonOk({ ok: true, items, errors }, 201);
  }

  // Mode 3: Single buyer / competitor upsert
  const singleParsed = UpsertWatchlistInputSchema.safeParse(body);
  if (!singleParsed.success) {
    return jsonError("Validation failed", 400, singleParsed.error.flatten());
  }

  try {
    const item = await radar.watchlist.upsertWatchlistTarget(singleParsed.data);
    return jsonOk({ ok: true, item }, 201);
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
