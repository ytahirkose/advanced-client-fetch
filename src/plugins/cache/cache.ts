import type { Middleware } from "../../core/index";
import { getBodyKey, getContentType } from "../../core/index";
import { requestDirectives, reuseDirectives } from "../shared/cache-control";
import { normalizePluginHeaderNames } from "../shared/credentials";
import { replay } from "../shared/stored-response";
import { defaultCacheKey, requestCredentials } from "./keys";
import { MemoryCacheStorage } from "./memory-storage";
import type { CachePluginOptions } from "./options";
import {
  calculateTTL,
  defaultValidateResponse,
  entryLimit,
  hasExplicitFreshness,
  isBypassed,
  isRangeRequest,
  isStorableStatus,
  isStreamingExchange
} from "./policy";
import { ResponseStore } from "./response-store";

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
    key,
    keyGenerator = key ?? defaultCacheKey,
    validateResponse = defaultValidateResponse,
    maxEntryBytes,
    requireCacheHeaders = false
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const pluginSensitiveHeaders = normalizePluginHeaderNames(
    sensitiveHeaders,
    "cache.sensitiveHeaders"
  );
  const store = new ResponseStore(storage, keyGenerator, entryLimit(maxEntryBytes));

  const handle: Middleware = async (ctx, next) => {
    const request = ctx.req;
    const method = request.method.toUpperCase();

    if ((cacheOnlyGET && method !== "GET") || isBypassed(ctx.meta)) {
      return next();
    }
    const directives = requestDirectives(request);
    const credentials = requestCredentials(ctx, pluginSensitiveHeaders);
    if (
      directives.noStore ||
      isRangeRequest(request) ||
      isStreamingExchange(ctx) ||
      (!cacheAuthenticated && credentials !== "")
    ) {
      return next();
    }

    let baseKey = keyGenerator(request);
    if (method !== "GET" && method !== "HEAD" && request.body) {
      // Non-GET caching (cacheOnlyGET: false) must never answer one body with another's response;
      // unknown/stream bodies are never cached.
      const bodyKey = getBodyKey(request, "sha256");
      if (!bodyKey) return next();
      baseKey = `${baseKey}|body:${bodyKey}`;
    }
    const target = { baseKey, request, credentials };
    if (!directives.noCache) {
      const stored = await store.find(target, ctx.signal);
      if (stored) {
        ctx.res = ctx.response = replay(stored);
        ctx.meta.cacheHit = true;
        return;
      }
    }

    ctx.meta.cacheHit = false;

    const startedAt = store.begin();
    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;

    const { setCookie, varyAll } = reuseDirectives(res);
    if (!isStorableStatus(res) || !validateResponse(res) || setCookie || varyAll) return;
    if (isStreamingExchange(ctx, res)) return;
    if (requireCacheHeaders && !ttlCalculator && !hasExplicitFreshness(res)) return;

    const responseTTL = ttlCalculator ? ttlCalculator(res) : calculateTTL(res, ttl);
    if (responseTTL > 0) store.save(target, res, responseTTL, startedAt);

    // an inner cache may have set it
    ctx.meta.cacheHit = false;
  };

  return async (ctx, next) => {
    const request = ctx.req;
    await handle(ctx, next);
    // Whatever `cacheOnlyGET` / bypass says
    if (!ctx.meta.cacheHit) await store.invalidateAfter(request, ctx.res ?? ctx.response);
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
    if (ctx.req.method !== "GET") {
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
  options: Omit<CachePluginOptions, "ttl"> = {}
): Middleware {
  return createCacheMiddleware(options, ttlCalculator);
}
