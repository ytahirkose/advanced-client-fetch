import { DEFAULT_MAX_TOTAL_BYTES } from "./stored-response";

interface Stored<T> {
  value: T;
  bytes: number;
}

/**
 * Map with an entry limit and a byte budget; the first entries in insertion order are evicted
 * first. Expired entries are swept by an interval that runs only while there are entries and never
 * keeps the process alive.
 */
export class BoundedStore<T> {
  private readonly entries = new Map<string, Stored<T>>();
  private interval: ReturnType<typeof setInterval> | undefined;
  private readonly maxEntries: number;
  readonly maxBytes: number;
  private readonly sweepEvery: number;
  private readonly isExpired: (value: T) => boolean;
  /** Total bytes currently stored */
  totalBytes = 0;

  constructor(
    maxEntries: number,
    maxBytes: number,
    sweepEvery: number,
    isExpired: (value: T) => boolean
  ) {
    this.maxEntries = maxEntries;
    this.maxBytes =
      typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes >= 0
        ? maxBytes
        : DEFAULT_MAX_TOTAL_BYTES;
    this.sweepEvery = sweepEvery;
    this.isExpired = isExpired;
  }

  get size(): number {
    return this.entries.size;
  }

  /** The entry unless it has expired. `touch` makes it the last one to be evicted. */
  get(key: string, touch = false): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.isExpired(entry.value)) {
      this.delete(key);
      return undefined;
    }
    if (touch) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry.value;
  }

  set(key: string, value: T, bytes: number): void {
    this.delete(key);
    this.entries.set(key, { value, bytes });
    this.totalBytes += bytes;
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
    if (this.interval === undefined && this.entries.size > 0) {
      this.interval = setInterval(() => this.sweep(), this.sweepEvery);
      (this.interval as { unref?: () => void }).unref?.();
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
    this.stopSweeping();
  }

  private sweep(): void {
    for (const [key, entry] of this.entries) {
      if (this.isExpired(entry.value)) this.delete(key);
    }
    if (this.entries.size === 0) this.stopSweeping();
  }

  private stopSweeping(): void {
    clearInterval(this.interval);
    this.interval = undefined;
  }
}
