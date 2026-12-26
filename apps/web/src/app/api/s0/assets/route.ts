import { getS0Handlers } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return getS0Handlers().listAssets(req);
}

export async function POST(req: Request): Promise<Response> {
  return getS0Handlers().uploadAsset(req);
}
