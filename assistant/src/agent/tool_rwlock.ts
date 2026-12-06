import type { ToolDescriptor } from "../types.ts";

interface Waiter {
  shared: boolean;
  admit: () => void;
}

export class ToolRwLock {
  private readonly queue: Waiter[] = [];
  private readers = 0;
  private writer = false;

  public runShared<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(true, fn);
  }

  public runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(false, fn);
  }

  private async run<T>(shared: boolean, fn: () => Promise<T>): Promise<T> {
    await new Promise<void>((admit) => {
      this.queue.push({ shared, admit });
      this.drain();
    });
    try {
      return await fn();
    } finally {
      if (shared) this.readers -= 1;
      else this.writer = false;
      this.drain();
    }
  }

  private drain(): void {
    while (!this.writer && this.queue.length) {
      const next = this.queue[0]!;
      if (!next.shared && this.readers > 0) return;
      this.queue.shift();
      if (next.shared) this.readers += 1;
      else this.writer = true;
      next.admit();
    }
  }
}

export function canRunToolInParallel(toolName: string, descriptor: ToolDescriptor | null, effectiveMode?: string): boolean {
  return descriptor !== null && descriptor.sideEffect === false && !descriptor.cognitionWrite &&
    toolName !== "tool_search" && toolName !== "host_read_file" &&
    effectiveMode !== "single_approval" && descriptor.defaultPermission !== "single_approval";
}
