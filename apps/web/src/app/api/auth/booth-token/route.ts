import { NextRequest, NextResponse } from "next/server";
import { getFtaRuntime } from "@fta/core";
import { CreateBoothTokenRequestSchema } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const runtime = await getFtaRuntime();
  const tokens = await runtime.auth.listBoothTokens();
  return jsonOk({ ok: true, tokens });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = CreateBoothTokenRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const issued = await runtime.auth.issueBoothToken(parsed.data);
  // Intentionally return freshly issued QR token once for QR generation
  return NextResponse.json({ ok: true, ...issued }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const jti = req.nextUrl.searchParams.get("jti");
  if (!jti) {
    return jsonError("Query parameter 'jti' is required", 400);
  }
  const runtime = await getFtaRuntime();
  const revoked = await runtime.auth.revokeBoothToken(jti);
  if (!revoked) {
    return jsonError(`Booth token '${jti}' not found`, 404);
  }
  return jsonOk({ ok: true, jti, revoked: true });
}
