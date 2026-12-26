import { NextRequest } from "next/server";
import { z } from "zod";
import { SuppressionReasonSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

const AddSuppressionBodySchema = z
  .object({
    email: z.string().email().optional(),
    rootDomain: z.string().min(3).optional(),
    reason: SuppressionReasonSchema.default("recipient_unsubscribed"),
    note: z.string().max(300).optional(),
  })
  .refine((d) => Boolean(d.email || d.rootDomain), {
    message: "Provide at least email or rootDomain.",
  });

const DeleteSuppressionBodySchema = z
  .object({
    id: z.string().optional(),
    email: z.string().email().optional(),
    rootDomain: z.string().min(3).optional(),
  })
  .refine((d) => Boolean(d.id || d.email || d.rootDomain), {
    message: "Provide id, email, or rootDomain to remove.",
  });

export async function GET() {
  try {
    const service = await getOutreachService();
    const entries = await service.sendQueue.suppression.list(false);
    return jsonOk({ ok: true, count: entries.length, entries });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = AddSuppressionBodySchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid suppression entry.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const entry = await service.sendQueue.suppression.add(parsed.data);
    return jsonOk({ ok: true, entry }, 201);
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const queryPayload: Record<string, string> = {};
    const qId = searchParams.get("id");
    const qEmail = searchParams.get("email");
    const qDomain = searchParams.get("rootDomain");
    if (qId) queryPayload.id = qId;
    if (qEmail) queryPayload.email = qEmail;
    if (qDomain) queryPayload.rootDomain = qDomain;

    const body = Object.keys(queryPayload).length > 0 ? queryPayload : await req.json();
    const parsed = DeleteSuppressionBodySchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid delete suppression payload.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const removed = await service.sendQueue.suppression.remove(parsed.data);
    return jsonOk({ ok: true, removed });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
