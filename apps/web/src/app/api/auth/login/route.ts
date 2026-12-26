import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SESSION_COOKIE_NAME, getFtaRuntime } from "@fta/core";
import { jsonError } from "@/lib/http";

const FlexibleLoginSchema = z.object({
  username: z.string().min(1).optional(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = FlexibleLoginSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const username = parsed.data.username ?? process.env.FTA_ADMIN_USERNAME ?? "admin";
  const runtime = await getFtaRuntime();
  const result = await runtime.auth.verifyLogin(username, parsed.data.password);
  if (!result) {
    return jsonError("Invalid username or password", 401);
  }

  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const isHttps = forwardedProto === "https" || req.nextUrl.protocol === "https:";

  const res = NextResponse.json({ ok: true, token: result.token, user: result.user });
  res.cookies.set(SESSION_COOKIE_NAME, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && isHttps,
    path: "/",
    maxAge: 7 * 24 * 60 * 60,
  });
  return res;
}
