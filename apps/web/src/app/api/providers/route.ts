import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { ProviderConfigFileSchema } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const UpdateProvidersBodySchema = z.object({
  config: ProviderConfigFileSchema.omit({ schemaVersion: true, updatedAt: true }).partial().optional(),
  secrets: z.record(z.string().min(1), z.string()).optional(),
});

export async function GET() {
  const runtime = await getFtaRuntime();
  const masked = await runtime.providers.getMaskedConfig();
  return jsonOk({ ok: true, ...masked });
}

export async function PUT(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = UpdateProvidersBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const updated = await runtime.providers.updateConfig(
    parsed.data.config ?? {},
    parsed.data.secrets,
  );
  return jsonOk({ ok: true, ...updated });
}
