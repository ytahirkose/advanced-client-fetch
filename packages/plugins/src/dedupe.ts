/**
 * Deduplication plugin for Advanced Client Fetch
 *
 * By default only *in-flight* requests with safe methods (GET, HEAD, OPTIONS) are shared:
 * concurrent identical requests resolve from a single network call, and nothing is remembered
 * once that call completes. Caching completed responses is opt-in via `maxAge` and is only
 * ever applied to safe methods (use the `cache()` plugin for real HTTP caching).
 */

import {
  DEFAULT_SENSITIVE_HEADERS,
  AdvancedClientFetchAbortError,
  BaseError,
  copyResponseMeta,
  bodyAwareKeyGenerator,
  createKeyGenerator,
  type Context,
  type HttpMethod,
  type Middleware,
  type Request,
  type Response
} from '@advanced-client-fetch/core';
import {
  DEFAULT_MAX_TOTAL_BYTES,
  bodySizeOf,
  bufferForCache,
  credentialHeaderNames,
  hashHeaderValues
} from './body-buffer';

const SAFE_METHODS: HttpMethod[] = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Headers that make a response caller-specific. They are part of the default dedupe key so that
 * concurrent requests from different users (e.g. a server proxying per-user tokens) or asking for
 * different representations are never merged into one response.
 */
export const DEDUPE_KEY_HEADERS: string[] = [...DEFAULT_SENSITIVE_HEADERS, 'accept', 'accept-language'];

/**
 * Default dedupe key: method + URL (with query) + a hash of the credential / content-negotiation
 * headers listed in {@link DEDUPE_KEY_HEADERS}. Header values are hashed, never stored verbatim.
 */
export const defaultDedupeKeyGenerator = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  includeHeaders: DEDUPE_KEY_HEADERS,
  hashAlgorithm: 'fnv'
});

export interface DedupePluginOptions {
  /**
   * Keep completed responses for this many ms and serve them to later identical requests.
   * Default: 0 (disabled — only in-flight requests are shared). Only applied to safe methods
   * (GET/HEAD/OPTIONS) and successful (2xx) responses, whatever `methods` contains.
   */
  maxAge?: number;
  /**
   * Largest body (bytes) kept for `maxAge` (default: 5 MiB, as `cache()`). The copy is read in the
   * background and stored only once the whole body arrived; larger, failed or aborted bodies are
   * never stored.
   */
  maxEntryBytes?: number;
  /**
   * Total body bytes kept by the default `MemoryDedupeStorage` for `maxAge` (default: 50 MiB);
   * least recently stored entries are evicted first. Ignored when you pass your own `storage`.
   */
  maxTotalBytes?: number;
  /**
   * Extra credential header names whose (hashed) values are added to the key, on top of
   * `DEFAULT_SENSITIVE_HEADERS` and the client's `sensitiveHeaders`.
   */
  sensitiveHeaders?: string[];
  /** Maximum number of tracked in-flight requests (oldest stops being shared when exceeded) */
  maxPending?: number;
  /** Methods eligible for in-flight sharing (default: GET, HEAD, OPTIONS) */
  methods?: HttpMethod[];
  /**
   * Key generator for deduplication (may be async). Default: {@link defaultDedupeKeyGenerator}
   * (method + URL + a hash of the `DEFAULT_SENSITIVE_HEADERS` credentials, `Accept` and
   * `Accept-Language`; the client's / plugin's `sensitiveHeaders` are added as a hash too).
   */
  keyGenerator?: (req: Request) => string | Promise<string>;
  /** Callback when request is deduplicated */
  onDedupe?: (key: string) => void;
  /** Storage for completed responses (only used when `maxAge > 0`) and statistics */
  storage?: DedupeStorage;
  /** Enable deduplication */
  enabled?: boolean;
}

export interface DedupeStats {
  totalEntries: number;
  pendingRequests: number;
  cacheHits: number;
}

export interface DedupeStorage {
  get(key: string): Promise<DedupeEntry | undefined>;
  set(key: string, entry: DedupeEntry): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  /** Optional statistics hook used by `getDedupeStats` */
  stats?(): DedupeStats;
  /** Optional hook: called by the middleware for every deduplicated request */
  recordHit?(): void;
  /** Optional hook: called by the middleware whenever the in-flight count changes */
  setPendingCount?(count: number): void;
}

export interface DedupeEntry {
  response: Response;
  timestamp: number;
}

export interface InFlightRequest {
  promise: Promise<Response>;
  timestamp: number;
  key: string;
}

/** Internal shared state of one in-flight request (leader + followers). */
interface SharedRequest extends InFlightRequest {
  /** Aborts the shared network call; fired only when every caller has aborted. */
  controller: AbortController;
  /** Callers (leader included) still waiting for the response */
  waiting: Set<Waiter>;
}

interface Waiter {
  /** The caller's own signal (client timeout / user abort) */
  signal?: AbortSignal;
  resolve(res: Response): void;
  reject(error: unknown): void;
}

/**
 * Keep one caller's signal in charge of its own body after the headers were handed out: its abort
 * or timeout errors that caller's body read (and cancels its branch). `release(aborted)` runs once,
 * when the body ends, is cancelled, or the caller aborts.
 */
function linkBodyToCaller(
  res: Response,
  signal: AbortSignal | undefined,
  release: (aborted: boolean) => void
): Response {
  if (!res.body || res.bodyUsed || !signal) {
    release(false);
    return res;
  }
  const reader = res.body.getReader();
  let released = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const finish = (aborted: boolean) => {
    if (released) return;
    released = true;
    signal.removeEventListener('abort', onAbort);
    release(aborted);
  };
  const onAbort = () => {
    if (released) return;
    try {
      controllerRef?.error(abortErrorFrom(signal));
    } catch {
      // already closed
    }
    reader.cancel(signal.reason).catch(() => {});
    finish(true);
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controllerRef = controller;
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      },
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            finish(false);
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          try {
            controller.error(signal.aborted ? abortErrorFrom(signal) : error);
          } catch {
            // already errored
          }
          finish(signal.aborted);
        }
      },
      cancel(reason) {
        finish(true);
        return reader.cancel(reason);
      }
    },
    { highWaterMark: 0 }
  );
  return copyResponseMeta(
    new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }),
    res
  );
}

/** Response types that are consumed incrementally and must never be shared or buffered. */
const STREAMING_ACCEPT = /text\/event-stream|application\/(?:x-)?ndjson|application\/jsonl/i;

function isStreamingRequest(ctx: { req: Request; meta?: Record<string, any> }): boolean {
  if (ctx.meta?.responseType === 'stream') return true;
  const accept = ctx.req.headers.get('accept');
  return !!accept && STREAMING_ACCEPT.test(accept);
}

function abortErrorFrom(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof BaseError) return reason;
  const isTimeout = (reason as Error | undefined)?.name === 'TimeoutError';
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Request aborted';
  return new AdvancedClientFetchAbortError(message, isTimeout ? 'timeout' : 'aborted', signal);
}

/**
 * In-memory deduplication storage with lazy unref'd cleanup and statistics
 */
export class MemoryDedupeStorage implements DedupeStorage {
  private storage = new Map<string, DedupeEntry>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private hits = 0;
  private pending = 0;

  /**
   */
  private readonly sizes = new Map<string, number>();
  private totalBytes = 0;
  private readonly maxTotalBytes: number;

  /**
   * @param maxEntryAge Entries older than this (ms) are dropped (default: 300000)
   * @param maxEntries Maximum stored completed responses; the oldest is evicted (default: 1000)
   * @param maxTotalBytes Total body bytes kept (default: 50 MiB); the oldest are evicted first and a
   *   body larger than the budget is not stored
   */
  constructor(
    private readonly maxEntryAge: number = 300000,
    private readonly maxEntries: number = 1000,
    maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES
  ) {
    this.maxTotalBytes =
      typeof maxTotalBytes === 'number' && Number.isFinite(maxTotalBytes) && maxTotalBytes >= 0
        ? maxTotalBytes
        : DEFAULT_MAX_TOTAL_BYTES;
  }

  private remove(key: string): void {
    if (!this.storage.delete(key)) return;
    this.totalBytes -= this.sizes.get(key) ?? 0;
    this.sizes.delete(key);
  }

  /** Total body bytes currently stored */
  get byteSize(): number {
    return this.totalBytes;
  }

  private ensureCleanup(): void {
    if (this.cleanupInterval !== null) return;
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 30000);
    if (typeof (this.cleanupInterval as any).unref === 'function') {
      (this.cleanupInterval as any).unref();
    }
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.storage.entries()) {
      if (now - entry.timestamp > this.maxEntryAge) {
        this.remove(key);
      }
    }
  }

  async get(key: string): Promise<DedupeEntry | undefined> {
    const entry = this.storage.get(key);
    if (!entry) return undefined;

    if (Date.now() - entry.timestamp > this.maxEntryAge) {
      this.remove(key);
      return undefined;
    }

    return entry;
  }

  async set(key: string, entry: DedupeEntry): Promise<void> {
    this.ensureCleanup();
    this.remove(key);
    const bytes = bodySizeOf(entry.response);
    if (bytes > this.maxTotalBytes) return;
    this.storage.set(key, entry);
    this.sizes.set(key, bytes);
    this.totalBytes += bytes;
    while (this.storage.size > Math.max(1, this.maxEntries) || this.totalBytes > this.maxTotalBytes) {
      const oldest = this.storage.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
  }

  async delete(key: string): Promise<void> {
    this.remove(key);
  }

  async clear(): Promise<void> {
    this.storage.clear();
    this.sizes.clear();
    this.totalBytes = 0;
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
      totalEntries: this.storage.size,
      pendingRequests: this.pending,
      cacheHits: this.hits
    };
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.storage.clear();
    this.sizes.clear();
    this.totalBytes = 0;
  }
}

/**
 * Create deduplication middleware that clones Responses safely for every caller
 */
export function dedupe(options: DedupePluginOptions = {}): Middleware {
  const {
    maxAge = 0,
    maxEntryBytes = 5 * 1024 * 1024,
    maxTotalBytes,
    sensitiveHeaders: pluginSensitiveHeaders,
    maxPending = 100,
    methods = SAFE_METHODS,
    keyGenerator = defaultDedupeKeyGenerator,
    onDedupe,
    storage = new MemoryDedupeStorage(maxAge > 0 ? maxAge : undefined, undefined, maxTotalBytes),
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const eligibleMethods = new Set(methods.map((m) => m.toUpperCase()));
  const pendingRequests = new Map<string, SharedRequest>();
  const updatePending = () => storage.setPendingCount?.(pendingRequests.size);

  /**
   * Wait for the shared response as one caller. The caller's own abort/timeout rejects only this
   * caller; the shared network call is aborted once every waiting caller has aborted.
   */
  const join = (shared: SharedRequest, signal: AbortSignal | undefined): Promise<Response> => {
    return new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortErrorFrom(signal));
        return;
      }
      const onAbort = () => {
        if (!shared.waiting.delete(waiter)) return;
        reject(abortErrorFrom(signal!));
        if (shared.waiting.size === 0) {
          shared.controller.abort(signal!.reason);
          // A new identical request must not join a call that is being aborted
          if (pendingRequests.get(shared.key) === shared) {
            pendingRequests.delete(shared.key);
            updatePending();
          }
        }
      };
      const waiter: Waiter = {
        signal,
        resolve: (res) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        }
      };
      shared.waiting.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  return async (ctx, next) => {
    const method = (ctx.req.method || 'GET').toUpperCase();
    if (!eligibleMethods.has(method) || isStreamingRequest(ctx)) {
      return next();
    }

    // Credential headers beyond the default key (the client's / plugin's `sensitiveHeaders`) are
    // added as a hash of their values, so requests of different users are never merged
    const extraCredentials = credentialHeaderNames(ctx, pluginSensitiveHeaders).filter(
      (name) => !DEDUPE_KEY_HEADERS.includes(name)
    );
    const credentialHash = extraCredentials.length > 0 ? hashHeaderValues(ctx.req, extraCredentials) : '';
    const key = `${method}|${await keyGenerator(ctx.req)}${credentialHash ? `|cred:${credentialHash}` : ''}`;
    const canUseCompletedCache = maxAge > 0 && SAFE_METHODS.includes(method as HttpMethod);

    if (canUseCompletedCache) {
      const cachedEntry = await storage.get(key);
      if (cachedEntry && Date.now() - cachedEntry.timestamp < maxAge) {
        onDedupe?.(key);
        storage.recordHit?.();
        const cloned = cachedEntry.response.clone();
        ctx.res = cloned;
        ctx.response = cloned;
        return;
      }
    }

    const callerSignal = ctx.signal;
    if (callerSignal?.aborted) {
      // Never start (or join) a network call for a caller that has already given up
      throw abortErrorFrom(callerSignal);
    }
    const found = pendingRequests.get(key);
    const existing = found && !found.controller.signal.aborted ? found : undefined;
    if (existing) {
      onDedupe?.(key);
      storage.recordHit?.();
      const res = await join(existing, callerSignal);
      ctx.res = res;
      ctx.response = res;
      return;
    }

    if (pendingRequests.size >= maxPending) {
      const oldestKey = pendingRequests.keys().next().value;
      if (oldestKey !== undefined) {
        pendingRequests.delete(oldestKey);
      }
    }

    const shared: SharedRequest = {
      promise: undefined as unknown as Promise<Response>,
      timestamp: Date.now(),
      key,
      controller: new AbortController(),
      waiting: new Set()
    };
    const leaderResult = join(shared, callerSignal);

    shared.promise = (async () => {
      try {
        // The network call runs on a forked context with the shared signal, so one caller's abort
        // or timeout neither cancels the response other callers wait for nor lets the still-running
        // call write into a context its caller has already left (e.g. to retry).
        const sharedCtx: Context = {
          ...ctx,
          signal: shared.controller.signal,
          res: undefined,
          response: undefined
        };
        await next(sharedCtx);
        const res = sharedCtx.res ?? sharedCtx.response;
        if (!res) {
          throw new Error('No response received');
        }
        if (canUseCompletedCache && res.ok) {
          // Store a complete, bounded copy once its body has arrived (an unread tee branch would
          // buffer without limit and replay a body that timed out or was aborted to later callers)
          const limit = Number.isFinite(maxEntryBytes) && maxEntryBytes >= 0 ? maxEntryBytes : 5 * 1024 * 1024;
          bufferForCache(res, limit)
            .then(async (copy) => {
              if (copy) await storage.set(key, { response: copy, timestamp: Date.now() });
            })
            .catch(() => {});
        }
        return res;
      } finally {
        if (pendingRequests.get(key) === shared) {
          pendingRequests.delete(key);
          updatePending();
        }
      }
    })();

    pendingRequests.set(key, shared);
    updatePending();

    shared.promise.then(
      (res) => {
        // Hand the original response to one caller and clones only to the others, so a single
        // caller never pays for an unread tee branch that buffers the whole body.
        const waiters = [...shared.waiting];
        shared.waiting.clear();
        if (waiters.length === 0) {
          res.body?.cancel().catch(() => {});
          return;
        }
        // Every caller keeps its own signal in charge of its body; once every body was aborted or
        // cancelled before it ended, the shared network call is aborted too.
        let abortedBodies = 0;
        const release = (aborted: boolean) => {
          if (aborted && ++abortedBodies === waiters.length) shared.controller.abort();
        };
        const bodies = waiters.map((_, i) => (i === 0 ? res : res.clone()));
        waiters.forEach((waiter, i) => waiter.resolve(linkBodyToCaller(bodies[i], waiter.signal, release)));
      },
      (error) => {
        const waiters = [...shared.waiting];
        shared.waiting.clear();
        for (const waiter of waiters) waiter.reject(error);
      }
    );

    const res = await leaderResult;
    ctx.res = res;
    ctx.response = res;
  };
}

export function dedupeWithCustomKey(
  keyGenerator: (req: Request) => string | Promise<string>,
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator
  });
}

/**
 * Deduplicate including the request body in the key.
 *
 * The body is read from the payload registered by the client (string, URLSearchParams, binary);
 * stream / FormData / Blob bodies, or requests whose body was replaced by middleware, get a
 * unique key and are never shared. In-flight sharing applies to `methods` (default: GET, HEAD,
 * OPTIONS, POST, PUT, PATCH, DELETE); completed-response caching (`maxAge`) still only applies to
 * safe methods.
 */
export function dedupeWithBody(
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    methods: ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'],
    ...options,
    keyGenerator: (req) => `${bodyAwareKeyGenerator(req)}|${defaultDedupeKeyGenerator(req)}`
  });
}

export function dedupeWithHeaders(
  headers: string[],
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator: (req) => {
      const baseKey = defaultDedupeKeyGenerator(req);
      const headerKey = headers
        .map((h) => `${h}:${req.headers.get(h) || ''}`)
        .join('|');
      return `${baseKey}:headers:${headerKey}`;
    }
  });
}

/**
 * Get statistics for a dedupe storage. Pass the same storage instance to `dedupe({ storage })`.
 * Custom storages without a `stats()` method report zeros.
 */
export function getDedupeStats(storage: DedupeStorage): Promise<DedupeStats> {
  return Promise.resolve(
    storage.stats?.() ?? {
      totalEntries: 0,
      pendingRequests: 0,
      cacheHits: 0
    }
  );
}

export function clearDedupeCache(storage: DedupeStorage): Promise<void> {
  return storage.clear();
}
