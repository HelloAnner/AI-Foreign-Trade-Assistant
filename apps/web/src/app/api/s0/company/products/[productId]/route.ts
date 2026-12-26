import { getS0Handlers } from "../../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ productId: string }> };

export async function PUT(req: Request, ctx: Context): Promise<Response> {
  const { productId } = await ctx.params;
  return getS0Handlers().updateProduct(req, productId);
}

export async function PATCH(req: Request, ctx: Context): Promise<Response> {
  const { productId } = await ctx.params;
  return getS0Handlers().updateProduct(req, productId);
}

export async function DELETE(_req: Request, ctx: Context): Promise<Response> {
  const { productId } = await ctx.params;
  return getS0Handlers().deleteProduct(productId);
}
