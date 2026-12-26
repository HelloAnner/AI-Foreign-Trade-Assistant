import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { normalizeRootDomain } from "@fta/shared";
import { getExpoOrchestrator } from "@/lib/expo-runtime";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/expo/proposals/[domain]/[fileName]
 * Serves a generated 1-2 page tailored Booth Proposal PDF from data/companies/<domain>/expo/<fileName>.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ domain: string; fileName: string }> },
) {
  const { domain, fileName } = await context.params;
  const rootDomain = normalizeRootDomain(domain);
  if (!rootDomain) return jsonError("Invalid domain", 400);

  const safeName = path.basename(fileName);
  if (!safeName.endsWith(".pdf") || safeName !== fileName) {
    return jsonError("Invalid PDF filename", 400);
  }

  const expo = await getExpoOrchestrator();
  const expoDir = path.resolve(expo.runtime.dataDir, "companies", rootDomain, "expo");
  const absPath = path.resolve(expoDir, safeName);
  if (!absPath.startsWith(`${expoDir}${path.sep}`)) {
    return jsonError("Forbidden path", 403);
  }

  try {
    const buf = await fs.readFile(absPath);
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return jsonError("Proposal PDF not found", 404);
  }
}
