/**
 * Cache plugin for Advanced Client Fetch
 * Implements RFC 9111 style HTTP caching with safe Response cloning
 */

import {
  getBodyKey,
  parseHttpDate,
  getContentType,
  type Context,
  type Middleware,
  type CacheOptions,
  type CacheStorage
} from '@advanced-client-fetch/core';
import {
  DEFAULT_MAX_TOTAL_BYTES,
  bufferForCache,
  credentialDigest,
  credentialHeaderNames,
  credentialTuple,
  normalizePluginHeaderNames,
  replay,
  storedCredentials,
  storedSize,
  toStored,
  withHeaders
} from './body-buffer';

export interface CachePluginOptions extends CacheOptions {
  /** Enable cache plugin */
  enabled?: boolean;
  /** Cache only GET requests by default */
  cacheOnlyGET?: boolean;
  /** Serve stale response while revalidating in background */
  staleWhileRevalidate?: boolean;
  /** Additional stale window (ms) after ttl during which stale entries are served while revalidating (default: equals ttl) */
  staleTtl?: number;
  /**
   * Deadline (ms) for a `cacheWithSWR` background revalidation (default: 30000). A revalidation
   * that takes longer is aborted, so a hanging upstream never blocks later revalidations.
   */
  revalidateTimeout?: number;
  /**
   * Custom revalidation fetcher used in background by cacheWithSWR. By default revalidation is
   * sent through the rest of the middleware chain and the client's transport.
   */
  revalidate?: (request: Request) => Promise<Response>;
  /**
   * Cache requests that carry credentials (default: false): `Authorization`, `Cookie`, the other
   * `DEFAULT_SENSITIVE_HEADERS` (`X-API-Key`, `Private-Token`, ...), the client's
   * `sensitiveHeaders` and this plugin's `sensitiveHeaders`. Entries are kept per credential set
   * (since 1.9.1, whatever the `keyGenerator`): a keyed digest of the credential headers is added
   * to the key (never their values) and a stored response is only served to a request whose
   * credential headers are exactly equal.
   */
  cacheAuthenticated?: boolean;
  /**
   * Extra credential header names (added to the defaults and the client's `sensitiveHeaders`).
   * Invalid names throw a `ConfigurationError` when the plugin is created.
   */
  sensitiveHeaders?: string[];
  /**
   * Total body bytes kept by the default `MemoryCacheStorage` (default: 50 MiB); least recently
   * used entries are evicted first. Ignored when you pass your own `storage`.
   */
  maxTotalBytes?: number;
  /** Cache key generator */
  keyGenerator?: (request: Request) => string;
  /** Cache validation */
  validateResponse?: (response: Response) => boolean;
  /**
   * Largest response body (bytes) that is stored (default: 5 MiB). Bigger responses, and
   * streaming responses (`text/event-stream`, NDJSON, `responseType: 'stream'`), pass through
   * uncached so the cache never holds unbounded bodies in memory.
   */
  maxEntryBytes?: number;
  /**
   * Only store responses that carry explicit freshness information (`Cache-Control: max-age` /
   * `s-maxage` or `Expires`). Default: false (responses without such headers are kept for
   * `ttl`). The Node.js presets set this to `true` (since 1.9.0).
   */
  requireCacheHeaders?: boolean;
}

const DEFAULT_MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const STREAMING_CONTENT_TYPE = /text\/event-stream|application\/(?:x-)?ndjson|application\/jsonl/i;
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Streaming responses are consumed incrementally and must never be buffered into a cache. */
function isStreamingExchange(ctx: Context, response?: Response): boolean {
  // Raw `Response` (document) and stream results are read by the caller at its own pace (or never):
  // caching them would keep reading the body in the background after the caller cancelled it.
  if (ctx.meta?.responseType === 'stream' || ctx.meta?.responseType === 'document') return true;
  const type = response?.headers.get('content-type') ?? ctx.req.headers.get('accept') ?? '';
  return STREAMING_CONTENT_TYPE.test(type);
}

/** Request `Cache-Control: no-store` / `no-cache` (or `Pragma: no-cache`) skips cached entries. */
function requestDirectives(request: Request): { noStore: boolean; noCache: boolean } {
  const cc = (request.headers.get('cache-control') ?? '').toLowerCase();
  const pragma = (request.headers.get('pragma') ?? '').toLowerCase();
  const noStore = /(?:^|,)\s*no-store\b/.test(cc);
  return { noStore, noCache: noStore || /(?:^|,)\s*(?:no-cache|max-age=0)\b/.test(cc) || pragma.includes('no-cache') };
}

function hasExplicitFreshness(response: Response): boolean {
  const cc = response.headers.get('cache-control') ?? '';
  return /(?:^|,)\s*(?:s-)?max-age=\d+/i.test(cc) || response.headers.has('expires');
}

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
class PendingStores {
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
        signal?.addEventListener('abort', onAbort, { once: true });
      })
    ]);
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * In-memory cache storage implementation with lazy unref'd cleanup
 */
export class MemoryCacheStorage implements CacheStorage {
  /** Stored responses hold their complete body bytes (no stream, no tee) */
  private cache = new Map<string, { response: Response; expires: number; bytes: number }>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private maxSize: number;
  private readonly maxTotalBytes: number;
  private totalBytes = 0;

  /**
   * @param maxSize Maximum entries (default: 1000)
   * @param maxTotalBytes Total body bytes kept (default: 50 MiB); least recently used entries are
   *   evicted first and a body larger than the budget is not stored
   */
  constructor(maxSize: number = 1000, maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES) {
    this.maxSize = maxSize;
    this.maxTotalBytes =
      typeof maxTotalBytes === 'number' && Number.isFinite(maxTotalBytes) && maxTotalBytes >= 0
        ? maxTotalBytes
        : DEFAULT_MAX_TOTAL_BYTES;
  }

  private remove(key: string): void {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cache.delete(key);
    this.totalBytes -= entry.bytes;
  }

  /** Total body bytes currently stored */
  get byteSize(): number {
    return this.totalBytes;
  }

  private ensureCleanup(): void {
    if (this.cleanupInterval !== null) return;
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 5 * 60 * 1000);
    if (typeof (this.cleanupInterval as any).unref === 'function') {
      (this.cleanupInterval as any).unref();
    }
  }

  private cleanup(): void {
    const now = performance.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now > entry.expires) {
        this.remove(key);
      }
    }
  }

  async get(key: string): Promise<Response | undefined> {
    const entry = this.cache.get(key);
    if (!entry) return undefined;

    if (performance.now() > entry.expires) {
      this.remove(key);
      return undefined;
    }

    // LRU: move to the most-recently-used end
    this.cache.delete(key);
    this.cache.set(key, entry);
    // A new, unread response per call, built from the stored bytes
    return replay(entry.response);
  }

  /**
   * Stores the response. One that was not produced by the cache plugins is read (consumed) here,
   * so that the byte budget counts its real size; one larger than the budget is not stored.
   */
  async set(key: string, response: Response, ttl: number = 300000): Promise<void> {
    this.ensureCleanup();
    this.remove(key);
    const stored = await toStored(response, this.maxTotalBytes);
    const expires = performance.now() + ttl;
    this.remove(key);
    const bytes = storedSize(stored);
    if (!stored || bytes > this.maxTotalBytes) return;
    this.cache.set(key, { response: stored, expires, bytes });
    this.totalBytes += bytes;

    // Evict least-recently-used entries (Map keeps insertion order): O(1) per insert
    while (this.cache.size > this.maxSize || this.totalBytes > this.maxTotalBytes) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
  }

  async delete(key: string): Promise<void> {
    this.remove(key);
  }

  async clear(): Promise<void> {
    this.cache.clear();
    this.totalBytes = 0;
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.cache.clear();
    this.totalBytes = 0;
  }

  size(): number {
    return this.cache.size;
  }
}

/**
 * Unicode-safe cache key generator with LRU bound
 */
class KeyCacheManager {
  private cache = new Map<string, string>();
  private maxSize = 1000;

  generateKey(request: Request): string {
    const normalizedUrl = new URL(request.url).toString();
    const key = `${request.method}:${normalizedUrl}`;

    if (this.cache.has(key)) {
      const existing = this.cache.get(key)!;
      this.cache.delete(key);
      this.cache.set(key, existing);
      return existing;
    }

    // Direct normalized string avoids Latin1-only btoa() crashes on Unicode URLs
    this.cache.set(key, key);
    if (this.cache.size > this.maxSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }

    return key;
  }

  clear(): void {
    this.cache.clear();
  }

  size(): number {
    return this.cache.size;
  }
}

const keyCacheManager = new KeyCacheManager();

function createCacheKeyGenerator(): (request: Request) => string {
  return (request: Request): string => keyCacheManager.generateKey(request);
}

/**
 * Requests carrying credentials (`Authorization`, `Cookie`, the API-key / token headers of
 * `DEFAULT_SENSITIVE_HEADERS` such as `X-API-Key`, and the client's / plugin's `sensitiveHeaders`)
 * are personalised: not cached unless `cacheAuthenticated` is set, and then only per credential
 * set. Returns the exact credential tuple ('' for anonymous requests).
 */
function requestCredentials(ctx: Context, pluginSensitiveHeaders: readonly string[]): string {
  return credentialTuple(ctx.req, credentialHeaderNames(ctx, pluginSensitiveHeaders));
}

/** Key suffix that keeps credential sets apart (a keyed digest, never the values) */
function credentialSuffix(credentials: string): string {
  return credentials ? `|cred:${credentialDigest(credentials)}` : '';
}

/** A stored response may only be served to a request with exactly the same credentials. */
function sameCredentials(stored: Response, credentials: string): boolean {
  return (storedCredentials(stored) ?? credentials) === credentials;
}

function isBypassed(meta: Record<string, any> | undefined): boolean {
  return meta?.cache === false;
}

/**
 * Tracks `Vary` header names per base key so that variants are stored under distinct keys.
 */
class VaryIndex {
  private names = new Map<string, string[]>();

  private variants = new Map<string, Set<string>>();

  keyFor(baseKey: string, request: Request): string {
    const names = this.names.get(baseKey);
    if (!names || names.length === 0) return baseKey;
    return `${baseKey}|vary:${names.map((n) => `${n}=${request.headers.get(n) ?? ''}`).join('&')}`;
  }

  /** Remember a stored key of `baseKey` so that every variant can be invalidated later. */
  track(baseKey: string, key: string): void {
    let set = this.variants.get(baseKey);
    if (!set) {
      set = new Set();
      this.variants.set(baseKey, set);
      if (this.variants.size > 5000) {
        const oldest = this.variants.keys().next().value;
        if (oldest !== undefined) this.variants.delete(oldest);
      }
    }
    if (set.size < 100) set.add(key);
  }

  /** All stored keys of `baseKey` (the base key included); forgets them. */
  take(baseKey: string): string[] {
    const keys = [baseKey, ...(this.variants.get(baseKey) ?? [])];
    this.variants.delete(baseKey);
    return keys;
  }

  /** Returns false when the response must not be cached (Vary: *) */
  record(baseKey: string, response: Response): boolean {
    const vary = response.headers.get('vary');
    if (!vary) return true;
    const names = vary
      .split(',')
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
    if (names.includes('*')) return false;
    this.names.set(baseKey, names.sort());
    if (this.names.size > 5000) {
      const oldest = this.names.keys().next().value;
      if (oldest !== undefined) this.names.delete(oldest);
    }
    return true;
  }
}

/**
 * Create cache middleware.
 *
 * - Only GET is cached by default (`cacheOnlyGET`); other methods are keyed with their body.
 * - Requests with credential headers (`Authorization`, `Cookie`, `X-API-Key` and the other
 *   `DEFAULT_SENSITIVE_HEADERS`, plus `sensitiveHeaders`) are not cached unless `cacheAuthenticated`.
 * - Freshness: `Cache-Control: max-age` / `s-maxage`, else `Expires` (strict HTTP-date; past or
 *   invalid = not stored), else `ttl`.
 * - Responses with `Set-Cookie`, `Cache-Control: no-store | private`, `Vary: *`, streaming content
 *   types or bodies above `maxEntryBytes` are never stored; other `Vary` headers create
 *   per-variant entries.
 * - Request `Cache-Control: no-cache` skips the stored entry (a fresh response may be stored),
 *   `no-store` bypasses the cache completely.
 * - A successful POST/PUT/PATCH/DELETE invalidates the stored GET entries of the same URL.
 * - `RequestOptions.cache === false` (`ctx.meta.cache`) bypasses the cache for one request.
 */
export function cache(options: CachePluginOptions = {}): Middleware {
  return createCacheMiddleware(options);
}

function createCacheMiddleware(
  options: CachePluginOptions,
  ttlCalculator?: (response: Response) => number
): Middleware {
  const {
    enabled = true,
    ttl = 300000,
    maxTotalBytes,
    storage = new MemoryCacheStorage(1000, maxTotalBytes),
    sensitiveHeaders,
    cacheOnlyGET = true,
    cacheAuthenticated = false,
    keyGenerator = createCacheKeyGenerator(),
    validateResponse = defaultValidateResponse,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    requireCacheHeaders = false
  } = options as CachePluginOptions & { storage?: CacheStorage };

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const pluginSensitiveHeaders = normalizePluginHeaderNames(sensitiveHeaders, 'cache.sensitiveHeaders');
  const varyIndex = new VaryIndex();
  const pendingStores = new PendingStores();
  const maxBytes = Number.isFinite(maxEntryBytes) && maxEntryBytes >= 0 ? maxEntryBytes : DEFAULT_MAX_ENTRY_BYTES;

  const invalidate = async (request: Request): Promise<void> => {
    let baseKey: string;
    try {
      baseKey = keyGenerator(new Request(request.url, { headers: request.headers }));
    } catch {
      return;
    }
    pendingStores.invalidate(baseKey);
    for (const key of varyIndex.take(baseKey)) {
      await storage.delete(key);
    }
  };

  const handle: Middleware = async (ctx, next) => {
    const request = ctx.req;
    const method = request.method.toUpperCase();

    if ((cacheOnlyGET && method !== 'GET') || isBypassed(ctx.meta)) {
      return next();
    }
    const directives = requestDirectives(request);
    const credentials = requestCredentials(ctx, pluginSensitiveHeaders);
    if (
      directives.noStore ||
      isRangeRequest(request) ||
      isStreamingExchange(ctx) ||
      (!cacheAuthenticated && credentials !== '')
    ) {
      return next();
    }

    let baseKey = keyGenerator(request);
    if (method !== 'GET' && method !== 'HEAD' && request.body) {
      // Non-GET caching (cacheOnlyGET: false) must never answer one body with another's response;
      // unknown/stream bodies are never cached.
      const bodyKey = getBodyKey(request);
      if (!bodyKey) return next();
      baseKey = `${baseKey}|body:${bodyKey}`;
    }
    if (!directives.noCache) {
      await pendingStores.settle(baseKey, ctx.signal);
      const cachedResponse = await storage.get(varyIndex.keyFor(baseKey, request) + credentialSuffix(credentials));
      if (cachedResponse && sameCredentials(cachedResponse, credentials)) {
        const hit = replay(cachedResponse);
        ctx.res = hit;
        ctx.response = hit;
        ctx.meta.cacheHit = true;
        return;
      }
    }

    ctx.meta.cacheHit = false;

    const startedAt = pendingStores.begin();
    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (!isStorableStatus(res) || !validateResponse(res) || res.headers.has('set-cookie')) {
      return;
    }
    if (isStreamingExchange(ctx, res)) return;
    if (requireCacheHeaders && !ttlCalculator && !hasExplicitFreshness(res)) return;

    if (!varyIndex.record(baseKey, res)) {
      return;
    }

    const responseTTL = ttlCalculator ? ttlCalculator(res) : calculateTTL(res, ttl);
    if (responseTTL > 0) {
      // Clone now (synchronously, before the caller reads the body); read the copy in the background
      const copying = bufferForCache(res, maxBytes, credentials);
      copying.catch(() => {});
      pendingStores.run(baseKey, startedAt, async (isCurrent) => {
        const copy = await copying;
        if (copy && isCurrent()) {
          const key = varyIndex.keyFor(baseKey, request) + credentialSuffix(credentials);
          varyIndex.track(baseKey, key);
          await storage.set(key, copy, responseTTL);
        }
      });
    }

    ctx.meta.cacheHit = false;
  };

  return async (ctx, next) => {
    const request = ctx.req;
    const method = request.method.toUpperCase();
    await handle(ctx, next);
    // RFC 9111 §4.4: a successful unsafe request invalidates stored responses for its URL, whatever
    // `cacheOnlyGET` / bypass says
    const res = ctx.res ?? ctx.response;
    if (UNSAFE_METHODS.has(method) && !ctx.meta.cacheHit && res && res.status >= 200 && res.status < 400) {
      await invalidate(request);
    }
  };
}

function defaultValidateResponse(response: Response): boolean {
  if (!isStorableStatus(response)) return false;
  const cacheControl = response.headers.get('cache-control')?.toLowerCase();
  if (cacheControl?.includes('no-store')) return false;
  if (cacheControl?.includes('private')) return false;
  return true;
}

function calculateTTL(response: Response, defaultTTL: number): number {
  const cacheControl = response.headers.get('cache-control')?.toLowerCase();
  if (!cacheControl) return expiresTTL(response) ?? defaultTTL;

  // no-cache requires revalidation before every reuse; no-store forbids storage
  if (cacheControl.includes('no-cache') || cacheControl.includes('no-store')) {
    return 0;
  }

  const maxAgeMatch = cacheControl.match(/(?:^|,\s*)max-age=(\d+)/);
  if (maxAgeMatch) {
    return parseInt(maxAgeMatch[1], 10) * 1000;
  }

  const sMaxAgeMatch = cacheControl.match(/(?:^|,\s*)s-maxage=(\d+)/);
  if (sMaxAgeMatch) {
    return parseInt(sMaxAgeMatch[1], 10) * 1000;
  }

  return expiresTTL(response) ?? defaultTTL;
}

/**
 * Freshness from `Expires` (RFC 9111 §4.2.1: `Expires` minus the response `Date`, or now). An
 * invalid date or one in the past means "already expired" (§5.3): 0. `undefined` when absent.
 */
function expiresTTL(response: Response): number | undefined {
  const expires = response.headers.get('expires');
  if (expires === null) return undefined;
  // Strict HTTP-date: V8's lenient Date.parse reads "2030" or "x 2030" as dates (RFC 9111 §5.3:
  // an invalid Expires means already expired)
  const expiresAt = parseHttpDate(expires);
  if (Number.isNaN(expiresAt)) return 0;
  const date = parseHttpDate(response.headers.get('date'));
  const ttl = expiresAt - (Number.isNaN(date) ? Date.now() : date);
  return ttl > 0 ? ttl : 0;
}

/** Only complete representations may be stored (never 206 partial content, 304, ...). */
function isStorableStatus(response: Response): boolean {
  return response.status === 200 || response.status === 203;
}

/** Range requests produce partial (206) responses; they are never served from or stored in the cache. */
function isRangeRequest(request: Request): boolean {
  return request.headers.has('range');
}

function hasVaryWildcard(response: Response): boolean {
  const vary = response.headers.get('vary');
  if (!vary) return false;
  return vary.split(',').some((part) => part.trim() === '*');
}

function stampResponseWithTimestamp(
  res: Response,
  timestamp: number = Date.now(),
  freshFor?: number
): Response | undefined {
  const headers = new Headers(res.headers);
  headers.set('x-cache-timestamp', timestamp.toString());
  if (freshFor !== undefined) headers.set('x-cache-ttl', String(freshFor));
  return withHeaders(res, headers);
}

/**
 * Create cache middleware with stale-while-revalidate
 */
export function cacheWithSWR(options: CachePluginOptions = {}): Middleware {
  const {
    enabled = true,
    ttl = 300000,
    staleTtl = ttl,
    maxTotalBytes,
    storage = new MemoryCacheStorage(1000, maxTotalBytes),
    sensitiveHeaders,
    staleWhileRevalidate = true,
    cacheAuthenticated = false,
    revalidate,
    keyGenerator,
    validateResponse,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    revalidateTimeout = 30000
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const pluginSensitiveHeaders = normalizePluginHeaderNames(sensitiveHeaders, 'cacheWithSWR.sensitiveHeaders');
  const keyGen = keyGenerator ?? createCacheKeyGenerator();
  const inFlightRevalidations = new Map<string, Promise<void>>();
  const totalTtl = ttl + staleTtl;
  const varyIndex = new VaryIndex();
  const userValidate = validateResponse;
  const isCacheable = (response: Response): boolean => {
    if (!isStorableStatus(response) || hasVaryWildcard(response)) return false;
    if (response.headers.has('set-cookie')) return false;
    if (STREAMING_CONTENT_TYPE.test(response.headers.get('content-type') ?? '')) return false;
    if (userValidate) return userValidate(response);
    const cc = response.headers.get('cache-control') ?? '';
    return !/(no-store|private|no-cache)/i.test(cc) && calculateTTL(response, ttl) > 0;
  };
  /** Freshness of a stored response: the plugin `ttl`, shortened by `max-age` / `s-maxage`. */
  const freshnessOf = (response: Response) => Math.min(ttl, calculateTTL(response, ttl));
  /** Store a bounded copy; the caller keeps its own (unbuffered) response. */
  const pendingStores = new PendingStores();
  const store = (
    baseKey: string,
    req: Request,
    response: Response,
    startedAt: number,
    credentials: string
  ): void => {
    // Clone now (before the caller reads the body); read and store the copy in the background
    const copying = bufferForCache(response, maxEntryBytes, credentials);
    copying.catch(() => {});
    pendingStores.run(baseKey, startedAt, async (isCurrent) => {
      const copy = await copying;
      if (!copy || !isCurrent()) return;
      varyIndex.record(baseKey, response);
      const stamped = stampResponseWithTimestamp(copy, Date.now(), freshnessOf(response));
      if (!stamped) return;
      const key = varyIndex.keyFor(baseKey, req) + credentialSuffix(credentials);
      varyIndex.track(baseKey, key);
      await storage.set(key, stamped, totalTtl);
    });
  };

  return async (ctx, next) => {
    const request = ctx.req;

    const method = request.method.toUpperCase();
    if (method !== 'GET' || isBypassed(ctx.meta)) {
      await next();
      const res = ctx.res ?? ctx.response;
      if (UNSAFE_METHODS.has(method) && res && res.status >= 200 && res.status < 400) {
        try {
          const invalidatedKey = keyGen(new Request(request.url, { headers: request.headers }));
          pendingStores.invalidate(invalidatedKey);
          for (const key of varyIndex.take(invalidatedKey)) {
            await storage.delete(key);
          }
        } catch {
          // ignore invalid URLs
        }
      }
      return;
    }
    const directives = requestDirectives(request);
    const credentials = requestCredentials(ctx, pluginSensitiveHeaders);
    if (
      directives.noStore ||
      isRangeRequest(request) ||
      isStreamingExchange(ctx) ||
      (!cacheAuthenticated && credentials !== '')
    ) {
      return next();
    }

    const baseKey = keyGen(request);
    await pendingStores.settle(baseKey, ctx.signal);
    const cacheKey = varyIndex.keyFor(baseKey, request) + credentialSuffix(credentials);
    const found = directives.noCache ? undefined : await storage.get(cacheKey);
    const cachedResponse = found && sameCredentials(found, credentials) ? found : undefined;

    if (cachedResponse) {
      const tsHeader = cachedResponse.headers.get('x-cache-timestamp');
      const age = tsHeader ? Date.now() - parseInt(tsHeader, 10) : 0;
      const ttlRaw = cachedResponse.headers.get('x-cache-ttl');
      const ttlHeader = ttlRaw !== null ? Number(ttlRaw) : NaN;
      const freshFor = Number.isFinite(ttlHeader) && ttlHeader >= 0 ? Math.min(ttl, ttlHeader) : ttl;

      if (age < freshFor) {
        const hit = replay(cachedResponse);
        ctx.res = hit;
        ctx.response = hit;
        ctx.meta.cacheHit = true;
        return;
      } else if (age < totalTtl && staleWhileRevalidate) {
        const hit = replay(cachedResponse);
        ctx.res = hit;
        ctx.response = hit;
        ctx.meta.cacheHit = true;
        ctx.meta.staleWhileRevalidate = true;

        if (!inFlightRevalidations.has(cacheKey)) {
          const reqCopy = request.clone();
          const deadline = new AbortController();
          const deadlineMs = Number.isFinite(revalidateTimeout) && revalidateTimeout > 0 ? revalidateTimeout : 30000;
          const deadlineTimer = setTimeout(
            () => deadline.abort(new DOMException('SWR revalidation timed out', 'TimeoutError')),
            deadlineMs
          );
          (deadlineTimer as any).unref?.();
          const fetchFresh = (): Promise<Response | undefined> => {
            if (revalidate) {
              // A custom fetcher cannot see the deadline signal; stop waiting for it at the deadline
              return Promise.race([
                revalidate(reqCopy),
                new Promise<never>((_, reject) => {
                  if (deadline.signal.aborted) reject(deadline.signal.reason);
                  deadline.signal.addEventListener('abort', () => reject(deadline.signal.reason), { once: true });
                })
              ]);
            }
            // Defer until the foreground request has finished reading the context, then send
            // the revalidation through the remaining middleware chain + transport (so custom
            // transports, SSRF guards and auth middleware placed after this plugin still apply).
            // It runs on a forked context with its own signal: the foreground request's context
            // (still used by outer middleware) and its finished signal are never touched.
            return new Promise<Response | undefined>((resolve, reject) => {
              setTimeout(() => {
                const background: Context = {
                  ...ctx,
                  req: reqCopy,
                  request: reqCopy,
                  res: undefined,
                  response: undefined,
                  error: undefined,
                  signal: deadline.signal,
                  meta: { ...ctx.meta, staleWhileRevalidate: false, revalidation: true },
                  state: { ...ctx.state }
                };
                next(background).then(() => resolve(background.res ?? background.response), reject);
              }, 0);
            });
          };
          const revalidationStartedAt = pendingStores.begin();
          const revalidationPromise = (async () => {
            try {
              const newResponse = await fetchFresh();
              if (newResponse && isCacheable(newResponse)) {
                store(baseKey, reqCopy, newResponse, revalidationStartedAt, credentials);
                newResponse.body?.cancel().catch(() => {});
              } else {
                await newResponse?.body?.cancel().catch(() => {});
              }
            } catch {
              // Ignore background revalidation errors
            } finally {
              clearTimeout(deadlineTimer);
              inFlightRevalidations.delete(cacheKey);
            }
          })();
          inFlightRevalidations.set(cacheKey, revalidationPromise);
        }

        return;
      }
    }

    ctx.meta.cacheHit = false;
    const startedAt = pendingStores.begin();
    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (isCacheable(res) && !isStreamingExchange(ctx, res)) {
      // store() clones synchronously; the copy is read in the background
      store(baseKey, request, res, startedAt, credentials);
    }

    ctx.meta.cacheHit = false;
  };
}

/**
 * Create cache middleware for specific content types
 */
export function cacheByContentType(
  contentTypes: string[],
  options: CachePluginOptions = {}
): Middleware {
  const mw = cache({
    ...options,
    validateResponse: (response: Response) => {
      const defaultValidator = options.validateResponse || defaultValidateResponse;
      if (!defaultValidator(response)) {
        return false;
      }

      const contentType = getContentType(response);
      if (!contentType || !contentTypes.some((type) => contentType.includes(type))) {
        return false;
      }

      return true;
    }
  });

  return async (ctx, next) => {
    if (ctx.req.method !== 'GET') {
      return next();
    }
    return mw(ctx, next);
  };
}

/**
 * Create cache middleware with a custom TTL per response. Same storage rules as {@link cache}
 * (`no-store`, `private`, `Vary`, `Set-Cookie`, size limits, `keyGenerator`, `enabled`); the TTL
 * comes from `ttlCalculator` instead of `Cache-Control`.
 */
export function cacheWithCustomTTL(
  ttlCalculator: (response: Response) => number,
  options: Omit<CachePluginOptions, 'ttl'> = {}
): Middleware {
  return createCacheMiddleware(options, ttlCalculator);
}
