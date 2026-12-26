import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { DmuContactSchema } from "@fta/shared";
import { AccountPatchRequestSchema } from "@fta/csv-crm";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpsertDmuBodySchema = DmuContactSchema.partial().extend({
  fullName: z.string().min(1),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const [runtime, hub] = await Promise.all([getFtaRuntime(), getCustomerHubService()]);
  const [workspace, archive] = await Promise.all([
    runtime.db.getCompany360(decoded),
    hub.getCompany360Archive(decoded),
  ]);
  if (!workspace || !archive) {
    return jsonError(`Company workspace '${decoded}' not found`, 404);
  }
  return jsonOk({ ok: true, workspace, archive });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = AccountPatchRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const hub = await getCustomerHubService();
  const account = await hub.updateAccount(decoded, parsed.data);
  if (!account) {
    return jsonError(`Company workspace '${decoded}' not found`, 404);
  }
  return jsonOk({ ok: true, account });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = UpsertDmuBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const contact = await runtime.db.upsertDmuContact(decodeURIComponent(domain), parsed.data);
  runtime.eventBus.publish({
    type: "dmu.verified",
    topic: "companies",
    rootDomain: contact.rootDomain,
    data: {
      contactId: contact.id,
      fullName: contact.fullName,
      normalizedRole: contact.normalizedRole,
      dmuPriority: contact.dmuPriority,
      gateDecision: contact.verification.gateDecision,
      confidenceScore: contact.verification.confidenceScore,
    },
  });
  return jsonOk({ ok: true, contact }, 201);
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const decoded = decodeURIComponent(domain);
  const runtime = await getFtaRuntime();
  const deleted = await runtime.db.deleteAccount(decoded);
  if (!deleted) {
    return jsonError(`Company workspace '${decoded}' not found`, 404);
  }
  return jsonOk({ ok: true, deleted: true, rootDomain: decoded });
}
