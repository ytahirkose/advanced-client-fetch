/** Longest time a lookup waits for another request's background cache write (ms). */
const MAX_PENDING_WAIT_MS = 250;

/** Remembered invalidations (LRU); older ones collapse into a conservative floor. */
const MAX_INVALIDATIONS = 10000;

/**
 * Cache writes run in the background (the caller gets its response without waiting for the whole
 * body). A lookup of the same key waits briefly for a pending write (bounded, and never past its
 * own abort/timeout) and otherwise goes to the network. Invalidation never waits: a write is
 * dropped when its *request started* before the latest invalidation of its key, so a GET in flight
 * across a POST can never store pre-POST data.
 */
export class PendingStores {
  private readonly pending = new Map<string, Promise<void>>();
  /** baseKey -> tick of its latest invalidation (insertion order = LRU) */
  private readonly invalidatedAt = new Map<string, number>();
  /** Highest tick among forgotten invalidations: writes that started before it are dropped */
  private floor = 0;
  private tick = 0;

  /** Call when a request starts; pass the result to `run()`. */
  begin(): number {
    return ++this.tick;
  }

  private isCurrent(baseKey: string, startedAt: number): boolean {
    return startedAt > (this.invalidatedAt.get(baseKey) ?? this.floor);
  }

  /** Run `work` for `baseKey`; `isCurrent()` turns false once the key was invalidated after `startedAt`. */
  run(baseKey: string, startedAt: number, work: (isCurrent: () => boolean) => Promise<void>): void {
    const previous = this.pending.get(baseKey);
    const start = () => work(() => this.isCurrent(baseKey, startedAt));
    const task: Promise<void> = (previous ? previous.then(start) : start())
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(baseKey) === task) this.pending.delete(baseKey);
      });
    this.pending.set(baseKey, task);
  }

  invalidate(baseKey: string): void {
    this.invalidatedAt.delete(baseKey);
    this.invalidatedAt.set(baseKey, ++this.tick);
    while (this.invalidatedAt.size > MAX_INVALIDATIONS) {
      const [oldestKey, oldestTick] = this.invalidatedAt.entries().next().value as [string, number];
      this.invalidatedAt.delete(oldestKey);
      // never resurrect: writes that started before a forgotten invalidation are dropped too
      this.floor = Math.max(this.floor, oldestTick);
    }
  }

  /** Wait for a pending write of `baseKey`, at most `MAX_PENDING_WAIT_MS` and never past `signal`. */
  async settle(baseKey: string, signal?: AbortSignal): Promise<void> {
    const task = this.pending.get(baseKey);
    if (!task || signal?.aborted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, MAX_PENDING_WAIT_MS);
        onAbort = () => resolve();
        signal?.addEventListener("abort", onAbort, { once: true });
      })
    ]);
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}
