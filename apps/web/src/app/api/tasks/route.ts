import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { AgentIdSchema, TaskBudgetSchema, TaskTypeSchema } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const EnqueueTaskBodySchema = z.object({
  type: TaskTypeSchema,
  title: z.string().optional(),
  agentId: AgentIdSchema.optional(),
  rootDomain: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  budget: TaskBudgetSchema.partial().optional(),
});

export async function GET(req: NextRequest) {
  const limit = Math.min(200, Math.max(1, Number(req.nextUrl.searchParams.get("limit") ?? "50") || 50));
  const runtime = await getFtaRuntime();
  const tasks = await runtime.db.listTasks(limit);
  return jsonOk({ ok: true, tasks, metrics: runtime.queue.getQueueMetrics() });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const parsed = EnqueueTaskBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const runtime = await getFtaRuntime();
  const task = await runtime.queue.enqueue(parsed.data);
  return jsonOk({ ok: true, task }, 201);
}
