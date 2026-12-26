import { NextRequest } from "next/server";
import { getCsvRevivalEngine } from "@/lib/csv-crm-runtime";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ batchId: string }> },
) {
  const { batchId } = await context.params;
  const formatParam = (req.nextUrl.searchParams.get("format") ?? "xlsx").toLowerCase();
  const format: "xlsx" | "csv" = formatParam === "csv" ? "csv" : "xlsx";

  const engine = await getCsvRevivalEngine();
  const exported = await engine.exportBatch(decodeURIComponent(batchId), format);
  if (!exported) {
    return jsonError(`Import batch '${batchId}' not found`, 404);
  }

  const encoded = encodeURIComponent(exported.fileName);
  return new Response(new Uint8Array(exported.buffer), {
    status: 200,
    headers: {
      "content-type": exported.contentType,
      "content-length": String(exported.buffer.length),
      "content-disposition": `attachment; filename="cleaned.${format}"; filename*=UTF-8''${encoded}`,
      "cache-control": "no-store",
    },
  });
}
