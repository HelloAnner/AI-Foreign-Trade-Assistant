import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ImapPollActionSchema = z.object({
  action: z.enum(["poll", "start", "stop"]).default("poll"),
  pollIntervalMs: z.number().int().min(10_000).max(120_000).optional(),
  accountId: z.string().optional(),
  maxMessagesPerAccount: z.number().int().min(1).max(200).optional(),
  useLlm: z.boolean().optional(),
  dryRunWebhook: z.boolean().optional(),
  appBaseUrl: z.string().url().optional(),
});

export async function GET() {
  try {
    const service = await getOutreachService();
    const status = await service.imap.getStatus();
    return jsonOk({ ok: true, status });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}

export async function POST(req: NextRequest) {
  let body: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const parsed = ImapPollActionSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  try {
    const service = await getOutreachService();
    const { action } = parsed.data;
    if (action === "start") {
      service.imap.start(parsed.data.pollIntervalMs ?? 60_000);
      const status = await service.imap.getStatus();
      return jsonOk({ ok: true, status });
    }
    if (action === "stop") {
      service.imap.stop();
      const status = await service.imap.getStatus();
      return jsonOk({ ok: true, status });
    }

    const report = await service.pollImap({
      accountId: parsed.data.accountId,
      maxMessagesPerAccount: parsed.data.maxMessagesPerAccount,
      useLlm: parsed.data.useLlm,
      dryRunWebhook: parsed.data.dryRunWebhook,
      appBaseUrl: parsed.data.appBaseUrl,
    });
    const status = await service.imap.getStatus();
    return jsonOk({ ok: true, report, status });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
