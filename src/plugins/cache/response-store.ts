import type { CacheStorage } from "../../core/index";
import { credentialDigest } from "../shared/credentials";
import { bufferForCache, storedCredentials } from "../shared/stored-response";
import { VaryIndex } from "./keys";
import { PendingStores } from "./pending-stores";

/** Successful requests with these methods invalidate the stored responses of their URL. */
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Key suffix that keeps credential sets apart (a keyed digest, never the values) */
function credentialSuffix(credentials: string): string {
  return credentials ? `|cred:${credentialDigest(credentials)}` : "";
}

interface StoreRequest {
  baseKey: string;
  request: Request;
  /** Exact credential headers of the request, '' for none */
  credentials: string;
}

/**
 * What `cache()` and `cacheWithSWR()` share: variants, credential separation, background writes and
 * invalidation on top of a `CacheStorage`.
 */
export class ResponseStore {
  private readonly storage: CacheStorage;
  private readonly keyGenerator: (request: Request) => string;
  private readonly maxEntryBytes: number;
  private readonly variants = new VaryIndex();
  private readonly pending = new PendingStores();

  constructor(
    storage: CacheStorage,
    keyGenerator: (request: Request) => string,
    maxEntryBytes: number
  ) {
    this.storage = storage;
    this.keyGenerator = keyGenerator;
    this.maxEntryBytes = maxEntryBytes;
  }

  /** The key a lookup of this request uses now. */
  keyOf({ baseKey, request, credentials }: StoreRequest): string {
    return this.variants.keyFor(baseKey, request, credentialSuffix(credentials));
  }

  /** Stored response for the request, after waiting briefly for a pending write of the same key. */
  async find(lookup: StoreRequest, signal?: AbortSignal): Promise<Response | undefined> {
    await this.pending.settle(lookup.baseKey, signal);
    let stored: Response | undefined;
    try {
      stored = await this.storage.get(this.keyOf(lookup));
    } catch {
      // An unavailable storage (e.g. Redis down) is a miss, not a failed request
      return undefined;
    }
    // Exact comparison on top of the digest in the key; unknown (custom storage) counts as equal
    if (!stored || (storedCredentials(stored) ?? lookup.credentials) !== lookup.credentials) {
      return undefined;
    }
    // This caller wants to see redirects, not the page behind one
    if (lookup.request.redirect === "manual" && stored.redirected) return undefined;
    return stored;
  }

  /** Call when a request starts; pass the result to `save()`. */
  begin(): number {
    return this.pending.begin();
  }

  /**
   * Store a bounded copy in the background; the caller keeps its own (unbuffered) response. Call it
   * before the caller reads the body. `prepare` may change the copy that is stored.
   */
  save(
    target: StoreRequest,
    response: Response,
    ttl: number,
    startedAt: number,
    prepare: (copy: Response) => Response | undefined = (copy) => copy
  ): void {
    const { baseKey, request, credentials } = target;
    const copying = bufferForCache(response, this.maxEntryBytes, credentials);
    copying.catch(() => {});
    this.pending.run(baseKey, startedAt, async (isCurrent) => {
      const copy = await copying;
      if (!copy || !isCurrent()) return;
      const stored = prepare(copy);
      if (!stored) return;
      const suffix = credentialSuffix(credentials);
      const { key, evicted } = this.variants.add(baseKey, request, response, suffix);
      await Promise.all(evicted.map((evictedKey) => this.storage.delete(evictedKey)));
      await this.storage.set(key, stored, ttl);
    });
  }

  /**
   * RFC 9111 §4.4: a successful unsafe request invalidates the stored GET responses of its URL, all
   * variants and credential sets included.
   */
  async invalidateAfter(request: Request, response: Response | undefined): Promise<void> {
    const method = request.method.toUpperCase();
    const succeeded = response && response.status >= 200 && response.status < 400;
    if (!UNSAFE_METHODS.has(method) || !succeeded) return;

    let baseKey: string;
    try {
      baseKey = this.keyGenerator(new Request(request.url, { headers: request.headers }));
    } catch {
      return;
    }
    this.pending.invalidate(baseKey);
    // The write has succeeded: a storage error must not make the caller send it again
    await Promise.allSettled(
      this.variants.take(baseKey).map(async (key) => this.storage.delete(key))
    );
  }
}
