import { NextRequest } from "next/server";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const filePath = req.nextUrl.searchParams.get("path");
  const hub = await getCustomerHubService();

  if (!filePath) {
    const archive = await hub.getCompany360Archive(decoded);
    if (!archive) {
      return jsonError(`Company workspace '${decoded}' not found`, 404);
    }
    return jsonOk({ ok: true, rootDomain: archive.profile.rootDomain, files: archive.fileEntries });
  }

  try {
    const file = await hub.readCompanyFile(decoded, filePath);
    if (!file) {
      return jsonError(`File '${filePath}' not found in workspace '${decoded}'`, 404);
    }
    return jsonOk({ ok: true, file });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 400);
  }
}
