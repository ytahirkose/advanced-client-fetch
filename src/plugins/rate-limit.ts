/**
 * Rate limiting plugin for Advanced Client Fetch
 */

import type { Middleware, Request } from "../core/index";
import { RateLimitError } from "../core/index";

export interface RateLimitPluginOptions {
  /** Number of requests allowed per window */
  requests: number;
  /** Time window in milliseconds */
  window: number;
  /**
   * Limiting algorithm (default: 'fixed-window').
   * - 'fixed-window': counter reset every `window` ms (allows bursts at window edges)
   * - 'sliding-window': exact sliding log of request timestamps over the last `window` ms
   */
  algorithm?: "fixed-window" | "sliding-window";
  /**
   * Key generator for rate limiting. Default (since 1.9.0): the request origin
   * (`https://api.example.com`), i.e. one budget per upstream service, as rate limits are usually
   * enforced per host. Use `keyGenerator: (req) => req.url` for the previous per-URL budgets.
   */
  keyGenerator?: (req: Request) => string;
  /** Callback when limit is reached */
  onLimitReached?: (key: string, limit: number) => void;
  /** Maximum entries before opportunistic expired-entry pruning (default: 1000) */
  maxEntries?: number;
  /** Enable rate limiting */
  enabled?: boolean;
}

/** Default rate-limit key: the request origin (falls back to the URL if it cannot be parsed). */
export function defaultRateLimitKey(req: Request): string {
  try {
    return new URL(req.url).origin;
  } catch {
    return req.url;
  }
}

/**
 * Create rate limit middleware. Requests over the limit are rejected (not queued) with a typed
 * `RateLimitError` carrying `retryAfter` (ms), `limit` and `remaining`.
 */
export function rateLimit(options: RateLimitPluginOptions): Middleware {
  const {
    requests,
    window,
    algorithm = "fixed-window",
    keyGenerator = defaultRateLimitKey,
    onLimitReached,
    maxEntries = 1000,
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const fixedStorage = new Map<string, { count: number; resetTime: number }>();
  const slidingStorage = new Map<string, number[]>();

  // Expired keys are dropped when the map outgrows `maxEntries`, and again only after it doubled:
  // with many live keys a sweep on every request would make each request scan all of them.
  let sweepAbove = maxEntries;
  const sweep = <V>(storage: Map<string, V>, isExpired: (value: V) => boolean): void => {
    if (storage.size <= sweepAbove) return;
    for (const [entryKey, value] of storage) {
      if (isExpired(value)) storage.delete(entryKey);
    }
    sweepAbove = Math.max(maxEntries, storage.size * 2);
  };

  const reject = (req: Request, key: string, retryAfter: number): never => {
    onLimitReached?.(key, requests);
    throw new RateLimitError(
      `Rate limit exceeded: ${requests} requests per ${window}ms`,
      req,
      undefined,
      Math.max(0, retryAfter),
      requests,
      0
    );
  };

  return async (ctx, next) => {
    const key = keyGenerator(ctx.req);
    const now = Date.now();

    if (algorithm === "sliding-window") {
      sweep(slidingStorage, (ts) => ts.length === 0 || now - ts[ts.length - 1]! >= window);

      const timestamps = (slidingStorage.get(key) ?? []).filter((t) => now - t < window);
      if (timestamps.length >= requests) {
        slidingStorage.set(key, timestamps);
        reject(ctx.req, key, window - (now - timestamps[0]!));
      }
      timestamps.push(now);
      slidingStorage.set(key, timestamps);
      await next();
      return;
    }

    sweep(fixedStorage, (entry) => now >= entry.resetTime);

    let info = fixedStorage.get(key);

    // Reset if window has passed
    if (!info || now >= info.resetTime) {
      info = {
        count: 0,
        resetTime: now + window
      };
    }

    // Check if limit exceeded
    if (info.count >= requests) {
      reject(ctx.req, key, info.resetTime - now);
    }

    // Increment counter
    info.count++;
    fixedStorage.set(key, info);

    // Continue with request
    await next();
  };
}
