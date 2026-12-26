import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import {
  AccountGradeSchema,
  AccountProfileSchema,
  AccountSourceSchema,
  AccountStatusSchema,
  ChannelTierSchema,
  TradeBlocSchema,
  type AccountGrade,
  type AccountSource,
  type AccountStatus,
  type ChannelTier,
  type TradeBloc,
} from "@fta/shared";
import { getCustomerHubService } from "@/lib/csv-crm-runtime";
import { jsonError, jsonOk } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpsertAccountBodySchema = AccountProfileSchema.partial().extend({
  rootDomain: z.string().min(3),
});

function parseCsvEnumList<T extends string>(
  raw: string | null,
  schema: z.ZodType<T>,
): T[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => schema.safeParse(s).success) as T[];
  return items.length > 0 ? items : undefined;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const countryRaw = sp.get("countryCodes") ?? sp.get("countryCode");
  const countryCodes = countryRaw
    ? countryRaw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : undefined;

  const tradeBlocs = parseCsvEnumList<TradeBloc>(
    sp.get("tradeBlocs") ?? sp.get("tradeBloc"),
    TradeBlocSchema,
  );
  const grades = parseCsvEnumList<AccountGrade>(
    sp.get("grades") ?? sp.get("grade"),
    AccountGradeSchema,
  );
  const channelTiers = parseCsvEnumList<ChannelTier>(
    sp.get("channelTiers") ?? sp.get("channelTier"),
    ChannelTierSchema,
  );
  const sources = parseCsvEnumList<AccountSource>(
    sp.get("sources") ?? sp.get("source"),
    AccountSourceSchema,
  );
  const statuses = parseCsvEnumList<AccountStatus>(
    sp.get("statuses") ?? sp.get("status"),
    AccountStatusSchema,
  );

  const hasVerifiedDmuParam = sp.get("hasVerifiedDmu");
  const hasVerifiedDmu =
    hasVerifiedDmuParam === "true" ? true : hasVerifiedDmuParam === "false" ? false : undefined;
  const multiSourceOnly = sp.get("multiSourceOnly") === "true" ? true : undefined;

  const minScoreParam = sp.get("minScore");
  const maxScoreParam = sp.get("maxScore");
  const pageParam = Number.parseInt(sp.get("page") ?? "1", 10);
  const pageSizeParam = Number.parseInt(sp.get("pageSize") ?? "50", 10);

  const sortByRaw = sp.get("sortBy") ?? "score";
  const sortBy = (
    ["score", "updatedAt", "grade", "dmuConfidence", "companyName"].includes(sortByRaw)
      ? sortByRaw
      : "score"
  ) as "score" | "updatedAt" | "grade" | "dmuConfidence" | "companyName";
  const sortOrder = sp.get("sortOrder") === "asc" ? "asc" : "desc";

  const hub = await getCustomerHubService();
  const result = await hub.listAccountsAdvanced({
    countryCodes,
    tradeBlocs,
    grades,
    channelTiers,
    sources,
    statuses,
    hasVerifiedDmu,
    multiSourceOnly,
    batchId: sp.get("batchId") ?? undefined,
    tag: sp.get("tag") ?? undefined,
    minScore: minScoreParam !== null && minScoreParam !== "" ? Number(minScoreParam) : undefined,
    maxScore: maxScoreParam !== null && maxScoreParam !== "" ? Number(maxScoreParam) : undefined,
    query: sp.get("query") ?? sp.get("q") ?? undefined,
    sortBy,
    sortOrder,
    page: Number.isFinite(pageParam) && pageParam >= 1 ? pageParam : 1,
    pageSize: Number.isFinite(pageSizeParam) && pageSizeParam >= 1 ? Math.min(200, pageSizeParam) : 50,
  });

  return jsonOk({ ok: true, ...result });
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
