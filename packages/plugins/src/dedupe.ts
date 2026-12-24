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
  hashKey,
  type Context,
  type HttpMethod,
  type Middleware,
  type Request,
  type Response
} from '@advanced-client-fetch/core';
import {
  DEFAULT_MAX_TOTAL_BYTES,
  bufferForCache,
  credentialDigest,
  credentialHeaderNames,
  credentialTuple,
  requestDirectives,
  forbidsReuse,
  normalizePluginHeaderNames,
  replay,
  storedCredentials,
  storedSize,
  toStored,
  varyNames
} from './body-buffer';

const SAFE_METHODS: HttpMethod[] = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Headers that make a response caller-specific. They are part of the default dedupe key so that
 * concurrent requests from different users (e.g. a server proxying per-user tokens) or asking for
 * different representations are never merged into one response.
 */
export const DEDUPE_KEY_HEADERS: string[] = [...DEFAULT_SENSITIVE_HEADERS, 'accept', 'accept-language'];

/**
 * Request headers that select a different response for the same URL (a byte range, a 304 / 412).
 * Their values are part of every key, whatever the key generator: a plain GET must never receive
 * another caller's 206 part or empty 304.
 */
const SELECTING_HEADERS = ['range', 'if-range', 'if-none-match', 'if-modified-since', 'if-match', 'if-unmodified-since'];

/** The selecting headers of a request as `name:value` pairs, '' when it has none. */
function selectingTuple(headers: Headers): string {
  const pairs: Array<[string, string]> = [];
  for (const name of SELECTING_HEADERS) {
    const value = headers.get(name);
    if (value !== null) pairs.push([name, value]);
  }
  return pairs.length > 0 ? JSON.stringify(pairs) : '';
}

/** `true` when both requests have the same value for every header named in the response's `Vary`. */
function sameVariant(names: readonly string[], a: Headers, b: Headers): boolean {
  return names.every((name) => a.get(name) === b.get(name));
}

/** Hash of the request's values of the `Vary` headers (values are never stored in clear). */
function variantOf(names: readonly string[], headers: Headers): string {
  return hashKey(JSON.stringify(names.map((name) => [name, headers.get(name)])), 'sha256');
}

/**
 * Default dedupe key: method + URL (with query) + a hash of the credential / content-negotiation
 * headers listed in {@link DEDUPE_KEY_HEADERS}. Header values are hashed, never stored verbatim.
 * (The `dedupe()` plugin adds its own credential separation on top of any key generator.)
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
   * (GET/HEAD/OPTIONS) and successful (2xx) responses, whatever `methods` contains. Since 1.9.2
   * never to responses that `cache()` would not reuse either: `Set-Cookie`,
   * `Cache-Control: no-store | private | no-cache`, `Vary: *`. A stored response with another
   * `Vary` is reused only by requests with equal values of the named headers (since 1.9.3). The
   * lifetime is `maxAge`, not the response's own `max-age` / `Expires`. Requests with `Range` or
   * conditional headers (`If-None-Match`, …) neither store nor reuse completed responses, and a
   * request with `Cache-Control: no-cache` / `no-store` skips the stored one.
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
   * Extra credential header names, on top of `DEFAULT_SENSITIVE_HEADERS` and the client's
   * `sensitiveHeaders`. Invalid names throw a `ConfigurationError` when the plugin is created.
   */
  sensitiveHeaders?: string[];
  /** Maximum number of tracked in-flight requests (oldest stops being shared when exceeded) */
  maxPending?: number;
  /** Methods eligible for in-flight sharing (default: GET, HEAD, OPTIONS) */
  methods?: HttpMethod[];
  /**
   * Key generator for deduplication (may be async). Default: {@link defaultDedupeKeyGenerator}
   * (method + URL + a hash of the `DEFAULT_SENSITIVE_HEADERS` credentials, `Accept` and
   * `Accept-Language`). Whatever the generator, the plugin always adds credential separation: a
   * keyed digest of the credential headers (`DEFAULT_SENSITIVE_HEADERS`, the client's and this
   * plugin's `sensitiveHeaders`) is appended to the key, and a request only joins / reuses an
   * entry whose credential headers are exactly equal to its own.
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
  /**
   * Stored response. `MemoryDedupeStorage` returns a new, unread response on every `get()`; the
   * plugin hands each caller its own response built from the stored bytes.
   */
  response: Response;
  timestamp: number;
  /**
   * Hash of the request headers named in the response's `Vary` (absent without `Vary`). Custom
   * storages must keep it: an entry with `Vary` but without this field is never reused.
   */
  variant?: string;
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
  /** Exact credential headers of the leader; only requests with an equal tuple may join */
  credentials: string;
  /** The leader's request headers as sent to dedupe (compared for the headers in `Vary`) */
  headers: Headers;
}

/**
 * Handed to a waiting caller instead of a response: the shared response sets cookies or varies on
 * a header this caller sent differently, so it sends its own (not deduplicated) request.
 */
const OWN_REQUEST: unique symbol = Symbol('dedupe.ownRequest');

interface Waiter {
  /** The caller's request headers (compared for the headers in `Vary`) */
  headers: Headers;
  /** The caller's own signal (client timeout / user abort) */
  signal?: AbortSignal;
  resolve(res: Response | typeof OWN_REQUEST): void;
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

    return { ...entry, response: replay(entry.response) };
  }

  /**
   * Stores the entry. A response that was not produced by the plugin is read (consumed) here, so
   * that the byte budget counts its real size; one larger than the budget is not stored.
   */
  async set(key: string, entry: DedupeEntry): Promise<void> {
    this.ensureCleanup();
    this.remove(key);
    const response = await toStored(entry.response, this.maxTotalBytes);
    this.remove(key);
    const bytes = storedSize(response);
    if (!response || bytes > this.maxTotalBytes) return;
    this.storage.set(key, { ...entry, response });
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
 * Create deduplication middleware: identical concurrent requests share one network call and every
 * caller gets its own copy of the response. `Range` and conditional headers are part of the key.
 * For GET/HEAD/OPTIONS a response with `Set-Cookie` is not shared: the first waiting caller
 * receives it and the others send their own (not deduplicated) request. So do callers whose
 * values of the headers named in the response's `Vary` differ from the first caller's. Unsafe methods (`dedupeWithBody()`, custom `methods`) are never sent
 * more than once, so their response is shared whatever its headers.
 */
export function dedupe(options: DedupePluginOptions = {}): Middleware {
  const {
    maxAge = 0,
    maxEntryBytes = 5 * 1024 * 1024,
    maxTotalBytes,
    sensitiveHeaders,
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

  const pluginSensitiveHeaders = normalizePluginHeaderNames(sensitiveHeaders, 'dedupe.sensitiveHeaders');
  const eligibleMethods = new Set(methods.map((m) => m.toUpperCase()));
  const pendingRequests = new Map<string, SharedRequest>();
  const updatePending = () => storage.setPendingCount?.(pendingRequests.size);

  /**
   * Wait for the shared response as one caller. The caller's own abort/timeout rejects only this
   * caller; the shared network call is aborted once every waiting caller has aborted.
   */
  const join = (
    shared: SharedRequest,
    signal: AbortSignal | undefined,
    headers: Headers
  ): Promise<Response | typeof OWN_REQUEST> => {
    return new Promise<Response | typeof OWN_REQUEST>((resolve, reject) => {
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
        headers,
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

    // Credential separation on top of any key generator: a keyed digest of the credential
    // headers (defaults + client + plugin `sensitiveHeaders`) in the key, and the exact headers
    // compared before joining or reusing an entry, so requests of different users are never
    // merged, even if two keys collided
    const credentials = credentialTuple(ctx.req, credentialHeaderNames(ctx, pluginSensitiveHeaders));
    const selecting = selectingTuple(ctx.req.headers);
    const key = `${method}|${await keyGenerator(ctx.req)}${credentials ? `|cred:${credentialDigest(credentials)}` : ''}${selecting ? `|sel:${selecting}` : ''}`;
    const directives = requestDirectives(ctx.req);
    // A `no-cache` / `no-store` / `cache: false` request must not join a call that an inner cache
    // may answer
    const pendingKey = directives.noCache || ctx.meta?.cache === false ? `${key}|no-cache` : key;
    const canUseCompletedCache =
      maxAge > 0 && SAFE_METHODS.includes(method as HttpMethod) && !selecting && !directives.noStore;

    if (canUseCompletedCache && !directives.noCache) {
      const cachedEntry = await storage.get(key);
      const names = cachedEntry ? varyNames(cachedEntry.response) : [];
      if (
        cachedEntry &&
        Date.now() - cachedEntry.timestamp < maxAge &&
        (storedCredentials(cachedEntry.response) ?? credentials) === credentials &&
        (names.length === 0 || cachedEntry.variant === variantOf(names, ctx.req.headers))
      ) {
        onDedupe?.(key);
        storage.recordHit?.();
        const hit = replay(cachedEntry.response);
        ctx.res = hit;
        ctx.response = hit;
        return;
      }
    }

    const callerSignal = ctx.signal;
    if (callerSignal?.aborted) {
      // Never start (or join) a network call for a caller that has already given up
      throw abortErrorFrom(callerSignal);
    }
    const found = pendingRequests.get(pendingKey);
    const existing = found && !found.controller.signal.aborted ? found : undefined;
    if (existing && existing.credentials !== credentials) {
      // Same key, different credentials (a collision): never join, never take over the entry
      return next();
    }
    if (existing) {
      onDedupe?.(key);
      storage.recordHit?.();
      const res = await join(existing, callerSignal, ctx.req.headers);
      if (res === OWN_REQUEST) {
        // Its own request, straight to the next middleware (never deduplicated again)
        return next();
      }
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
      key: pendingKey,
      controller: new AbortController(),
      waiting: new Set(),
      credentials,
      // A copy: middleware further in may add headers to the leader's request
      headers: new Headers(ctx.req.headers)
    };
    const leaderResult = join(shared, callerSignal, shared.headers);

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
        if (canUseCompletedCache && res.ok && res.status !== 206 && !forbidsReuse(res)) {
          // Store a complete, bounded copy once its body has arrived (an unread tee branch would
          // buffer without limit and replay a body that timed out or was aborted to later callers)
          const limit = Number.isFinite(maxEntryBytes) && maxEntryBytes >= 0 ? maxEntryBytes : 5 * 1024 * 1024;
          bufferForCache(res, limit, credentials)
            .then(async (copy) => {
              if (!copy) return;
              const names = varyNames(copy);
              const variant = names.length > 0 ? { variant: variantOf(names, shared.headers) } : {};
              await storage.set(key, { response: copy, timestamp: Date.now(), ...variant });
            })
            .catch(() => {});
        }
        return res;
      } finally {
        if (pendingRequests.get(pendingKey) === shared) {
          pendingRequests.delete(pendingKey);
          updatePending();
        }
      }
    })();

    pendingRequests.set(pendingKey, shared);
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
        try {
          // For safe methods the response only goes to callers it was meant for: the ones whose
          // headers named in `Vary` equal the leader's, and only one of them (the first still
          // waiting, normally the leader) when it sets cookies. The others send their own request.
          // Unsafe methods (dedupeWithBody / custom `methods`) are never sent twice, so they keep
          // sharing. (Browsers never expose Set-Cookie.)
          let receivers = waiters;
          if (SAFE_METHODS.includes(method as HttpMethod)) {
            const names = varyNames(res);
            if (names.length > 0) receivers = waiters.filter((w) => sameVariant(names, w.headers, shared.headers));
            if (res.headers?.has?.('set-cookie')) receivers = receivers.slice(0, 1);
          }
          // Every caller keeps its own signal in charge of its body; once every body was aborted or
          // cancelled before it ended, the shared network call is aborted too.
          let abortedBodies = 0;
          const release = (aborted: boolean) => {
            if (aborted && ++abortedBodies === receivers.length) shared.controller.abort();
          };
          const bodies = receivers.map((_, i) => (i === 0 ? res : res.clone()));
          receivers.forEach((waiter, i) => waiter.resolve(linkBodyToCaller(bodies[i], waiter.signal, release)));
          if (receivers.length === 0) res.body?.cancel().catch(() => {});
          if (receivers.length < waiters.length) {
            const served = new Set(receivers);
            for (const waiter of waiters) if (!served.has(waiter)) waiter.resolve(OWN_REQUEST);
          }
        } catch (error) {
          // e.g. a body already consumed further in cannot be cloned: no caller may be left hanging
          // (rejecting an already settled caller does nothing)
          for (const waiter of waiters) waiter.reject(error);
        }
      },
      (error) => {
        const waiters = [...shared.waiting];
        shared.waiting.clear();
        for (const waiter of waiters) waiter.reject(error);
      }
    );

    const res = await leaderResult;
    if (res === OWN_REQUEST) {
      // Only if the leader was not the first waiter; its own request, never deduplicated again
      return next();
    }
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

/**
 * Deduplicate only requests whose `headers` are equal too. The headers are treated like
 * `sensitiveHeaders`: a keyed digest of their values goes into the key (never the clear values,
 * so nothing reaches `onDedupe`) and they are compared exactly before a request joins or reuses
 * an entry.
 */
export function dedupeWithHeaders(
  headers: string[],
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    sensitiveHeaders: [
      ...normalizePluginHeaderNames(options.sensitiveHeaders, 'dedupe.sensitiveHeaders'),
      ...normalizePluginHeaderNames(headers, 'dedupeWithHeaders.headers')
    ]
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
