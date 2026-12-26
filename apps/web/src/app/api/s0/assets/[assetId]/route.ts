import { getS0Handlers } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ assetId: string }> };

export async function GET(_req: Request, ctx: Context): Promise<Response> {
  const { assetId } = await ctx.params;
  return getS0Handlers().getAsset(assetId);
}

export async function PATCH(req: Request, ctx: Context): Promise<Response> {
  const { assetId } = await ctx.params;
  return getS0Handlers().patchAsset(req, assetId);
}

export async function DELETE(_req: Request, ctx: Context): Promise<Response> {
  const { assetId } = await ctx.params;
  return getS0Handlers().deleteAsset(assetId);
}
