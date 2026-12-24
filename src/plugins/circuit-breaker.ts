/**
 * Circuit breaker plugin for Advanced Client Fetch
 */

import type { Middleware } from "../core/index";
import { BaseAbortError, CircuitBreakerError } from "../core/index";

export interface CircuitBreakerEntry {
  state: "closed" | "open" | "half-open";
  failureTimestamps: number[];
  lastFailureTime: number;
  nextAttemptTime: number;
  halfOpenAttempts: number;
}

export interface CircuitBreakerPluginOptions {
  /** Number of failures before opening circuit */
  failureThreshold: number;
  /** Time window for counting failures (ms) */
  window: number;
  /** Time to wait before trying again (ms) */
  resetTimeout: number;
  /**
   * Key generator for circuit breaking. Default (since 1.8.0): the request origin
   * (`https://api.example.com`), i.e. one circuit per upstream service. Use
   * `keyGenerator: (req) => req.url` for the previous per-URL behaviour.
   */
  keyGenerator?: (req: Request) => string;
  /** Maximum number of tracked circuits; healthy (closed, failure-free) circuits are dropped first (default: 1000) */
  maxEntries?: number;
  /** Callback when circuit state changes */
  onStateChange?: (key: string, state: "closed" | "open" | "half-open") => void;
  /** Predicate to determine if an HTTP response counts as a failure (default: res.status >= 500) */
  isFailure?: (response: Response) => boolean;
  /** Maximum probe attempts allowed in half-open state (default: 1) */
  halfOpenMaxAttempts?: number;
  /** Optional custom storage map for circuit breaker state */
  storage?: Map<string, CircuitBreakerEntry>;
  /** Enable circuit breaker */
  enabled?: boolean;
}

/** The caller cancelled the request (`signal`), as opposed to a timeout or an upstream failure. */
function isCallerAbort(error: any, signal: AbortSignal | undefined): boolean {
  const isTimeout = (e: any): boolean => e?.name === "TimeoutError" || e?.reason === "timeout";
  if (isTimeout(error) || (signal?.aborted && isTimeout(signal.reason))) return false;
  return (
    error?.name === "AbortError" ||
    BaseAbortError.isAbortError(error) ||
    (signal?.aborted === true && error === signal.reason)
  );
}

const defaultIsFailure = (response: Response): boolean => response.status >= 500;

function defaultCircuitKey(req: Request): string {
  try {
    return new URL(req.url).origin;
  } catch {
    return req.url;
  }
}

/**
 * Create circuit breaker middleware
 */
export function circuitBreaker(options: CircuitBreakerPluginOptions): Middleware {
  const {
    failureThreshold,
    window,
    resetTimeout,
    keyGenerator = defaultCircuitKey,
    maxEntries = 1000,
    onStateChange,
    isFailure = defaultIsFailure,
    halfOpenMaxAttempts = 1,
    storage: customStorage,
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const storage = customStorage ?? new Map<string, CircuitBreakerEntry>();
  const maxHalfOpenAttempts = Math.max(1, halfOpenMaxAttempts);

  const remember = (key: string, info: CircuitBreakerEntry): void => {
    if (!storage.has(key) && storage.size >= maxEntries) {
      // Evict healthy circuits first, then the oldest entry
      for (const [k, v] of storage) {
        if (v.state === "closed") {
          storage.delete(k);
          break;
        }
      }
      if (storage.size >= maxEntries) {
        const oldest = storage.keys().next().value;
        if (oldest !== undefined) storage.delete(oldest);
      }
    }
    storage.set(key, info);
  };

  const recordFailure = (
    info: CircuitBreakerEntry,
    key: string,
    failureTime: number,
    isProbe: boolean
  ): void => {
    // Concurrent requests that started while no circuit was stored each built their own entry:
    // always count failures on the stored one, otherwise a burst never reaches the threshold.
    const stored = storage.get(key);
    if (stored && stored !== info) info = stored;
    info.lastFailureTime = failureTime;
    info.failureTimestamps = info.failureTimestamps.filter((t) => failureTime - t <= window);
    info.failureTimestamps.push(failureTime);

    if (info.state === "open") {
      // A request admitted before the circuit opened finished late: just record it
      storage.set(key, info);
      return;
    }

    if (info.state === "half-open") {
      if (!isProbe) {
        storage.set(key, info);
        return;
      }
      info.state = "open";
      info.nextAttemptTime = failureTime + resetTimeout;
      info.halfOpenAttempts = 0;
      storage.set(key, info);
      onStateChange?.(key, "open");
      return;
    }

    if (info.failureTimestamps.length >= failureThreshold) {
      info.state = "open";
      info.nextAttemptTime = failureTime + resetTimeout;
      info.halfOpenAttempts = 0;
      remember(key, info);
      onStateChange?.(key, "open");
    } else {
      remember(key, info);
    }
  };

  return async (ctx, next) => {
    const key = keyGenerator(ctx.req);
    const now = Date.now();

    let info = storage.get(key);
    if (!info) {
      info = {
        state: "closed",
        failureTimestamps: [],
        lastFailureTime: 0,
        nextAttemptTime: 0,
        halfOpenAttempts: 0
      };
    }

    let isProbe = false;
    if (info.state === "open") {
      if (now < info.nextAttemptTime) {
        throw new CircuitBreakerError(
          "Circuit breaker is open",
          "open",
          info.failureTimestamps.length,
          info.nextAttemptTime
        );
      }
      info.state = "half-open";
      info.halfOpenAttempts = 1;
      storage.set(key, info);
      onStateChange?.(key, "half-open");
      isProbe = true;
    } else if (info.state === "half-open") {
      if (info.halfOpenAttempts >= maxHalfOpenAttempts) {
        throw new CircuitBreakerError(
          "Circuit breaker is open",
          "half-open",
          info.failureTimestamps.length,
          info.nextAttemptTime
        );
      }
      info.halfOpenAttempts++;
      storage.set(key, info);
      isProbe = true;
    }

    try {
      await next();

      const res = ctx.res ?? ctx.response;
      if (res && isFailure(res)) {
        recordFailure(info, key, Date.now(), isProbe);
        return;
      }

      if (info.state === "half-open" && isProbe) {
        info.state = "closed";
        info.failureTimestamps = [];
        info.halfOpenAttempts = 0;
        // Healthy again: nothing worth remembering
        storage.delete(key);
        onStateChange?.(key, "closed");
      } else if (info.state === "closed" && storage.get(key) === info) {
        const cutoff = Date.now() - window;
        info.failureTimestamps = info.failureTimestamps.filter((t) => t >= cutoff);
        if (info.failureTimestamps.length === 0) storage.delete(key);
      }
    } catch (error) {
      if (isCallerAbort(error, ctx.signal)) {
        // Says nothing about the upstream: free the probe slot so that the next request can probe
        const stored = storage.get(key);
        if (isProbe && stored?.state === "half-open") {
          stored.halfOpenAttempts = Math.max(0, stored.halfOpenAttempts - 1);
          storage.set(key, stored);
        }
      } else {
        recordFailure(info, key, Date.now(), isProbe);
      }
      throw error;
    }
  };
}
