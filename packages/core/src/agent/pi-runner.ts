import crypto from "node:crypto";
import { Agent, type AgentEvent, type AgentTool, type StreamFn } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ImageContent, Model } from "@mariozechner/pi-ai";
import type { ZodType, ZodTypeDef } from "zod";
import type { AgentId } from "@fta/shared";
import { FileWorkspaceDb } from "../storage/workspace-db.js";
import { SseEventBus } from "../sse/event-bus.js";

export interface PiAgentSkeletonOptions<TOutput> {
  agentId: AgentId;
  taskId: string;
  rootDomain?: string;
  systemPrompt: string;
  userPrompt: string;
  /** Optional native multimodal image blocks (e.g. A4 business card direct recognition). */
  images?: ImageContent[];
  model: Model<any>;
  tools?: AgentTool<any>[];
  outputSchema: ZodType<TOutput, ZodTypeDef, unknown>;
  maxSteps?: number;
  timeoutMs?: number;
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
  streamFn?: StreamFn;
  db: FileWorkspaceDb;
  eventBus: SseEventBus;
}

export interface PiAgentRunResult<TOutput> {
  output: TOutput;
  stepsUsed: number;
  repaired: boolean;
  elapsedMs: number;
}

/**
 * Deterministic Outer Skeleton around @mariozechner/pi-agent-core (PDF #1 Sec 3.2):
 * 1. Fixed input context & scoped toolset
 * 2. Hard maxSteps & timeout budget gate
 * 3. Real-time SSE broadcast + agent-traces/*.jsonl persistence
 * 4. Strict Zod output contract with 1 automatic in-place self-repair turn on schema mismatch
 */
export async function runPiAgentWithContract<TOutput>(
  options: PiAgentSkeletonOptions<TOutput>,
): Promise<PiAgentRunResult<TOutput>> {
  const startedAt = Date.now();
  const maxSteps = options.maxSteps ?? 8;
  const timeoutMs = options.timeoutMs ?? 90_000;
  let stepsUsed = 0;

  const agent = new Agent({
    initialState: {
      systemPrompt: options.systemPrompt,
      model: options.model,
      tools: options.tools ?? [],
    },
    getApiKey: options.getApiKey,
    streamFn: options.streamFn,
    beforeToolCall: async ({ toolCall }) => {
      if (stepsUsed >= maxSteps) {
        return {
          block: true,
          reason: `Step budget exceeded (maxSteps=${maxSteps}). Converge and return final JSON now.`,
        };
      }
      return undefined;
    },
  });

  const recordTrace = async (
    kind: "thought" | "tool_call" | "tool_result" | "self_repair" | "final_output" | "error",
    summary: string,
    extra?: { toolName?: string; payload?: unknown },
  ) => {
    await options.db.appendAgentTrace({
      id: `tr_${crypto.randomBytes(5).toString("hex")}`,
      taskId: options.taskId,
      agentId: options.agentId,
      rootDomain: options.rootDomain,
      step: stepsUsed,
      kind,
      toolName: extra?.toolName,
      summary,
      payload: extra?.payload,
      tokensDelta: 0,
      elapsedMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    });
  };

  const unsubscribe = agent.subscribe(async (event: AgentEvent) => {
    if (event.type === "turn_start") {
      stepsUsed += 1;
      options.eventBus.publish({
        type: "agent.step",
        topic: "agents",
        taskId: options.taskId,
        rootDomain: options.rootDomain,
        agentId: options.agentId,
        data: { step: stepsUsed, maxSteps },
      });
      await recordTrace("thought", `Turn ${stepsUsed}/${maxSteps} started`);
    } else if (event.type === "tool_execution_start") {
      options.eventBus.publish({
        type: "agent.tool_call",
        topic: "agents",
        taskId: options.taskId,
        rootDomain: options.rootDomain,
        agentId: options.agentId,
        data: { step: stepsUsed, toolName: event.toolName, args: event.args },
      });
      await recordTrace("tool_call", `Tool ${event.toolName} invoked`, {
        toolName: event.toolName,
        payload: event.args,
      });
    } else if (event.type === "tool_execution_end") {
      options.eventBus.publish({
        type: "agent.tool_result",
        topic: "agents",
        taskId: options.taskId,
        rootDomain: options.rootDomain,
        agentId: options.agentId,
        data: { step: stepsUsed, toolName: event.toolName, isError: event.isError },
      });
      await recordTrace("tool_result", `Tool ${event.toolName} finished (isError=${event.isError})`, {
        toolName: event.toolName,
      });
    }
  });

  const timer = setTimeout(() => {
    agent.abort();
  }, timeoutMs);

  try {
    if (options.images && options.images.length > 0) {
      await agent.prompt(options.userPrompt, options.images);
    } else {
      await agent.prompt(options.userPrompt);
    }
    await agent.waitForIdle();

    const firstText = extractLastAssistantText(agent.state.messages);
    const firstAttempt = parseJsonWithSchema(firstText, options.outputSchema);
    if (firstAttempt.ok) {
      await recordTrace("final_output", "Output validated against Zod contract on first pass");
      return {
        output: firstAttempt.data,
        stepsUsed,
        repaired: false,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // Automatic single in-place self-repair turn on schema mismatch
    options.eventBus.publish({
      type: "agent.self_repair",
      topic: "agents",
      taskId: options.taskId,
      rootDomain: options.rootDomain,
      agentId: options.agentId,
      data: { error: firstAttempt.error },
    });
    await recordTrace("self_repair", `Zod validation failed; triggering 1 self-repair turn: ${firstAttempt.error}`);

    await agent.prompt(
      `Your previous output failed strict JSON schema validation:\n${firstAttempt.error}\n\nReturn ONLY valid JSON matching the required schema with no markdown commentary.`,
    );
    await agent.waitForIdle();

    const secondText = extractLastAssistantText(agent.state.messages);
    const secondAttempt = parseJsonWithSchema(secondText, options.outputSchema);
    if (secondAttempt.ok) {
      await recordTrace("final_output", "Output validated against Zod contract after self-repair");
      return {
        output: secondAttempt.data,
        stepsUsed,
        repaired: true,
        elapsedMs: Date.now() - startedAt,
      };
    }

    await recordTrace("error", `Schema validation failed after self-repair: ${secondAttempt.error}`);
    throw new Error(`Pi Agent output failed Zod validation after self-repair: ${secondAttempt.error}`);
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

function extractLastAssistantText(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as Partial<AssistantMessage> | undefined;
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      const text = msg.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("\n")
        .trim();
      if (text.length > 0) return text;
    }
  }
  return "";
}

function parseJsonWithSchema<T>(
  rawText: string,
  schema: ZodType<T, ZodTypeDef, unknown>,
): { ok: true; data: T } | { ok: false; error: string } {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (!cleaned) {
    return { ok: false, error: "Assistant returned empty response." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    // Fallback: try extracting outermost JSON object
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return { ok: false, error: `Invalid JSON: ${(err as Error).message}` };
      }
    } else {
      return { ok: false, error: `Invalid JSON: ${(err as Error).message}` };
    }
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: details };
  }
  return { ok: true, data: result.data };
}
