import { jsonError, jsonOk } from "@/lib/http";
import { getOutreachService } from "@/lib/outreach-runtime";

export async function GET() {
  try {
    const service = await getOutreachService();
    const board = await service.getBoardSnapshot();
    return jsonOk({ ok: true, board });
  } catch (err) {
    return jsonError((err as Error).message, 500);
  }
}
