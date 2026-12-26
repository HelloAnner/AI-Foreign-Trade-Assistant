import { NextRequest } from "next/server";
import { z } from "zod";
import { FollowUpStepKeySchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PreviewStepBodySchema = z.object({
  stepKey: FollowUpStepKeySchema.default("D3"),
  useLlm: z.boolean().default(true),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  let body: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = PreviewStepBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const step = await service.previewFollowUpStep(
      decodeURIComponent(domain),
      parsed.data.stepKey,
      parsed.data.useLlm,
    );
    return jsonOk({ ok: true, step });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
