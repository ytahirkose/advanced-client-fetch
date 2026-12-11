/**
 * Circuit breaker plugin for Advanced Client Fetch
 */

import { CircuitBreakerError, type Middleware } from '@advanced-client-fetch/core';

export interface CircuitBreakerEntry {
  state: 'closed' | 'open' | 'half-open';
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
  /** Key generator for circuit breaking */
  keyGenerator?: (req: Request) => string;
  /** Callback when circuit state changes */
  onStateChange?: (key: string, state: 'closed' | 'open' | 'half-open') => void;
  /** Predicate to determine if an HTTP response counts as a failure (default: res.status >= 500) */
  isFailure?: (response: Response) => boolean;
  /** Maximum probe attempts allowed in half-open state (default: 1) */
  halfOpenMaxAttempts?: number;
  /** Optional custom storage map for circuit breaker state */
  storage?: Map<string, CircuitBreakerEntry>;
  /** Enable circuit breaker */
  enabled?: boolean;
}

const defaultIsFailure = (response: Response): boolean => response.status >= 500;

/**
 * Create circuit breaker middleware
 */
export function circuitBreaker(options: CircuitBreakerPluginOptions): Middleware {
  const {
    failureThreshold,
    window,
    resetTimeout,
    keyGenerator = (req: Request) => req.url,
    onStateChange,
    isFailure = defaultIsFailure,
    halfOpenMaxAttempts = 1,
    storage: customStorage,
    enabled = true,
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const storage = customStorage ?? new Map<string, CircuitBreakerEntry>();
  const maxHalfOpenAttempts = Math.max(1, halfOpenMaxAttempts);

  const recordFailure = (info: CircuitBreakerEntry, key: string, failureTime: number): void => {
    info.lastFailureTime = failureTime;
    info.failureTimestamps = info.failureTimestamps.filter((t) => failureTime - t <= window);
    info.failureTimestamps.push(failureTime);

    if (info.state === 'half-open') {
      info.state = 'open';
      info.nextAttemptTime = failureTime + resetTimeout;
      info.halfOpenAttempts = 0;
      storage.set(key, info);
      onStateChange?.(key, 'open');
      return;
    }

    if (info.failureTimestamps.length >= failureThreshold) {
      info.state = 'open';
      info.nextAttemptTime = failureTime + resetTimeout;
      info.halfOpenAttempts = 0;
      storage.set(key, info);
      onStateChange?.(key, 'open');
    } else {
      storage.set(key, info);
    }
  };

  return async (ctx, next) => {
    const key = keyGenerator(ctx.req);
    const now = Date.now();

    let info = storage.get(key);
    if (!info) {
      info = {
        state: 'closed',
        failureTimestamps: [],
        lastFailureTime: 0,
        nextAttemptTime: 0,
        halfOpenAttempts: 0
      };
    }

    if (info.state === 'open') {
      if (now < info.nextAttemptTime) {
        throw new CircuitBreakerError(
          'Circuit breaker is open',
          'open',
          info.failureTimestamps.length,
          info.nextAttemptTime
        );
      }
      info.state = 'half-open';
      info.halfOpenAttempts = 1;
      storage.set(key, info);
      onStateChange?.(key, 'half-open');
    } else if (info.state === 'half-open') {
      if (info.halfOpenAttempts >= maxHalfOpenAttempts) {
        throw new CircuitBreakerError(
          'Circuit breaker is open',
          'half-open',
          info.failureTimestamps.length,
          info.nextAttemptTime
        );
      }
      info.halfOpenAttempts++;
      storage.set(key, info);
    }

    try {
      await next();

      const res = ctx.res ?? ctx.response;
      if (res && isFailure(res)) {
        recordFailure(info, key, Date.now());
        return;
      }

      if (info.state === 'half-open') {
        info.state = 'closed';
        info.failureTimestamps = [];
        info.halfOpenAttempts = 0;
        storage.set(key, info);
        onStateChange?.(key, 'closed');
      }
    } catch (error) {
      recordFailure(info, key, Date.now());
      throw error;
    }
  };
}