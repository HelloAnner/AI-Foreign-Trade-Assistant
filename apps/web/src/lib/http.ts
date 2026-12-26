import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, getFtaRuntime } from "@fta/core";
import { sanitizeForResponse, type SessionUser } from "@fta/shared";

export function jsonOk(data: unknown, status = 200): NextResponse {
  return NextResponse.json(sanitizeForResponse(data), { status });
}

export function jsonError(message: string, status = 400, details?: unknown): NextResponse {
  return NextResponse.json(
    { ok: false, error: message, ...(details !== undefined ? { details } : {}) },
    { status },
  );
}

export async function getSessionFromRequest(req: NextRequest): Promise<SessionUser | null> {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const runtime = await getFtaRuntime();
  return runtime.auth.verifySessionToken(token);
}
