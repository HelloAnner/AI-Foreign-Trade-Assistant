import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, getFtaRuntime } from "@fta/core";
import { LoginRequestSchema } from "@fta/shared";
import { jsonError } from "@/lib/http";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = LoginRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const result = await runtime.auth.verifyLogin(parsed.data.username, parsed.data.password);
  if (!result) {
    return jsonError("Invalid username or password", 401);
  }

  const res = NextResponse.json({ ok: true, user: result.user });
  res.cookies.set(SESSION_COOKIE_NAME, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 24 * 60 * 60,
  });
  return res;
}
