import { getS0Handlers } from "../../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ assetId: string }> };

export async function GET(req: Request, ctx: Context): Promise<Response> {
  const { assetId } = await ctx.params;
  return getS0Handlers().previewAsset(req, assetId);
}
