import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  AgentRuntimeStatusSchema,
  AgentStepRecordSchema,
  HunterSseEnvelopeSchema,
  type AgentLifecycleState,
  type AgentRuntimeStatus,
  type AgentStepRecord,
  type CoreAgentId,
  type HunterSseEnvelope,
  type HunterSseEventType,
} from "@fta/shared";
import {
  AsyncKeyLock,
  appendJsonl,
  atomicWriteJson,
  ensureDir,
  readJsonFile,
  readJsonl,
  type SseEventBus,
} from "@fta/core";

export type HunterSseSubscriber = (envelope: HunterSseEnvelope) => void;

const ALL_CORE_AGENTS: CoreAgentId[] = ["A1", "A2", "A3", "A4", "A5", "A6"];
const DEFAULT_MAX_STEPS: Record<CoreAgentId, number> = {
  A1: 6,
  A2: 8,
  A3: 8,
  A4: 5,
  A5: 6,
  A6: 6,
};

/**
 * Dual-Layer Agent Lifecycle Persistence & Persistent RunEventBus (PDF #2 WDWNFAXK §5.1 & §5.2)
 * Layer 1: data/runtime/agents/<agentId>/status.json + data/runs/<runId>/agents-state.json (atomic overwrite)
 * Layer 2: data/runs/<runId>/agent-steps/<agentId>.jsonl (append-only for Inspector Modal)
 * SSE WAL: data/runs/<runId>/events.jsonl (monotonic seq, lossless Last-Event-ID replay + 100ms coalescing)
 */
export class AgentLifecycleEventBus {
  private readonly lock = new AsyncKeyLock();
  private readonly runSeq = new Map<string, number>();
  private readonly subscribers = new Map<string, Set<HunterSseSubscriber>>();
  private readonly pendingCoalesced = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; pending: Map<string, HunterSseEnvelope> }
  >();

  constructor(
    private readonly dataDir: string,
    private readonly globalBus?: SseEventBus,
  ) {}

  private runtimeStatusPath(agentId: CoreAgentId): string {
    return path.join(this.dataDir, "runtime", "agents", agentId, "status.json");
  }

  private runDir(runId: string): string {
    return path.join(this.dataDir, "runs", runId);
  }

  private runEventsPath(runId: string): string {
    return path.join(this.runDir(runId), "events.jsonl");
  }

  private runAgentsStatePath(runId: string): string {
    return path.join(this.runDir(runId), "agents-state.json");
  }

  private runAgentStepsPath(runId: string, agentId: CoreAgentId): string {
    return path.join(this.runDir(runId), "agent-steps", `${agentId}.jsonl`);
  }

  async ensureRunDirs(runId: string): Promise<void> {
    await Promise.all([
      ensureDir(this.runDir(runId)),
      ensureDir(path.join(this.runDir(runId), "agent-steps")),
      ...ALL_CORE_AGENTS.map((id) => ensureDir(path.join(this.dataDir, "runtime", "agents", id))),
    ]);
  }

  private async nextSeq(runId: string): Promise<number> {
    if (!this.runSeq.has(runId)) {
      const existing = await readJsonl(this.runEventsPath(runId), HunterSseEnvelopeSchema);
      const maxSeq = existing.reduce((m, e) => Math.max(m, e.seq), 0);
      this.runSeq.set(runId, maxSeq);
    }
    const next = (this.runSeq.get(runId) ?? 0) + 1;
    this.runSeq.set(runId, next);
    return next;
  }

  /**
   * Emits a strongly typed 12-event SSE envelope:
   * 1) Assigns strictly monotonic seq
   * 2) Appends to data/runs/<runId>/events.jsonl (WAL source of truth)
   * 3) Broadcasts live to subscribers (with optional 100ms coalescing for high-frequency stats/state)
   */
  async emit(
    runId: string,
    type: HunterSseEventType,
    payload: Record<string, unknown>,
    options?: { coalesceKey?: string },
  ): Promise<HunterSseEnvelope> {
    return this.lock.run(`run-events:${runId}`, async () => {
      await ensureDir(this.runDir(runId));
      const seq = await this.nextSeq(runId);
      const envelope = HunterSseEnvelopeSchema.parse({
        seq,
        runId,
        ts: new Date().toISOString(),
        type,
        payload,
      });

      await appendJsonl(this.runEventsPath(runId), envelope);

      // Broadcast live
      if (options?.coalesceKey) {
        this.enqueueCoalesced(runId, options.coalesceKey, envelope);
      } else {
        this.flushCoalesced(runId);
        this.broadcastNow(runId, envelope);
      }

      // Mirror key milestones onto the global SseEventBus so /api/events stays in sync
      this.mirrorToGlobalBus(envelope);
      return envelope;
    });
  }

  private enqueueCoalesced(runId: string, key: string, envelope: HunterSseEnvelope): void {
    let bucket = this.pendingCoalesced.get(runId);
    if (!bucket) {
      const pending = new Map<string, HunterSseEnvelope>();
      const timer = setTimeout(() => {
        this.flushCoalesced(runId);
      }, 100);
      if (typeof timer.unref === "function") timer.unref();
      bucket = { timer, pending };
      this.pendingCoalesced.set(runId, bucket);
    }
    bucket.pending.set(key, envelope);
  }

  flushCoalesced(runId: string): void {
    const bucket = this.pendingCoalesced.get(runId);
    if (!bucket) return;
    clearTimeout(bucket.timer);
    this.pendingCoalesced.delete(runId);
    const ordered = Array.from(bucket.pending.values()).sort((a, b) => a.seq - b.seq);
    for (const ev of ordered) {
      this.broadcastNow(runId, ev);
    }
  }

  private broadcastNow(runId: string, envelope: HunterSseEnvelope): void {
    const subs = this.subscribers.get(runId);
    if (!subs) return;
    for (const listener of subs) {
      try {
        listener(envelope);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  subscribe(runId: string, listener: HunterSseSubscriber): () => void {
    let set = this.subscribers.get(runId);
    if (!set) {
      set = new Set();
      this.subscribers.set(runId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.subscribers.delete(runId);
      }
    };
  }

  async replayEventsAfter(runId: string, afterSeq = 0): Promise<HunterSseEnvelope[]> {
    const all = await readJsonl(this.runEventsPath(runId), HunterSseEnvelopeSchema);
    return all.filter((e) => e.seq > afterSeq).sort((a, b) => a.seq - b.seq);
  }

  /**
   * Creates a standard Web ReadableStream for GET /api/hunter/runs/[runId]/stream
   * with Last-Event-ID / ?afterSeq= lossless disk replay + live push + 15s keep-alive heartbeat.
   */
  createRunSseStream(options: {
    runId: string;
    afterSeq?: number;
    signal?: AbortSignal;
    heartbeatIntervalMs?: number;
  }): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const afterSeq = Math.max(0, options.afterSeq ?? 0);
    const heartbeatMs = options.heartbeatIntervalMs ?? 15_000;

    let unsubscribe: (() => void) | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    let lastSentSeq = afterSeq;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const enqueue = (text: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };

        const sendEnvelope = (ev: HunterSseEnvelope) => {
          if (ev.seq <= lastSentSeq) return;
          lastSentSeq = ev.seq;
          enqueue(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        };

        enqueue("retry: 2000\n");

        // Subscribe BEFORE replay so no gap occurs between disk read and live stream
        const liveQueue: HunterSseEnvelope[] = [];
        let replaying = true;
        unsubscribe = this.subscribe(options.runId, (ev) => {
          if (replaying) {
            liveQueue.push(ev);
          } else {
            sendEnvelope(ev);
          }
        });

        try {
          const missed = await this.replayEventsAfter(options.runId, afterSeq);
          for (const ev of missed) {
            sendEnvelope(ev);
          }
        } catch {
          // Run events file may not exist yet
        }

        replaying = false;
        for (const ev of liveQueue) {
          sendEnvelope(ev);
        }

        heartbeatTimer = setInterval(() => {
          enqueue(": keep-alive\n\n");
        }, heartbeatMs);
        if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();

        if (options.signal) {
          if (options.signal.aborted) {
            cleanup();
            try {
              controller.close();
            } catch {
              // ignore
            }
          } else {
            options.signal.addEventListener(
              "abort",
              () => {
                cleanup();
                try {
                  controller.close();
                } catch {
                  // ignore
                }
              },
              { once: true },
            );
          }
        }
      },
      cancel: () => {
        cleanup();
      },
    });
  }

  /**
   * Layer 1: Atomically update data/runtime/agents/<agentId>/status.json
   * and data/runs/<runId>/agents-state.json, then emit `agent.state_changed`.
   */
  async updateAgentState(
    runId: string,
    agentId: CoreAgentId,
    patch: {
      state: AgentLifecycleState;
      activeDomain?: string | null;
      stepIndex?: number;
      maxSteps?: number;
      currentTool?: string | null;
      actionSummary: string;
      elapsedMs?: number;
      tokensUsedDelta?: number;
      costUsdDelta?: number;
    },
  ): Promise<AgentRuntimeStatus> {
    const prev = await this.getAgentRuntimeStatus(agentId);
    const now = new Date().toISOString();
    const status = AgentRuntimeStatusSchema.parse({
      agentId,
      runId,
      state: patch.state,
      activeDomain: patch.activeDomain !== undefined ? patch.activeDomain : prev.activeDomain,
      stepIndex: patch.stepIndex ?? prev.stepIndex,
      maxSteps: patch.maxSteps ?? DEFAULT_MAX_STEPS[agentId],
      currentTool: patch.currentTool !== undefined ? patch.currentTool : prev.currentTool,
      actionSummary: patch.actionSummary.slice(0, 200),
      elapsedMs: patch.elapsedMs ?? prev.elapsedMs,
      tokensUsed: prev.tokensUsed + (patch.tokensUsedDelta ?? 0),
      costUsd: Number((prev.costUsd + (patch.costUsdDelta ?? 0)).toFixed(5)),
      updatedAt: now,
    });

    await this.lock.run(`agent-status:${agentId}`, async () => {
      await atomicWriteJson(this.runtimeStatusPath(agentId), status);
    });

    await this.lock.run(`run-agents-state:${runId}`, async () => {
      const statePath = this.runAgentsStatePath(runId);
      const existing =
        (await readJsonFile(statePath, z.record(z.string(), AgentRuntimeStatusSchema))) ?? {};
      existing[agentId] = status;
      await atomicWriteJson(statePath, existing);
    });

    await this.emit(
      runId,
      "agent.state_changed",
      {
        agentId,
        state: status.state,
        activeDomain: status.activeDomain,
        stepIndex: status.stepIndex,
        maxSteps: status.maxSteps,
        currentTool: status.currentTool,
        actionSummary: status.actionSummary,
        elapsedMs: status.elapsedMs,
        tokensUsed: status.tokensUsed,
        costUsd: status.costUsd,
      },
      { coalesceKey: `state:${agentId}` },
    );

    return status;
  }

  /**
   * Layer 2: Append a structured AgentStepRecord to data/runs/<runId>/agent-steps/<agentId>.jsonl
   */
  async recordAgentStep(
    runId: string,
    input: {
      agentId: CoreAgentId;
      state: AgentLifecycleState;
      domain?: string | null;
      thoughtSummary: string;
      toolName?: string | null;
      toolArgsBrief?: string | null;
      toolResultBrief?: string | null;
      packetOut?: { toAgent: string; label: string; count: number };
      writtenFiles?: string[];
      cacheHit?: boolean;
      durationMs?: number;
      costUsd?: number;
    },
  ): Promise<AgentStepRecord> {
    const stepPath = this.runAgentStepsPath(runId, input.agentId);
    return this.lock.run(`agent-steps:${runId}:${input.agentId}`, async () => {
      const existing = await readJsonl(stepPath, AgentStepRecordSchema);
      const record = AgentStepRecordSchema.parse({
        stepId: `stp_${crypto.randomBytes(5).toString("hex")}`,
        seq: existing.length + 1,
        agentId: input.agentId,
        state: input.state,
        domain: input.domain ?? null,
        thoughtSummary: input.thoughtSummary.slice(0, 400),
        toolName: input.toolName ?? null,
        toolArgsBrief: input.toolArgsBrief ? input.toolArgsBrief.slice(0, 300) : null,
        toolResultBrief: input.toolResultBrief ? input.toolResultBrief.slice(0, 400) : null,
        packetOut: input.packetOut,
        writtenFiles: input.writtenFiles ?? [],
        cacheHit: input.cacheHit ?? false,
        durationMs: input.durationMs ?? 0,
        costUsd: input.costUsd ?? 0,
        ts: new Date().toISOString(),
      });
      await appendJsonl(stepPath, record);
      return record;
    });
  }

  async emitPacketSent(
    runId: string,
    params: {
      fromAgent: CoreAgentId;
      toAgent: string;
      packetType: string;
      label: string;
      count: number;
      artifactPath: string;
    },
  ): Promise<HunterSseEnvelope> {
    await this.recordAgentStep(runId, {
      agentId: params.fromAgent,
      state: "streaming_output",
      thoughtSummary: `向 ${params.toAgent} 传递数据包: ${params.label}`,
      packetOut: { toAgent: params.toAgent, label: params.label, count: params.count },
      writtenFiles: [params.artifactPath],
    });
    return this.emit(runId, "agent.packet_sent", {
      fromAgent: params.fromAgent,
      toAgent: params.toAgent,
      packetType: params.packetType,
      label: params.label,
      count: params.count,
      artifactPath: params.artifactPath,
    });
  }

  async getAgentRuntimeStatus(agentId: CoreAgentId): Promise<AgentRuntimeStatus> {
    const existing = await readJsonFile(this.runtimeStatusPath(agentId), AgentRuntimeStatusSchema);
    if (existing) return existing;
    return AgentRuntimeStatusSchema.parse({
      agentId,
      runId: null,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: DEFAULT_MAX_STEPS[agentId],
      currentTool: null,
      actionSummary: "待命中",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: new Date().toISOString(),
    });
  }

  async listAllAgentRuntimeStatuses(): Promise<AgentRuntimeStatus[]> {
    return Promise.all(ALL_CORE_AGENTS.map((id) => this.getAgentRuntimeStatus(id)));
  }

  async getAgentSteps(runId: string, agentId: CoreAgentId): Promise<AgentStepRecord[]> {
    return readJsonl(this.runAgentStepsPath(runId, agentId), AgentStepRecordSchema);
  }

  private mirrorToGlobalBus(ev: HunterSseEnvelope): void {
    if (!this.globalBus) return;
    const domain = typeof ev.payload.domain === "string" ? ev.payload.domain : undefined;
    const agentId =
      typeof ev.payload.agentId === "string" &&
      ["A1", "A2", "A3", "A4", "A5", "A6"].includes(ev.payload.agentId)
        ? (ev.payload.agentId as CoreAgentId)
        : undefined;

    if (ev.type === "run.started") {
      this.globalBus.publish({ type: "task.started", topic: "hunter", taskId: ev.runId, data: ev.payload });
    } else if (ev.type === "buyer.qualified") {
      this.globalBus.publish({
        type: "account.updated",
        topic: "hunter",
        taskId: ev.runId,
        rootDomain: domain,
        agentId: "A2",
        data: ev.payload,
      });
    } else if (ev.type === "dmu.verified") {
      this.globalBus.publish({
        type: "dmu.verified",
        topic: "hunter",
        taskId: ev.runId,
        rootDomain: domain,
        agentId: "A3",
        data: ev.payload,
      });
    } else if (ev.type === "tool.call") {
      this.globalBus.publish({
        type: "agent.tool_call",
        topic: "hunter",
        taskId: ev.runId,
        rootDomain: domain,
        agentId,
        data: ev.payload,
      });
    } else if (ev.type === "tool.result") {
      this.globalBus.publish({
        type: "agent.tool_result",
        topic: "hunter",
        taskId: ev.runId,
        rootDomain: domain,
        agentId,
        data: ev.payload,
      });
    } else if (ev.type === "run.completed") {
      this.globalBus.publish({ type: "task.completed", topic: "hunter", taskId: ev.runId, data: ev.payload });
    }
  }
}
