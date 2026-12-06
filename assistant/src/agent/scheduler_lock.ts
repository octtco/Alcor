export type ConcurrencyPriority = "foreground" | "background";

export interface ConcurrencyStats {
  maxConcurrent: number;
  maxBackground: number;
  activeForeground: number;
  activeBackground: number;
  activeTotal: number;
  queuedForeground: number;
  queuedBackground: number;
}

interface Waiter {
  priority: ConcurrencyPriority;
  resolve: () => void;
}

/**
 * Pure concurrency primitive (v5.4 Section 9.1 & Freeze Note #2):
 * - Strict per-session FIFO serialization (same session never runs overlapping turns).
 * - Bounded cross-session concurrency (default 3).
 * - Permanently reserves at least 1 dedicated slot for `foreground` (Bot chat) so
 *   saturated `background` (Work Session / Routine) tasks can NEVER starve interactive chat.
 */
export class SessionConcurrencyController {
  private readonly maxConcurrent: number;
  private readonly maxBackground: number;
  private activeForeground = 0;
  private activeBackground = 0;
  private readonly sessionQueues = new Map<string, Promise<unknown>>();
  private readonly fgWaiters: Waiter[] = [];
  private readonly bgWaiters: Waiter[] = [];

  constructor(maxConcurrent = 3) {
    this.maxConcurrent = Math.max(2, Math.floor(maxConcurrent));
    // Always reserve at least 1 slot exclusively for foreground interactive chat
    this.maxBackground = Math.max(1, this.maxConcurrent - 1);
  }

  public getStats(): ConcurrencyStats {
    return {
      maxConcurrent: this.maxConcurrent,
      maxBackground: this.maxBackground,
      activeForeground: this.activeForeground,
      activeBackground: this.activeBackground,
      activeTotal: this.activeForeground + this.activeBackground,
      queuedForeground: this.fgWaiters.length,
      queuedBackground: this.bgWaiters.length,
    };
  }

  public async waitForSessionIdle(sessionId: string): Promise<void> {
    let tail: Promise<unknown> | undefined;
    while ((tail = this.sessionQueues.get(sessionId))) await tail.catch(() => undefined);
  }

  public runInSession<T>(
    sessionId: string,
    priority: ConcurrencyPriority,
    fn: () => Promise<T>
  ): Promise<T> {
    const previous = this.sessionQueues.get(sessionId) ?? Promise.resolve();

    const taskPromise = previous
      .catch(() => undefined)
      .then(async () => {
        await this.acquireSlot(priority);
        try {
          return await fn();
        } finally {
          this.releaseSlot(priority);
        }
      });

    const tail = taskPromise.finally(() => {
      if (this.sessionQueues.get(sessionId) === tail) {
        this.sessionQueues.delete(sessionId);
      }
    });
    this.sessionQueues.set(sessionId, tail);

    return taskPromise;
  }

  private canAcquire(priority: ConcurrencyPriority): boolean {
    const total = this.activeForeground + this.activeBackground;
    if (total >= this.maxConcurrent) return false;
    if (priority === "background") {
      return this.activeBackground < this.maxBackground;
    }
    return true;
  }

  private acquireSlot(priority: ConcurrencyPriority): Promise<void> {
    if (this.canAcquire(priority)) {
      this.increment(priority);
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const waiter: Waiter = { priority, resolve };
      if (priority === "foreground") {
        this.fgWaiters.push(waiter);
      } else {
        this.bgWaiters.push(waiter);
      }
    });
  }

  private releaseSlot(priority: ConcurrencyPriority): void {
    if (priority === "foreground") {
      this.activeForeground = Math.max(0, this.activeForeground - 1);
    } else {
      this.activeBackground = Math.max(0, this.activeBackground - 1);
    }
    this.dispatchNext();
  }

  private dispatchNext(): void {
    // Always prioritize waiting foreground interactive turns first
    if (this.fgWaiters.length > 0 && this.canAcquire("foreground")) {
      const next = this.fgWaiters.shift()!;
      this.increment("foreground");
      next.resolve();
      return;
    }
    if (this.bgWaiters.length > 0 && this.canAcquire("background")) {
      const next = this.bgWaiters.shift()!;
      this.increment("background");
      next.resolve();
    }
  }

  private increment(priority: ConcurrencyPriority): void {
    if (priority === "foreground") {
      this.activeForeground += 1;
    } else {
      this.activeBackground += 1;
    }
  }
}
