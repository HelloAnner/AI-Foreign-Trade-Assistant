import { getS0Handlers } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return getS0Handlers().getCompany();
}

export async function PUT(req: Request): Promise<Response> {
  return getS0Handlers().putCompany(req);
}

export async function PATCH(req: Request): Promise<Response> {
  return getS0Handlers().patchCompany(req);
}
