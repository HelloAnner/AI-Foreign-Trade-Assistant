/**
 * Bounded Async Semaphore & Wall-Clock Timeout Guards (PDF #2 WDWNFAXK §3.2)
 * Keeps concurrent site scans capped (default 8) with hard per-domain wall-clock limits
 * so 50-100 sites complete smoothly with RSS < 300MB and zero deadlocks.
 */
export class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error(`Invalid semaphore concurrency: ${maxConcurrency}`);
    }
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new Error("Semaphore acquire aborted");
    }
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waiters.indexOf(grant);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("Semaphore acquire aborted"));
      };

      const grant = () => {
        signal?.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(grant);
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) {
      next();
    }
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  getStats(): { active: number; queued: number; maxConcurrency: number } {
    return {
      active: this.active,
      queued: this.waiters.length,
      maxConcurrency: this.maxConcurrency,
    };
  }
}

/**
 * Composes a parent AbortSignal with a hard wall-clock timeout AbortController.
 */
export function createScopedAbort(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; isTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Parent aborted"));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason ?? new Error("Parent aborted"));
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Wall-clock timeout exceeded (${timeoutMs}ms)`));
  }, timeoutMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}
