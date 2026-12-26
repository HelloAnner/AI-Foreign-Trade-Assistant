import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const TestProviderBodySchema = z.object({
  category: z.enum(["llm", "search", "fetch", "cloudAgent", "smtp", "imap", "webhook", "reacher"]),
  slotId: z.string().min(1),
  dryRun: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = TestProviderBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const result = await runtime.providers.testConnectivity(parsed.data);
  return jsonOk({ ok: true, result });
}
