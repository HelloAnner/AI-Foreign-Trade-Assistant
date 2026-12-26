import { NextRequest } from "next/server";
import { getFtaRuntime } from "@fta/core";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const runtime = await getFtaRuntime();
  const task = await runtime.db.getTask(id);
  if (!task) {
    return jsonError(`Task '${id}' not found`, 404);
  }
  return jsonOk({ ok: true, task });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const runtime = await getFtaRuntime();
  const task = await runtime.queue.cancel(id);
  if (!task) {
    return jsonError(`Task '${id}' not found`, 404);
  }
  return jsonOk({ ok: true, task });
}
