import type { Context, Middleware } from "../../core/index";
import { setBackgroundTimer } from "../../core/timers";
import { requestDirectives, reuseDirectives } from "../shared/cache-control";
import { normalizePluginHeaderNames } from "../shared/credentials";
import { replay, withHeaders } from "../shared/stored-response";
import { defaultCacheKey, requestCredentials } from "./keys";
import { MemoryCacheStorage } from "./memory-storage";
import type { CachePluginOptions } from "./options";
import {
  calculateTTL,
  entryLimit,
  isBypassed,
  isRangeRequest,
  isStorableStatus,
  isStreamingExchange,
  STREAMING_CONTENT_TYPE
} from "./policy";
import { ResponseStore } from "./response-store";

const DEFAULT_REVALIDATE_TIMEOUT = 30000;

/** Keep the time of storage and the freshness with the response, in headers (any storage has them). */
function stamp(copy: Response, freshFor: number): Response | undefined {
  const headers = new Headers(copy.headers);
  headers.set("x-cache-timestamp", String(Date.now()));
  headers.set("x-cache-ttl", String(freshFor));
  return withHeaders(copy, headers);
}

/** Age and freshness (ms) of a stored response; the plugin `ttl` is the upper bound. */
function readStamp(stored: Response, ttl: number): { age: number; freshFor: number } {
  const storedAt = stored.headers.get("x-cache-timestamp");
  const freshRaw = stored.headers.get("x-cache-ttl");
  const freshFor = freshRaw !== null ? Number(freshRaw) : NaN;
  return {
    age: storedAt ? Date.now() - parseInt(storedAt, 10) : 0,
    freshFor: Number.isFinite(freshFor) && freshFor >= 0 ? Math.min(ttl, freshFor) : ttl
  };
}

/**
 * Send the revalidation through the remaining middleware chain and the transport (so custom
 * transports, SSRF guards and auth middleware placed after this plugin still apply), once the
 * foreground request has finished reading the context. It runs on a forked context with its own
 * signal: the foreground context and its finished signal are never touched.
 */
function revalidateInBackground(
  ctx: Context,
  next: (ctx?: Context) => Promise<void>,
  request: Request,
  signal: AbortSignal
): Promise<Response | undefined> {
  const background: Context = {
    ...ctx,
    req: request,
    request,
    res: undefined,
    response: undefined,
    error: undefined,
    signal,
    meta: { ...ctx.meta, staleWhileRevalidate: false, revalidation: true },
    state: { ...ctx.state }
  };
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      next(background).then(() => resolve(background.res ?? background.response), reject);
    }, 0);
  });
}

/** Rejects once `signal` aborts (for work that cannot be aborted itself). */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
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
    maxTotalBytes,
    storage = new MemoryCacheStorage(1000, maxTotalBytes),
    sensitiveHeaders,
    staleWhileRevalidate = true,
    cacheAuthenticated = false,
    revalidate,
    keyGenerator = defaultCacheKey,
    validateResponse,
    maxEntryBytes,
    revalidateTimeout = DEFAULT_REVALIDATE_TIMEOUT
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const pluginSensitiveHeaders = normalizePluginHeaderNames(
    sensitiveHeaders,
    "cacheWithSWR.sensitiveHeaders"
  );
  const revalidateMs =
    Number.isFinite(revalidateTimeout) && revalidateTimeout > 0
      ? revalidateTimeout
      : DEFAULT_REVALIDATE_TIMEOUT;
  const revalidating = new Set<string>();
  const totalTtl = ttl + staleTtl;
  const store = new ResponseStore(storage, keyGenerator, entryLimit(maxEntryBytes));

  const isCacheable = (response: Response): boolean => {
    const directives = reuseDirectives(response);
    if (!isStorableStatus(response) || directives.varyAll || directives.setCookie) return false;
    if (STREAMING_CONTENT_TYPE.test(response.headers.get("content-type") ?? "")) return false;
    if (validateResponse) return validateResponse(response);
    return (
      !directives.noStore &&
      !directives.private &&
      !directives.noCache &&
      calculateTTL(response, ttl) > 0
    );
  };
  /** Fresh for the plugin `ttl`, shortened by `max-age` / `s-maxage`. */
  const save = (target: Parameters<ResponseStore["save"]>[0], res: Response, startedAt: number) =>
    store.save(target, res, totalTtl, startedAt, (copy) =>
      stamp(copy, Math.min(ttl, calculateTTL(res, ttl)))
    );

  return async (ctx, next) => {
    const request = ctx.req;

    if (request.method.toUpperCase() !== "GET" || isBypassed(ctx.meta)) {
      await next();
      await store.invalidateAfter(request, ctx.res ?? ctx.response);
      return;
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

    const target = { baseKey: keyGenerator(request), request, credentials };
    const stored = directives.noCache ? undefined : await store.find(target, ctx.signal);
    if (stored) {
      const { age, freshFor } = readStamp(stored, ttl);
      const isFresh = age < freshFor;
      if (isFresh || (age < totalTtl && staleWhileRevalidate)) {
        ctx.res = ctx.response = replay(stored);
        ctx.meta.cacheHit = true;
        if (!isFresh) {
          ctx.meta.staleWhileRevalidate = true;
          startRevalidation(ctx, next, target);
        }
        return;
      }
    }

    ctx.meta.cacheHit = false;
    const startedAt = store.begin();
    await next();

    const res = ctx.res ?? ctx.response;
    if (!res) return;
    if (isCacheable(res) && !isStreamingExchange(ctx, res)) save(target, res, startedAt);
    // an inner cache may have set it
    ctx.meta.cacheHit = false;
  };

  /** At most one revalidation per key at a time; its errors are ignored. */
  function startRevalidation(
    ctx: Context,
    next: (ctx?: Context) => Promise<void>,
    target: Parameters<ResponseStore["save"]>[0]
  ): void {
    const key = store.keyOf(target);
    if (revalidating.has(key)) return;
    revalidating.add(key);

    const request = target.request.clone();
    const deadline = new AbortController();
    const timer = setBackgroundTimer(
      () => deadline.abort(new DOMException("SWR revalidation timed out", "TimeoutError")),
      revalidateMs
    );
    const startedAt = store.begin();
    // A custom fetcher cannot see the deadline signal; stop waiting for it at the deadline
    const fetching = revalidate
      ? untilAborted(
          Promise.resolve().then(() => revalidate(request)),
          deadline.signal
        )
      : revalidateInBackground(ctx, next, request, deadline.signal);
    fetching
      .then((fresh) => {
        if (!fresh) return;
        if (isCacheable(fresh)) save({ ...target, request }, fresh, startedAt);
        fresh.body?.cancel().catch(() => {});
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        revalidating.delete(key);
      });
  }
}
