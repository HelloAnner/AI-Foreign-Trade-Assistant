import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IngestInboundSchema = z.union([
  z.object({
    rawRfc822: z.string().min(10),
    useLlm: z.boolean().optional(),
    dryRunWebhook: z.boolean().optional(),
    appBaseUrl: z.string().url().optional(),
  }),
  z.object({
    rfcMessageId: z.string().optional(),
    inReplyTo: z.string().optional(),
    references: z.array(z.string()).optional(),
    fromEmail: z.string().min(3),
    fromName: z.string().optional(),
    toEmail: z.string().optional(),
    subject: z.string().optional(),
    bodyText: z.string(),
    receivedAt: z.string().datetime().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    autoSubmitted: z.string().optional(),
    contentType: z.string().optional(),
    useLlm: z.boolean().optional(),
    dryRunWebhook: z.boolean().optional(),
    appBaseUrl: z.string().url().optional(),
  }),
]);

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = IngestInboundSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const data = parsed.data;
    const outcome =
      "rawRfc822" in data
        ? await service.ingestInboundMail(data.rawRfc822, {
            useLlm: data.useLlm,
            dryRunWebhook: data.dryRunWebhook,
            appBaseUrl: data.appBaseUrl,
          })
        : await service.ingestInboundMail(data, {
            useLlm: data.useLlm,
            dryRunWebhook: data.dryRunWebhook,
            appBaseUrl: data.appBaseUrl,
          });

    return jsonOk({ ok: true, outcome }, 200);
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
