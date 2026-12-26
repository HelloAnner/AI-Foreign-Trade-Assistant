import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SwitchContactBodySchema = z.object({
  newContactId: z.string().min(1).optional(),
  resume: z.boolean().default(true),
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

  const parsed = SwitchContactBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const result = await service.switchBouncedContact({
      rootDomain: decodeURIComponent(domain),
      newContactId: parsed.data.newContactId,
      resume: parsed.data.resume,
    });
    return jsonOk({ ok: true, ...result });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
