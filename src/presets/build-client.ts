/**
 * Shared assembly of the platform presets: every preset is the same middleware stack with other
 * defaults.
 */

import type { Client, ClientOptions, Middleware } from "../core/index";
import { createClient } from "../core/index";
import type {
  CachePluginOptions,
  CircuitBreakerPluginOptions,
  DedupePluginOptions,
  MetricsOptions,
  RateLimitPluginOptions,
  RetryPluginOptions
} from "../plugins/index";
import {
  cache,
  circuitBreaker,
  dedupe,
  metrics,
  rateLimit,
  retry,
  timeout
} from "../plugins/index";
import { toHeaderRecord } from "./headers";

/** Options common to every preset. */
export interface PresetOptions extends Omit<ClientOptions, "timeout"> {
  /** Enable retry middleware */
  retry?: boolean | RetryPluginOptions;
  /** Enable timeout middleware */
  timeout?: boolean | number;
  /** Enable deduplication middleware */
  dedupe?: boolean | DedupePluginOptions;
  /** Enable metrics middleware */
  metrics?: boolean | MetricsOptions;
  /** Custom middleware */
  middleware?: Middleware[];
}

/** The Node.js preset also offers the stateful server-side plugins. */
export interface ServerPresetOptions extends PresetOptions {
  /** Enable cache middleware */
  cache?: boolean | CachePluginOptions;
  /** Enable rate limiting middleware */
  rateLimit?: boolean | RateLimitPluginOptions;
  /** Enable circuit breaker middleware */
  circuitBreaker?: boolean | CircuitBreakerPluginOptions;
}

/**
 * Build a client from preset options. `cache`, `rateLimit` and `circuitBreaker` are off unless
 * given; caller `middleware` and `plugins` run after the preset's own.
 */
export function buildPresetClient(options: ServerPresetOptions, userAgent?: string): Client {
  const {
    retry: retryOptions = true,
    timeout: timeoutOptions = 30000,
    cache: cacheOptions = false,
    rateLimit: rateLimitOptions = false,
    circuitBreaker: circuitBreakerOptions = false,
    dedupe: dedupeOptions = true,
    metrics: metricsOptions = false,
    middleware = [],
    plugins = [],
    headers,
    ...clientOptions
  } = options;
  const stack: Middleware[] = [];

  if (retryOptions) stack.push(retry(retryOptions === true ? {} : retryOptions));
  if (timeoutOptions) {
    stack.push(timeout({ timeout: timeoutOptions === true ? 30000 : timeoutOptions }));
  }
  if (cacheOptions) {
    // Since 1.9.0 only responses with explicit freshness (Cache-Control max-age / Expires) are
    // cached by default; pass `cache: { requireCacheHeaders: false }` for the old heuristic.
    stack.push(
      cache({ requireCacheHeaders: true, ...(cacheOptions === true ? {} : cacheOptions) })
    );
  }
  if (rateLimitOptions) {
    stack.push(
      rateLimit(rateLimitOptions === true ? { requests: 100, window: 60000 } : rateLimitOptions)
    );
  }
  if (circuitBreakerOptions) {
    stack.push(
      circuitBreaker(
        circuitBreakerOptions === true
          ? { failureThreshold: 5, window: 60000, resetTimeout: 30000 }
          : circuitBreakerOptions
      )
    );
  }
  if (dedupeOptions) stack.push(dedupe(dedupeOptions === true ? {} : dedupeOptions));
  if (metricsOptions) stack.push(metrics(metricsOptions === true ? {} : metricsOptions));

  return createClient({
    ...clientOptions,
    headers: { ...(userAgent ? { "User-Agent": userAgent } : {}), ...toHeaderRecord(headers) },
    plugins: [...stack, ...middleware, ...plugins]
  });
}

/** `options` with a more specific default User-Agent (the caller's own still wins). */
export function withUserAgent<T extends PresetOptions>(options: T, userAgent: string): T {
  return { ...options, headers: { "User-Agent": userAgent, ...toHeaderRecord(options.headers) } };
}

type Recipe =
  | "minimal"
  | "full"
  | "development"
  | "production"
  | "test"
  | "serverless"
  | "microservice"
  | "apiGateway"
  | "cdn"
  | "webSocket"
  | "realTime"
  | "streaming"
  | "batch";

/** Defaults shared by the Edge, Browser, Deno and Bun presets, by use case. */
export const RECIPES: Record<Recipe, PresetOptions> = {
  minimal: { retry: false, timeout: false, dedupe: false, metrics: false },
  full: { retry: true, timeout: 30000, dedupe: true, metrics: true },
  development: {
    retry: { retries: 2, minDelay: 50, maxDelay: 1000 },
    timeout: 10000,
    dedupe: true,
    metrics: true
  },
  production: {
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 30000,
    dedupe: true,
    metrics: true
  },
  test: { retry: false, timeout: 5000, dedupe: false, metrics: false },
  serverless: {
    retry: { retries: 1, minDelay: 100, maxDelay: 1000 },
    timeout: 5000,
    dedupe: true,
    metrics: false
  },
  microservice: {
    retry: { retries: 2, minDelay: 200, maxDelay: 2000 },
    timeout: 10000,
    dedupe: true,
    metrics: true
  },
  apiGateway: {
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 10000,
    dedupe: true,
    metrics: true
  },
  cdn: {
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: true,
    metrics: false
  },
  webSocket: {
    retry: { retries: 1, minDelay: 100, maxDelay: 500 },
    timeout: 10000,
    dedupe: false,
    metrics: false
  },
  realTime: {
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: false,
    metrics: false
  },
  streaming: {
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 60000,
    dedupe: false,
    metrics: true
  },
  batch: {
    retry: { retries: 3, minDelay: 500, maxDelay: 5000 },
    timeout: 30000,
    dedupe: true,
    metrics: true
  }
};
