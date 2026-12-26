import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import {
  AccountGradeSchema,
  AccountProfileSchema,
  AccountSourceSchema,
  type AccountGrade,
  type AccountSource,
} from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const UpsertAccountBodySchema = AccountProfileSchema.partial().extend({
  rootDomain: z.string().min(3),
});

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const gradeParam = sp.get("grade");
  const sourceParam = sp.get("source");

  const grade: AccountGrade | undefined =
    gradeParam && AccountGradeSchema.safeParse(gradeParam).success
      ? (gradeParam as AccountGrade)
      : undefined;
  const source: AccountSource | undefined =
    sourceParam && AccountSourceSchema.safeParse(sourceParam).success
      ? (sourceParam as AccountSource)
      : undefined;

  const runtime = await getFtaRuntime();
  const [accounts, distribution] = await Promise.all([
    runtime.db.listAccounts({
      countryCode: sp.get("countryCode") ?? undefined,
      tradeBloc: sp.get("tradeBloc") ?? undefined,
      grade,
      channelTier: sp.get("channelTier") ?? undefined,
      source,
      query: sp.get("query") ?? undefined,
    }),
    runtime.db.getDistributionStats(),
  ]);

  return jsonOk({ ok: true, accounts, distribution });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = UpsertAccountBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const account = await runtime.db.upsertAccount(parsed.data);
  runtime.eventBus.publish({
    type: "account.updated",
    topic: "companies",
    rootDomain: account.rootDomain,
    data: { companyName: account.companyName, grade: account.grade, status: account.status },
  });
  return jsonOk({ ok: true, account }, 201);
}
