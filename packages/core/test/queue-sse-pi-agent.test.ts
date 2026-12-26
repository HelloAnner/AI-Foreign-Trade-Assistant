import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Type,
  fauxAssistantMessage,
  fauxToolCall,
  registerFauxProvider,
} from "@mariozechner/pi-ai";
import {
  AsyncTaskQueue,
  FileWorkspaceDb,
  SseEventBus,
  runPiAgentWithContract,
} from "@fta/core";

describe("SSE Event Bus (Reconnect Replay), Async Task Queue & Pi Agent Skeleton", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-sse-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("streams real-time SSE frames and replays missed events losslessly on Last-Event-ID reconnect", async () => {
    const bus = new SseEventBus(100);

    // Emit initial event
    const e1 = bus.publish({
      type: "agent.step",
      topic: "agents",
      taskId: "tsk_1",
      agentId: "A2",
      data: { step: 1 },
    });

    // Simulate client disconnect: e2 and e3 arrive while client is offline
    const e2 = bus.publish({
      type: "agent.tool_call",
      topic: "agents",
      taskId: "tsk_1",
      agentId: "A2",
      data: { toolName: "tiny_fetch" },
    });
    // Noise on a different task (must be filtered out)
    bus.publish({
      type: "agent.step",
      topic: "agents",
      taskId: "tsk_other",
      agentId: "A1",
      data: { step: 99 },
    });
    const e3 = bus.publish({
      type: "agent.tool_result",
      topic: "agents",
      taskId: "tsk_1",
      agentId: "A2",
      data: { toolName: "tiny_fetch", isError: false },
    });

    // Client reconnects with Last-Event-ID = e1.id over Web ReadableStream
    const controller = new AbortController();
    const stream = bus.createWebStream({
      filter: { topic: "agents", taskId: "tsk_1", lastEventId: e1.id },
      signal: controller.signal,
      heartbeatIntervalMs: 60_000,
    });

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    // Publish live event e4 after reconnect
    const e4 = bus.publish({
      type: "task.completed",
      topic: "agents",
      taskId: "tsk_1",
      agentId: "A2",
      data: { ok: true },
    });

    while (!buffer.includes(e4.id)) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    controller.abort();

    expect(buffer).toContain("retry: 2000");
    expect(buffer).toContain("event: connected");
    expect(buffer).toContain(`id: ${e2.id}`);
    expect(buffer).toContain(`id: ${e3.id}`);
    expect(buffer).toContain(`id: ${e4.id}`);
    expect(buffer).not.toContain("tsk_other");
    // Verify strict ordering: e2 before e3 before e4
    expect(buffer.indexOf(e2.id)).toBeLessThan(buffer.indexOf(e3.id));
    expect(buffer.indexOf(e3.id)).toBeLessThan(buffer.indexOf(e4.id));
  });

  it("executes async tasks with concurrency cap, persistence, SSE progress, and cancellation", async () => {
    const db = new FileWorkspaceDb(tmpDir);
    await db.init();
    const bus = new SseEventBus(200);
    const queue = new AsyncTaskQueue(db, bus, 2);

    const events: string[] = [];
    bus.subscribe({ topic: "tasks" }, (evt) => {
      events.push(`${evt.type}:${evt.taskId}`);
    });

    queue.registerHandler("generic", async (ctx) => {
      await ctx.reportProgress(50, "Halfway");
      await new Promise((r) => setTimeout(r, Number(ctx.task.payload.delayMs ?? 30)));
      if (ctx.signal.aborted) throw new Error("Aborted");
      await ctx.reportProgress(100, "Done");
      return { processed: ctx.task.payload.label };
    });

    const t1 = await queue.enqueue({ type: "generic", payload: { label: "job-1", delayMs: 25 } });
    const t2 = await queue.enqueue({ type: "generic", payload: { label: "job-2", delayMs: 200 } });
    const t3 = await queue.enqueue({ type: "generic", payload: { label: "job-3", delayMs: 25 } });

    // Cancel queued t3 before it starts
    const cancelled3 = await queue.cancel(t3.id);
    expect(cancelled3?.status).toBe("cancelled");

    const done1 = await queue.waitForTask(t1.id);
    expect(done1.status).toBe("completed");
    expect(done1.result).toEqual({ processed: "job-1" });

    // Cancel running t2
    await queue.cancel(t2.id);
    const done2 = await queue.waitForTask(t2.id);
    expect(done2.status).toBe("cancelled");

    // Verify persistence & SSE broadcasts
    const persisted = await db.getTask(t1.id);
    expect(persisted?.status).toBe("completed");
    expect(events.some((e) => e.startsWith("task.progress:"))).toBe(true);
    expect(events.some((e) => e === `task.completed:${t1.id}`)).toBe(true);
    expect(events.some((e) => e === `task.cancelled:${t3.id}`)).toBe(true);
  });

  it("runs real Pi Agent loop with tool execution, JSONL trace logging, and automatic Zod self-repair", async () => {
    const db = new FileWorkspaceDb(tmpDir);
    await db.init();
    const bus = new SseEventBus(200);

    const faux = registerFauxProvider();
    try {
      faux.setResponses([
        // Turn 1: agent calls lookup tool
        fauxAssistantMessage([fauxToolCall("lookup_company", { domain: "vortex-valves.de" })]),
        // Turn 2: agent returns malformed JSON (missing required dmuTitle) -> triggers 1 automatic self-repair
        fauxAssistantMessage('{"grade":"A"}'),
        // Turn 3 (self-repair): agent returns valid contract JSON
        fauxAssistantMessage('{"grade":"A","dmuTitle":"Head of Procurement"}'),
      ]);

      const OutputSchema = z.object({
        grade: z.enum(["A", "B", "C", "D"]),
        dmuTitle: z.string().min(1),
      });

      const sseTypes: string[] = [];
      bus.subscribe({ topic: "agents", taskId: "tsk_pi_01" }, (e) => sseTypes.push(e.type));

      const result = await runPiAgentWithContract({
        agentId: "A3",
        taskId: "tsk_pi_01",
        rootDomain: "vortex-valves.de",
        systemPrompt: "You are A3 DMU Agent. Return JSON.",
        userPrompt: "Identify DMU for vortex-valves.de",
        model: faux.getModel(),
        tools: [
          {
            name: "lookup_company",
            label: "Lookup Company",
            description: "Reads local company folder",
            parameters: Type.Object({ domain: Type.String() }),
            execute: async (_id, params) => ({
              content: [{ type: "text", text: `Found Head of Procurement at ${params.domain}` }],
              details: { domain: params.domain },
            }),
          },
        ],
        outputSchema: OutputSchema,
        maxSteps: 6,
        db,
        eventBus: bus,
      });

      expect(result.output).toEqual({ grade: "A", dmuTitle: "Head of Procurement" });
      expect(result.repaired).toBe(true);
      expect(sseTypes).toContain("agent.step");
      expect(sseTypes).toContain("agent.tool_call");
      expect(sseTypes).toContain("agent.tool_result");
      expect(sseTypes).toContain("agent.self_repair");

      const traces = await db.listAgentTraces("vortex-valves.de");
      expect(traces.length).toBeGreaterThanOrEqual(4);
      expect(traces.some((t) => t.kind === "tool_call" && t.toolName === "lookup_company")).toBe(true);
      expect(traces.some((t) => t.kind === "self_repair")).toBe(true);
      expect(traces.some((t) => t.kind === "final_output")).toBe(true);
    } finally {
      faux.unregister();
    }
  });
});
