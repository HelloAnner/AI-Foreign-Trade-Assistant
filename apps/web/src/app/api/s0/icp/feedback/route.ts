import { getS0Handlers } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return getS0Handlers().listFeedback();
}

export async function POST(req: Request): Promise<Response> {
  return getS0Handlers().submitFeedback(req);
}
