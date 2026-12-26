import { NextRequest } from "next/server";
import { z } from "zod";
import { OutreachLanguageSchema, OutreachScenarioSchema } from "@fta/outreach-engine";
import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

const WhatsappQuickInputSchema = z.object({
  scenario: OutreachScenarioSchema.default("expo_followup"),
  language: OutreachLanguageSchema.default("en"),
  contactName: z.string().min(1),
  buyerCompany: z.string().min(1),
  supplierName: z.string().default("Our Factory"),
  senderName: z.string().default("Export Team"),
  factSnippet: z.string().min(1),
  valueHook: z.string().min(1),
  expoName: z.string().optional(),
  rawPhone: z.string().optional(),
  countryCode: z.string().optional(),
  customMessage: z.string().max(260).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = WhatsappQuickInputSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid WhatsApp generation payload.", 400, parsed.error.flatten());
    }
    const service = await getOutreachService();
    const result = await service.generateWhatsappQuickLink(parsed.data);
    return jsonOk({ ok: true, ...result });
  } catch (err) {
    return jsonError((err as Error).message, 400);
  }
}
