import { BoundedStore } from "../shared/bounded-store";
import { DEFAULT_MAX_TOTAL_BYTES, replay, storedSize, toStored } from "../shared/stored-response";
import type { DedupeEntry, DedupeStats, DedupeStorage } from "./options";

/**
 * In-memory storage for completed deduplicated responses
 */
export class MemoryDedupeStorage implements DedupeStorage {
  private readonly store: BoundedStore<DedupeEntry>;
  private hits = 0;
  private pending = 0;

  /**
   * @param maxEntryAge Entries older than this (ms) are dropped (default: 300000)
   * @param maxEntries Maximum stored completed responses; the oldest is evicted (default: 1000)
   * @param maxTotalBytes Total body bytes kept (default: 50 MiB); the oldest are evicted first and a
   *   body larger than the budget is not stored
   */
  constructor(
    maxEntryAge: number = 300000,
    maxEntries: number = 1000,
    maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES
  ) {
    this.store = new BoundedStore<DedupeEntry>(
      Math.max(1, maxEntries),
      maxTotalBytes,
      30000,
      (entry) => Date.now() - entry.timestamp > maxEntryAge
    );
  }

  /** Total body bytes currently stored */
  get byteSize(): number {
    return this.store.totalBytes;
  }

  async get(key: string): Promise<DedupeEntry | undefined> {
    const entry = this.store.get(key);
    return entry && { ...entry, response: replay(entry.response) };
  }

  /**
   * Stores the entry. A response that was not produced by the plugin is read (consumed) here, so
   * that the byte budget counts its real size; one larger than the budget is not stored.
   */
  async set(key: string, entry: DedupeEntry): Promise<void> {
    this.store.delete(key);
    const response = await toStored(entry.response, this.store.maxBytes);
    const bytes = storedSize(response);
    if (!response || bytes > this.store.maxBytes) {
      this.store.delete(key);
      return;
    }
    this.store.set(key, { ...entry, response }, bytes);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.hits = 0;
  }

  recordHit(): void {
    this.hits++;
  }

  setPendingCount(count: number): void {
    this.pending = count;
  }

  stats(): DedupeStats {
    return {
      totalEntries: this.store.size,
      pendingRequests: this.pending,
      cacheHits: this.hits
    };
  }

  destroy(): void {
    this.store.clear();
  }
}
