import { NextRequest } from "next/server";
import { getSessionFromRequest, jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionFromRequest(req);
  if (!user) {
    return jsonError("Unauthorized", 401);
  }
  return jsonOk({ ok: true, user });
}
