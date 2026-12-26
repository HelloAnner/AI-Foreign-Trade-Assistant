import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { DmuContactSchema } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const UpsertDmuBodySchema = DmuContactSchema.partial().extend({
  fullName: z.string().min(1),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ domain: string }> },
) {
  const { domain } = await context.params;
  const runtime = await getFtaRuntime();
  const workspace = await runtime.db.getCompany360(decodeURIComponent(domain));
  if (!workspace) {
    return jsonError(`Company workspace '${domain}' not found`, 404);
  }
  return jsonOk({ ok: true, workspace });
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
