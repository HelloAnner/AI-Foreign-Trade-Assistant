import {
  SseEventEnvelopeSchema,
  type AgentId,
  type SseEventEnvelope,
  type SseEventType,
} from "@fta/shared";

export interface SseSubscriptionFilter {
  topic?: string;
  taskId?: string;
  rootDomain?: string;
  lastEventId?: string;
}

export type SseListener = (event: SseEventEnvelope) => void;

interface Subscriber {
  filter: SseSubscriptionFilter;
  listener: SseListener;
}

/**
 * In-Process SSE Event Bus with Monotonic Event IDs & Ring Buffer Replay.
 * Supports lossless reconnect via standard `Last-Event-ID` header or query param,
 * per-topic/taskId/rootDomain filtering, and periodic heartbeat keepalives.
 */
export class SseEventBus {
  private seq = 0;
  private readonly buffer: SseEventEnvelope[] = [];
  private readonly subscribers = new Set<Subscriber>();

  constructor(private readonly maxBufferSize = 500) {}

  publish(input: {
    type: SseEventType;
    topic?: string;
    taskId?: string;
    rootDomain?: string;
    agentId?: AgentId;
    data?: Record<string, unknown>;
  }): SseEventEnvelope {
    this.seq += 1;
    const envelope = SseEventEnvelopeSchema.parse({
      id: `evt_${this.seq}`,
      seq: this.seq,
      topic: input.topic ?? "global",
      type: input.type,
      timestamp: new Date().toISOString(),
      taskId: input.taskId,
      rootDomain: input.rootDomain,
      agentId: input.agentId,
      data: input.data ?? {},
    });

    this.buffer.push(envelope);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.shift();
    }

    for (const sub of this.subscribers) {
      if (this.matches(envelope, sub.filter)) {
        try {
          sub.listener(envelope);
        } catch {
          // Isolate faulty listener so other subscribers stay unaffected
        }
      }
    }

    return envelope;
  }

  getReplaySince(lastEventId: string | undefined, filter: SseSubscriptionFilter = {}): SseEventEnvelope[] {
    if (!lastEventId) return [];
    const parsedSeq = parseEventSeq(lastEventId);
    if (parsedSeq === null) return [];
    return this.buffer.filter((e) => e.seq > parsedSeq && this.matches(e, filter));
  }

  subscribe(filter: SseSubscriptionFilter, listener: SseListener): () => void {
    // 1. Replay missed events if client reconnected with Last-Event-ID
    if (filter.lastEventId) {
      const missed = this.getReplaySince(filter.lastEventId, filter);
      for (const evt of missed) {
        listener(evt);
      }
    }

    // 2. Register live subscriber
    const sub: Subscriber = { filter, listener };
    this.subscribers.add(sub);
    return () => {
      this.subscribers.delete(sub);
    };
  }

  /**
   * Creates a standard Web ReadableStream formatted as text/event-stream,
   * complete with `retry:`, `id:`, `event:`, `data:`, Last-Event-ID replay, and heartbeat.
   */
  createWebStream(options: {
    filter?: SseSubscriptionFilter;
    signal?: AbortSignal;
    heartbeatIntervalMs?: number;
    retryMs?: number;
  } = {}): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const filter = options.filter ?? {};
    const heartbeatMs = options.heartbeatIntervalMs ?? 15_000;
    const retryMs = options.retryMs ?? 2_000;

    let unsubscribe: (() => void) | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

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
      start: (controller) => {
        const enqueueText = (text: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };

        // Reconnect retry hint & initial connected frame (omit `id:` so browser Last-Event-ID
        // does not jump past pending replay events before they are delivered)
        enqueueText(`retry: ${retryMs}\n`);
        enqueueText(
          `event: connected\ndata: ${JSON.stringify({
            type: "connected",
            topic: filter.topic ?? "global",
            timestamp: new Date().toISOString(),
            replayingAfter: filter.lastEventId ?? null,
          })}\n\n`,
        );

        unsubscribe = this.subscribe(filter, (event) => {
          enqueueText(formatSseEvent(event));
        });

        heartbeatTimer = setInterval(() => {
          enqueueText(`: heartbeat ${new Date().toISOString()}\n\n`);
        }, heartbeatMs);

        if (options.signal) {
          if (options.signal.aborted) {
            cleanup();
            try {
              controller.close();
            } catch {
              // already closed
            }
          } else {
            options.signal.addEventListener(
              "abort",
              () => {
                cleanup();
                try {
                  controller.close();
                } catch {
                  // already closed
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

  getStats(): { currentSeq: number; bufferedEvents: number; activeSubscribers: number } {
    return {
      currentSeq: this.seq,
      bufferedEvents: this.buffer.length,
      activeSubscribers: this.subscribers.size,
    };
  }

  private matches(event: SseEventEnvelope, filter: SseSubscriptionFilter): boolean {
    if (filter.topic && filter.topic !== "global" && event.topic !== filter.topic) {
      return false;
    }
    if (filter.taskId && event.taskId !== filter.taskId) {
      return false;
    }
    if (filter.rootDomain && event.rootDomain !== filter.rootDomain) {
      return false;
    }
    return true;
  }
}

export function parseEventSeq(lastEventId: string): number | null {
  const match = /^evt_(\d+)$/.exec(lastEventId.trim());
  if (match?.[1]) return Number(match[1]);
  if (/^\d+$/.test(lastEventId.trim())) return Number(lastEventId.trim());
  return null;
}

export function formatSseEvent(event: SseEventEnvelope): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
