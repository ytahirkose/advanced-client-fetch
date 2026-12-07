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
  /** Custom revalidation fetcher used in background by cacheWithSWR */
  revalidate?: (request: Request) => Promise<Response>;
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

/**
 * Create cache middleware
 */
export function cache(options: CachePluginOptions = {}): Middleware {
  const {
    enabled = true,
    ttl = 300000,
    storage = new MemoryCacheStorage(),
    cacheOnlyGET = true,
    keyGenerator = createCacheKeyGenerator(),
    validateResponse = defaultValidateResponse
  } = options as any;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  return async (ctx, next) => {
    const request = ctx.req;

    if (cacheOnlyGET && request.method !== 'GET') {
      return next();
    }

    const cacheKey = keyGenerator(request);
    const cachedResponse = await storage.get(cacheKey);
    if (cachedResponse) {
      const cloned = cachedResponse.clone();
      ctx.res = cloned;
      ctx.response = cloned;
      ctx.meta.cacheHit = true;
      return;
    }

    ctx.meta.cacheHit = false;
    addCacheHeaders(request);

    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    if (!validateResponse(res)) {
      return;
    }

    const responseTTL = calculateTTL(res, ttl);
    if (responseTTL > 0) {
      await storage.set(cacheKey, res.clone(), responseTTL);
    }

    ctx.meta.cacheHit = false;
  };
}

function defaultValidateResponse(response: Response): boolean {
  if (!response.ok) return false;
  const cacheControl = response.headers.get('cache-control');
  if (cacheControl?.includes('no-store')) return false;
  if (cacheControl?.includes('private')) return false;
  return true;
}

function addCacheHeaders(request: Request): void {
  const etag = request.headers.get('if-none-match');
  if (etag) {
    request.headers.set('if-none-match', etag);
  }
  const lastModified = request.headers.get('if-modified-since');
  if (lastModified) {
    request.headers.set('if-modified-since', lastModified);
  }
}

function calculateTTL(response: Response, defaultTTL: number): number {
  const cacheControl = response.headers.get('cache-control');
  if (!cacheControl) return defaultTTL;

  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  if (maxAgeMatch) {
    return parseInt(maxAgeMatch[1], 10) * 1000;
  }

  const sMaxAgeMatch = cacheControl.match(/s-maxage=(\d+)/);
  if (sMaxAgeMatch) {
    return parseInt(sMaxAgeMatch[1], 10) * 1000;
  }

  if (cacheControl.includes('no-cache') || cacheControl.includes('no-store')) {
    return 0;
  }

  return defaultTTL;
}

function stampResponseWithTimestamp(res: Response, timestamp: number = Date.now()): Response {
  const headers = new Headers(res.headers);
  headers.set('x-cache-timestamp', timestamp.toString());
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
  const isCacheable = validateResponse ?? ((response: Response) => response.ok);

  return async (ctx, next) => {
    const request = ctx.req;

    if (request.method !== 'GET') {
      return next();
    }

    const cacheKey = keyGen(request);
    const cachedResponse = await storage.get(cacheKey);

    if (cachedResponse) {
      const tsHeader = cachedResponse.headers.get('x-cache-timestamp');
      const age = tsHeader ? Date.now() - parseInt(tsHeader, 10) : 0;

      if (age < ttl) {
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
          const revalidationPromise = (async () => {
            try {
              const reqCopy = new Request(request);
              const newResponse = revalidate
                ? await revalidate(reqCopy)
                : await fetch(reqCopy);
              if (isCacheable(newResponse)) {
                const stamped = stampResponseWithTimestamp(newResponse);
                await storage.set(cacheKey, stamped.clone(), totalTtl);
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
      const responseWithTimestamp = stampResponseWithTimestamp(res);
      await storage.set(cacheKey, responseWithTimestamp.clone(), totalTtl);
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

    if (res.ok) {
      const customTtl = ttlCalculator(res);
      if (customTtl > 0) {
        await storage.set(cacheKey, res.clone(), customTtl);
      }
    }

    ctx.meta.cacheHit = false;
  };
}
