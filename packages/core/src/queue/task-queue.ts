import crypto from "node:crypto";
import {
  TaskRecordSchema,
  type AgentId,
  type TaskBudget,
  type TaskRecord,
  type TaskType,
} from "@fta/shared";
import { FileWorkspaceDb } from "../storage/workspace-db.js";
import { SseEventBus } from "../sse/event-bus.js";

export interface TaskExecutionContext {
  task: TaskRecord;
  signal: AbortSignal;
  reportProgress: (progress: number, message?: string, data?: Record<string, unknown>) => Promise<void>;
  emitEvent: SseEventBus["publish"];
}

export type TaskHandler = (ctx: TaskExecutionContext) => Promise<unknown>;

interface QueuedEntry {
  taskId: string;
}

/**
 * In-Process Async Task Queue persisted to data/tasks/<id>.json.
 * - Zero Redis dependency (PDF #1 Sec 3.1)
 * - Concurrency control, AbortSignal cancellation, live SSE progress broadcasting
 */
export class AsyncTaskQueue {
  private readonly handlers = new Map<TaskType, TaskHandler>();
  private readonly pending: QueuedEntry[] = [];
  private readonly runningControllers = new Map<string, AbortController>();
  private readonly completionWaiters = new Map<string, Array<(task: TaskRecord) => void>>();

  constructor(
    private readonly db: FileWorkspaceDb,
    private readonly eventBus: SseEventBus,
    private readonly concurrency = 3,
  ) {}

  registerHandler(type: TaskType, handler: TaskHandler): void {
    this.handlers.set(type, handler);
  }

  async enqueue(params: {
    type: TaskType;
    title?: string;
    agentId?: AgentId;
    rootDomain?: string;
    payload?: Record<string, unknown>;
    budget?: Partial<TaskBudget>;
  }): Promise<TaskRecord> {
    const now = new Date().toISOString();
    const id = `tsk_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const record = TaskRecordSchema.parse({
      id,
      type: params.type,
      title: params.title ?? params.type,
      agentId: params.agentId,
      rootDomain: params.rootDomain,
      status: "queued",
      payload: params.payload ?? {},
      budget: params.budget ?? {},
      progress: 0,
      createdAt: now,
      updatedAt: now,
    });

    await this.db.saveTask(record);
    this.eventBus.publish({
      type: "task.queued",
      topic: "tasks",
      taskId: record.id,
      rootDomain: record.rootDomain,
      agentId: record.agentId,
      data: { title: record.title, taskType: record.type },
    });

    this.pending.push({ taskId: record.id });
    this.pump();
    return record;
  }

  async cancel(taskId: string): Promise<TaskRecord | null> {
    const pendingIdx = this.pending.findIndex((p) => p.taskId === taskId);
    if (pendingIdx >= 0) {
      this.pending.splice(pendingIdx, 1);
      const task = await this.db.getTask(taskId);
      if (!task) return null;
      const cancelled = await this.db.saveTask({
        ...task,
        status: "cancelled",
        completedAt: new Date().toISOString(),
      });
      this.eventBus.publish({
        type: "task.cancelled",
        topic: "tasks",
        taskId: cancelled.id,
        rootDomain: cancelled.rootDomain,
        agentId: cancelled.agentId,
        data: { reason: "cancelled_before_start" },
      });
      this.notifyWaiters(cancelled);
      return cancelled;
    }

    const controller = this.runningControllers.get(taskId);
    if (controller) {
      controller.abort(new Error("Task cancelled by user"));
      return this.db.getTask(taskId);
    }

    return this.db.getTask(taskId);
  }

  async waitForTask(taskId: string, timeoutMs = 15_000): Promise<TaskRecord> {
    const existing = await this.db.getTask(taskId);
    if (
      existing &&
      (existing.status === "completed" || existing.status === "failed" || existing.status === "cancelled")
    ) {
      return existing;
    }

    return new Promise<TaskRecord>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for task ${taskId}`));
      }, timeoutMs);

      const list = this.completionWaiters.get(taskId) ?? [];
      list.push((doneTask) => {
        clearTimeout(timer);
        resolve(doneTask);
      });
      this.completionWaiters.set(taskId, list);
    });
  }

  getQueueMetrics(): { pending: number; running: number; concurrency: number } {
    return {
      pending: this.pending.length,
      running: this.runningControllers.size,
      concurrency: this.concurrency,
    };
  }

  private pump(): void {
    while (this.runningControllers.size < this.concurrency && this.pending.length > 0) {
      const next = this.pending.shift();
      if (!next) break;
      void this.executeTask(next.taskId);
    }
  }

  private async executeTask(taskId: string): Promise<void> {
    const task = await this.db.getTask(taskId);
    if (!task || task.status === "cancelled") {
      this.pump();
      return;
    }

    const handler = this.handlers.get(task.type);
    const controller = new AbortController();
    this.runningControllers.set(taskId, controller);

    let currentTask = await this.db.saveTask({
      ...task,
      status: "running",
      startedAt: new Date().toISOString(),
    });

    this.eventBus.publish({
      type: "task.started",
      topic: "tasks",
      taskId: currentTask.id,
      rootDomain: currentTask.rootDomain,
      agentId: currentTask.agentId,
      data: { title: currentTask.title, taskType: currentTask.type },
    });

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`Task timeout after ${currentTask.budget.timeoutMs}ms`));
    }, currentTask.budget.timeoutMs);

    try {
      if (!handler) {
        throw new Error(`No handler registered for task type "${currentTask.type}"`);
      }

      const result = await handler({
        task: currentTask,
        signal: controller.signal,
        emitEvent: this.eventBus.publish.bind(this.eventBus),
        reportProgress: async (progress, message, data) => {
          const clamped = Math.max(0, Math.min(100, Math.round(progress)));
          currentTask = await this.db.saveTask({ ...currentTask, progress: clamped });
          this.eventBus.publish({
            type: "task.progress",
            topic: "tasks",
            taskId: currentTask.id,
            rootDomain: currentTask.rootDomain,
            agentId: currentTask.agentId,
            data: { progress: clamped, message: message ?? "", ...(data ?? {}) },
          });
        },
      });

      if (controller.signal.aborted) {
        currentTask = await this.db.saveTask({
          ...currentTask,
          status: "cancelled",
          error: String(controller.signal.reason ?? "Cancelled"),
          completedAt: new Date().toISOString(),
        });
        this.eventBus.publish({
          type: "task.cancelled",
          topic: "tasks",
          taskId: currentTask.id,
          rootDomain: currentTask.rootDomain,
          agentId: currentTask.agentId,
          data: { reason: currentTask.error },
        });
      } else {
        currentTask = await this.db.saveTask({
          ...currentTask,
          status: "completed",
          progress: 100,
          result,
          completedAt: new Date().toISOString(),
        });
        this.eventBus.publish({
          type: "task.completed",
          topic: "tasks",
          taskId: currentTask.id,
          rootDomain: currentTask.rootDomain,
          agentId: currentTask.agentId,
          data: { result },
        });
      }
    } catch (err) {
      const isCancelled = controller.signal.aborted;
      const errMsg = err instanceof Error ? err.message : String(err);
      currentTask = await this.db.saveTask({
        ...currentTask,
        status: isCancelled ? "cancelled" : "failed",
        error: errMsg,
        completedAt: new Date().toISOString(),
      });
      this.eventBus.publish({
        type: isCancelled ? "task.cancelled" : "task.failed",
        topic: "tasks",
        taskId: currentTask.id,
        rootDomain: currentTask.rootDomain,
        agentId: currentTask.agentId,
        data: { error: errMsg },
      });
    } finally {
      clearTimeout(timeoutTimer);
      this.runningControllers.delete(taskId);
      this.notifyWaiters(currentTask);
      this.pump();
    }
  }

  private notifyWaiters(task: TaskRecord): void {
    const waiters = this.completionWaiters.get(task.id);
    if (!waiters) return;
    this.completionWaiters.delete(task.id);
    for (const resolve of waiters) {
      resolve(task);
    }
  }
}
