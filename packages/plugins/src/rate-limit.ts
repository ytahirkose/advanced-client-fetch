/**
 * Rate limiting plugin for Advanced Client Fetch
 */

import type { Middleware, Request } from '@advanced-client-fetch/core';

export interface RateLimitPluginOptions {
  /** Number of requests allowed */
  requests: number;
  /** Time window in milliseconds */
  window: number;
  /** Key generator for rate limiting */
  keyGenerator?: (req: Request) => string;
  /** Callback when limit is reached */
  onLimitReached?: (key: string, limit: number) => void;
  /** Maximum entries before opportunistic expired-entry pruning (default: 1000) */
  maxEntries?: number;
  /** Enable rate limiting */
  enabled?: boolean;
}

/**
 * Create rate limit middleware
 */
export function rateLimit(options: RateLimitPluginOptions): Middleware {
  const {
    requests,
    window,
    keyGenerator = (req: Request) => req.url,
    onLimitReached,
    maxEntries = 1000,
    enabled = true,
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const storage = new Map<string, { count: number; resetTime: number }>();

  return async (ctx, next) => {
    const key = keyGenerator(ctx.req);
    const now = Date.now();

    if (storage.size > maxEntries) {
      for (const [entryKey, entry] of storage.entries()) {
        if (now >= entry.resetTime) {
          storage.delete(entryKey);
        }
      }
    }

    let info = storage.get(key);

    // Reset if window has passed
    if (!info || now >= info.resetTime) {
      info = {
        count: 0,
        resetTime: now + window
      };
    }

    // Check if limit exceeded
    if (info.count >= requests) {
      if (onLimitReached) {
        onLimitReached(key, requests);
      }
      throw new Error(`Rate limit exceeded: ${requests} requests per ${window}ms`);
    }

    // Increment counter
    info.count++;
    storage.set(key, info);

    // Continue with request
    await next();
  };
}