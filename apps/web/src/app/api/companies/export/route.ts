import { NextRequest } from "next/server";
import { z } from "zod";
import {
  AccountGradeSchema,
  AccountSourceSchema,
  type AccountGrade,
  type AccountSource,
} from "@fta/shared";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ExportBodySchema = z.object({
  domains: z.array(z.string().min(3)).optional(),
  format: z.enum(["xlsx", "csv"]).default("xlsx"),
  grades: z.array(AccountGradeSchema).optional(),
  countryCodes: z.array(z.string()).optional(),
  sources: z.array(AccountSourceSchema).optional(),
  multiSourceOnly: z.boolean().optional(),
  query: z.string().optional(),
});

function buildDownloadResponse(exported: {
  buffer: Buffer;
  fileName: string;
  contentType: string;
  count: number;
}, format: "xlsx" | "csv"): Response {
  const encoded = encodeURIComponent(exported.fileName);
  return new Response(new Uint8Array(exported.buffer), {
    status: 200,
    headers: {
      "content-type": exported.contentType,
      "content-length": String(exported.buffer.length),
      "content-disposition": `attachment; filename="customers.${format}"; filename*=UTF-8''${encoded}`,
      "x-export-count": String(exported.count),
      "cache-control": "no-store",
    },
  });
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const format: "xlsx" | "csv" = sp.get("format") === "csv" ? "csv" : "xlsx";
  const grades = sp.get("grade")
    ? (sp
        .get("grade")!
        .split(",")
        .filter((g) => AccountGradeSchema.safeParse(g).success) as AccountGrade[])
    : undefined;
  const sources = sp.get("source")
    ? (sp
        .get("source")!
        .split(",")
        .filter((s) => AccountSourceSchema.safeParse(s).success) as AccountSource[])
    : undefined;
  const countryCodes = sp.get("countryCode")
    ? sp.get("countryCode")!.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean)
    : undefined;

  const hub = await getCustomerHubService();
  const exported = await hub.exportAccounts({
    format,
    filters: {
      grades,
      sources,
      countryCodes,
      multiSourceOnly: sp.get("multiSourceOnly") === "true" ? true : undefined,
      query: sp.get("query") ?? undefined,
    },
  });
  return buildDownloadResponse(exported, format);
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = ExportBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const hub = await getCustomerHubService();
  const exported = await hub.exportAccounts({
    format: parsed.data.format,
    domains: parsed.data.domains,
    filters: {
      grades: parsed.data.grades,
      countryCodes: parsed.data.countryCodes,
      sources: parsed.data.sources,
      multiSourceOnly: parsed.data.multiSourceOnly,
      query: parsed.data.query,
    },
  });
  return buildDownloadResponse(exported, parsed.data.format);
}
