import type { CacheStorage } from "../../core/index";
import { BoundedStore } from "../shared/bounded-store";
import { DEFAULT_MAX_TOTAL_BYTES, replay, storedSize, toStored } from "../shared/stored-response";

interface CacheEntry {
  /** Holds the complete body bytes (no stream, no tee) */
  response: Response;
  expires: number;
}

/**
 * In-memory cache storage; least recently used entries are evicted first
 */
export class MemoryCacheStorage implements CacheStorage {
  private readonly store: BoundedStore<CacheEntry>;

  /**
   * @param maxSize Maximum entries (default: 1000)
   * @param maxTotalBytes Total body bytes kept (default: 50 MiB); least recently used entries are
   *   evicted first and a body larger than the budget is not stored
   */
  constructor(maxSize: number = 1000, maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES) {
    this.store = new BoundedStore<CacheEntry>(
      maxSize,
      maxTotalBytes,
      5 * 60 * 1000,
      // monotonic clock: a system clock change must not revive or drop entries
      (entry) => performance.now() > entry.expires
    );
  }

  /** Total body bytes currently stored */
  get byteSize(): number {
    return this.store.totalBytes;
  }

  async get(key: string): Promise<Response | undefined> {
    const entry = this.store.get(key, true);
    // A new, unread response per call, built from the stored bytes
    return entry && replay(entry.response);
  }

  /**
   * Stores the response. One that was not produced by the cache plugins is read (consumed) here,
   * so that the byte budget counts its real size; one larger than the budget is not stored.
   */
  async set(key: string, response: Response, ttl: number = 300000): Promise<void> {
    this.store.delete(key);
    const stored = await toStored(response, this.store.maxBytes);
    const bytes = storedSize(stored);
    if (!stored || bytes > this.store.maxBytes) {
      this.store.delete(key);
      return;
    }
    this.store.set(key, { response: stored, expires: performance.now() + ttl }, bytes);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  async has(key: string): Promise<boolean> {
    return this.store.get(key) !== undefined;
  }

  destroy(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}
