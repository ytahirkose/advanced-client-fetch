/** At most this many keys are tracked; the least recently used ones are dropped first. */
const MAX_KEYS = 10_000;

/** Sliding-window request counter per key. */
export class RateWindow {
  private readonly requests = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly max: number;

  constructor(windowMs: number, max: number) {
    this.windowMs = windowMs;
    this.max = max;
  }

  /** Count a request. Returns the ms to wait when the limit is reached (then it is not counted). */
  hit(key: string, now: number): number | undefined {
    const timestamps = this.requests.get(key) ?? [];
    let expired = 0;
    while (expired < timestamps.length && now - timestamps[expired]! >= this.windowMs) expired++;
    if (expired > 0) timestamps.splice(0, expired);

    if (timestamps.length >= this.max) {
      return Math.max(0, this.windowMs - (now - (timestamps[0] ?? now)));
    }
    timestamps.push(now);
    // Re-inserted, so the Map is ordered by last use
    this.requests.delete(key);
    this.requests.set(key, timestamps);
    this.dropStale(now);
    return undefined;
  }

  /** Only looks at the oldest keys, so a request never scans the whole map. */
  private dropStale(now: number): void {
    for (const [key, timestamps] of this.requests) {
      const stale = now - (timestamps[timestamps.length - 1] ?? 0) >= this.windowMs;
      if (!stale && this.requests.size <= MAX_KEYS) break;
      this.requests.delete(key);
    }
  }
}
