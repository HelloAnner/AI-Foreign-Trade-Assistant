import { getS0Handlers } from "../../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ ruleId: string }> };

export async function PATCH(req: Request, ctx: Context): Promise<Response> {
  const { ruleId } = await ctx.params;
  return getS0Handlers().patchFeedback(req, ruleId);
}

export async function DELETE(_req: Request, ctx: Context): Promise<Response> {
  const { ruleId } = await ctx.params;
  return getS0Handlers().deleteFeedback(ruleId);
}
