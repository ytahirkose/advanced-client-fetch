/**
 * Cache plugin for Advanced Client Fetch
 * Implements RFC 9111 style HTTP caching with safe Response cloning
 */

import {
  getContentType,
  type Middleware,
  type CacheOptions,
  type CacheStorage
} from '@advanced-client-fetch/core';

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
   * Custom revalidation fetcher used in background by cacheWithSWR. By default revalidation is
   * sent through the rest of the middleware chain and the client's transport.
   */
  revalidate?: (request: Request) => Promise<Response>;
  /**
   * Cache requests that carry `Authorization` or `Cookie` headers (default: false). Such
   * responses are user-specific; only enable this if the cache is private to one user.
   */
  cacheAuthenticated?: boolean;
  /** Cache key generator */
  keyGenerator?: (request: Request) => string;
  /** Cache validation */
  validateResponse?: (response: Response) => boolean;
}

/**
 * In-memory cache storage implementation with lazy unref'd cleanup
 */
export class MemoryCacheStorage implements CacheStorage {
  private cache = new Map<string, { response: Response; expires: number }>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private maxSize: number;

  constructor(maxSize: number = 1000) {
    this.maxSize = maxSize;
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
        this.cache.delete(key);
      }
    }

    if (this.cache.size > this.maxSize) {
      const entries = Array.from(this.cache.entries());
      entries.sort((a, b) => a[1].expires - b[1].expires);
      const toRemove = entries.slice(0, this.cache.size - this.maxSize);
      toRemove.forEach(([key]) => this.cache.delete(key));
    }
  }

  async get(key: string): Promise<Response | undefined> {
    const entry = this.cache.get(key);
    if (!entry) return undefined;

    if (performance.now() > entry.expires) {
      this.cache.delete(key);
      return undefined;
    }

    return entry.response;
  }

  async set(key: string, response: Response, ttl: number = 300000): Promise<void> {
    this.ensureCleanup();
    const expires = performance.now() + ttl;
    this.cache.set(key, { response, expires });

    if (this.cache.size > this.maxSize * 0.8) {
      this.cleanup();
    }
  }

  async delete(key: string): Promise<void> {
    this.cache.delete(key);
  }

  async clear(): Promise<void> {
    this.cache.clear();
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

function isAuthenticatedRequest(request: Request): boolean {
  return request.headers.has('authorization') || request.headers.has('cookie');
}

function isBypassed(meta: Record<string, any> | undefined): boolean {
  return meta?.cache === false;
}

/**
 * Tracks `Vary` header names per base key so that variants are stored under distinct keys.
 */
class VaryIndex {
  private names = new Map<string, string[]>();

  keyFor(baseKey: string, request: Request): string {
    const names = this.names.get(baseKey);
    if (!names || names.length === 0) return baseKey;
    return `${baseKey}|vary:${names.map((n) => `${n}=${request.headers.get(n) ?? ''}`).join('&')}`;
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
 * - Only GET is cached by default (`cacheOnlyGET`).
 * - Requests with `Authorization`/`Cookie` headers are not cached unless `cacheAuthenticated`.
 * - `Vary: *` responses are never stored; other `Vary` headers create per-variant entries.
 * - `RequestOptions.cache === false` (`ctx.meta.cache`) bypasses the cache for one request.
 */
export function cache(options: CachePluginOptions = {}): Middleware {
  const {
    enabled = true,
    ttl = 300000,
    storage = new MemoryCacheStorage(),
    cacheOnlyGET = true,
    cacheAuthenticated = false,
    keyGenerator = createCacheKeyGenerator(),
    validateResponse = defaultValidateResponse
  } = options as any;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const varyIndex = new VaryIndex();

  return async (ctx, next) => {
    const request = ctx.req;

    if (cacheOnlyGET && request.method !== 'GET') {
      return next();
    }
    if (
      isRangeRequest(request) ||
      isBypassed(ctx.meta) ||
      (!cacheAuthenticated && isAuthenticatedRequest(request))
    ) {
      return next();
    }

    const baseKey = keyGenerator(request);
    const cacheKey = varyIndex.keyFor(baseKey, request);
    const cachedResponse = await storage.get(cacheKey);
    if (cachedResponse) {
      const cloned = cachedResponse.clone();
      ctx.res = cloned;
      ctx.response = cloned;
      ctx.meta.cacheHit = true;
      return;
    }

    ctx.meta.cacheHit = false;

    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (!isStorableStatus(res) || !validateResponse(res)) {
      return;
    }

    if (!varyIndex.record(baseKey, res)) {
      return;
    }

    const responseTTL = calculateTTL(res, ttl);
    if (responseTTL > 0) {
      await storage.set(varyIndex.keyFor(baseKey, request), res.clone(), responseTTL);
    }

    ctx.meta.cacheHit = false;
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
  if (!cacheControl) return defaultTTL;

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

  return defaultTTL;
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
): Response {
  const headers = new Headers(res.headers);
  headers.set('x-cache-timestamp', timestamp.toString());
  if (freshFor !== undefined) headers.set('x-cache-ttl', String(freshFor));
  return new Response(res.clone().body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

/**
 * Create cache middleware with stale-while-revalidate
 */
export function cacheWithSWR(options: CachePluginOptions = {}): Middleware {
  const {
    enabled = true,
    ttl = 300000,
    staleTtl = ttl,
    storage = new MemoryCacheStorage(),
    staleWhileRevalidate = true,
    cacheAuthenticated = false,
    revalidate,
    keyGenerator,
    validateResponse
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const keyGen = keyGenerator ?? createCacheKeyGenerator();
  const inFlightRevalidations = new Map<string, Promise<void>>();
  const totalTtl = ttl + staleTtl;
  const varyIndex = new VaryIndex();
  const userValidate = validateResponse;
  const isCacheable = (response: Response): boolean => {
    if (!isStorableStatus(response) || hasVaryWildcard(response)) return false;
    if (userValidate) return userValidate(response);
    const cc = response.headers.get('cache-control') ?? '';
    return !/(no-store|private|no-cache)/i.test(cc) && calculateTTL(response, ttl) > 0;
  };
  /** Freshness of a stored response: the plugin `ttl`, shortened by `max-age` / `s-maxage`. */
  const freshnessOf = (response: Response) => Math.min(ttl, calculateTTL(response, ttl));
  const store = async (baseKey: string, req: Request, response: Response): Promise<Response> => {
    varyIndex.record(baseKey, response);
    const stamped = stampResponseWithTimestamp(response, Date.now(), freshnessOf(response));
    await storage.set(varyIndex.keyFor(baseKey, req), stamped.clone(), totalTtl);
    return stamped;
  };

  return async (ctx, next) => {
    const request = ctx.req;

    if (request.method !== 'GET') {
      return next();
    }
    if (
      isRangeRequest(request) ||
      isBypassed(ctx.meta) ||
      (!cacheAuthenticated && isAuthenticatedRequest(request))
    ) {
      return next();
    }

    const baseKey = keyGen(request);
    const cacheKey = varyIndex.keyFor(baseKey, request);
    const cachedResponse = await storage.get(cacheKey);

    if (cachedResponse) {
      const tsHeader = cachedResponse.headers.get('x-cache-timestamp');
      const age = tsHeader ? Date.now() - parseInt(tsHeader, 10) : 0;
      const ttlRaw = cachedResponse.headers.get('x-cache-ttl');
      const ttlHeader = ttlRaw !== null ? Number(ttlRaw) : NaN;
      const freshFor = Number.isFinite(ttlHeader) && ttlHeader >= 0 ? Math.min(ttl, ttlHeader) : ttl;

      if (age < freshFor) {
        const cloned = cachedResponse.clone();
        ctx.res = cloned;
        ctx.response = cloned;
        ctx.meta.cacheHit = true;
        return;
      } else if (age < totalTtl && staleWhileRevalidate) {
        const cloned = cachedResponse.clone();
        ctx.res = cloned;
        ctx.response = cloned;
        ctx.meta.cacheHit = true;
        ctx.meta.staleWhileRevalidate = true;

        if (!inFlightRevalidations.has(cacheKey)) {
          const reqCopy = request.clone();
          const fetchFresh = (): Promise<Response | undefined> => {
            if (revalidate) return revalidate(reqCopy);
            // Defer until the foreground request has finished reading the context, then send
            // the revalidation through the remaining middleware chain + transport (so custom
            // transports, SSRF guards and auth middleware placed after this plugin still apply).
            return new Promise<Response | undefined>((resolve, reject) => {
              setTimeout(() => {
                ctx.req = reqCopy;
                ctx.request = reqCopy;
                ctx.res = undefined;
                ctx.response = undefined;
                next().then(() => resolve(ctx.res ?? ctx.response), reject);
              }, 0);
            });
          };
          const revalidationPromise = (async () => {
            try {
              const newResponse = await fetchFresh();
              if (newResponse && isCacheable(newResponse)) {
                await store(baseKey, reqCopy, newResponse);
              } else {
                await newResponse?.body?.cancel().catch(() => {});
              }
            } catch {
              // Ignore background revalidation errors
            } finally {
              inFlightRevalidations.delete(cacheKey);
            }
          })();
          inFlightRevalidations.set(cacheKey, revalidationPromise);
        }

        return;
      }
    }

    ctx.meta.cacheHit = false;
    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (isCacheable(res)) {
      const responseWithTimestamp = await store(baseKey, request, res);
      ctx.res = responseWithTimestamp;
      ctx.response = responseWithTimestamp;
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
 * Create cache middleware with custom TTL per response
 */
export function cacheWithCustomTTL(
  ttlCalculator: (response: Response) => number,
  options: Omit<CachePluginOptions, 'ttl'> = {}
): Middleware {
  const storage = (options as any).storage ?? new MemoryCacheStorage();
  const keyGen = createCacheKeyGenerator();

  return async (ctx, next) => {
    const request = ctx.req;

    if (request.method !== 'GET') {
      return next();
    }
    if (
      isRangeRequest(request) ||
      isBypassed(ctx.meta) ||
      (!(options as CachePluginOptions).cacheAuthenticated && isAuthenticatedRequest(request))
    ) {
      return next();
    }

    const cacheKey = keyGen(request);
    const cachedResponse = await storage.get(cacheKey);

    if (cachedResponse) {
      const cloned = cachedResponse.clone();
      ctx.res = cloned;
      ctx.response = cloned;
      ctx.meta.cacheHit = true;
      return;
    }

    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (isStorableStatus(res) && !hasVaryWildcard(res)) {
      const customTtl = ttlCalculator(res);
      if (customTtl > 0) {
        await storage.set(cacheKey, res.clone(), customTtl);
      }
    }

    ctx.meta.cacheHit = false;
  };
}
