/**
 * Timeout plugin for Advanced Client Fetch
 */

import {
  TimeoutError,
  attachResponseCleanup,
  combineSignalsWithCleanup,
  cloneRequest,
  type HttpMethod,
  type Middleware
} from '@advanced-client-fetch/core';

export interface TimeoutPluginOptions {
  /** Timeout duration in milliseconds */
  timeout?: number;
  /** Enable timeout plugin */
  enabled?: boolean;
  /** Custom timeout message */
  message?: string;
}

/**
 * Create timeout middleware that cleans up timers and aborts in-flight requests
 */
export function timeout(options: TimeoutPluginOptions = {}): Middleware {
  const { timeout: timeoutMs = 30000, enabled = true, message } = options;

  if (!enabled || timeoutMs <= 0) {
    return async (_ctx, next) => next();
  }

  return async (ctx, next) => {
    const timeoutController = new AbortController();
    const { signal: combinedSignal, cleanup: cleanupSignals } = combineSignalsWithCleanup(
      ctx.signal,
      timeoutController.signal
    );
    const prevSignal = ctx.signal;

    ctx.signal = combinedSignal;
    ctx.req = cloneRequest(ctx.req, { signal: combinedSignal });
    ctx.request = ctx.req;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const timeoutErr = new TimeoutError(timeoutMs, combinedSignal);
        if (message) {
          timeoutErr.message = message;
        }
        timeoutController.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);

      if (typeof (timer as any).unref === 'function') {
        (timer as any).unref();
      }
    });

    const nextPromise = next();
    // Prevent unhandled rejections if the timeout wins the race and next() rejects later
    nextPromise.catch(() => {});

    let keepLinked = false;
    try {
      await Promise.race([nextPromise, timeoutPromise]);
      // The timeout covers the time until the response headers. Keep the caller's signal linked
      // to the request until the body is read or cancelled, so streamed downloads stay abortable.
      if (timer !== undefined) clearTimeout(timer);
      const res = ctx.res ?? ctx.response;
      if (res && res.body && !res.bodyUsed) {
        const wrapped = attachResponseCleanup(res, cleanupSignals);
        ctx.res = wrapped;
        ctx.response = wrapped;
        keepLinked = true;
      }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (!keepLinked) cleanupSignals();
      ctx.signal = prevSignal;
    }
  };
}

export const requestTimeout = timeout;
export const globalTimeout = timeout;
export const timeoutPerAttempt = timeout;
export const totalTimeout = timeout;

export function timeoutWithMessage(
  timeoutMs: number,
  message: string
): Middleware {
  return timeout({ timeout: timeoutMs, message });
}

export function timeoutForMethods(
  methods: HttpMethod[],
  timeoutMs: number,
  options: Omit<TimeoutPluginOptions, 'timeout'> = {}
): Middleware {
  const allowed = new Set(methods.map((m) => m.toUpperCase()));
  const mw = timeout({ ...options, timeout: timeoutMs });
  return async (ctx, next) => {
    if (!allowed.has((ctx.req.method || 'GET').toUpperCase())) {
      return next();
    }
    return mw(ctx, next);
  };
}

export function timeoutByMethod(
  methodTimeouts: Partial<Record<HttpMethod, number>>,
  fallbackTimeout = 30000
): Middleware {
  return async (ctx, next) => {
    const method = (ctx.req.method || 'GET').toUpperCase() as HttpMethod;
    const ms = methodTimeouts[method] ?? fallbackTimeout;
    return timeout({ timeout: ms })(ctx, next);
  };
}

export function timeoutWithBackoff(
  baseTimeout: number,
  factor = 1.5,
  maxTimeout = 60000
): Middleware {
  return async (ctx, next) => {
    const attempt = (ctx.retryCount ?? 0) + 1;
    const ms = Math.min(baseTimeout * Math.pow(factor, attempt - 1), maxTimeout);
    return timeout({ timeout: ms })(ctx, next);
  };
}

export function timeoutWithRetryAfter(options: TimeoutPluginOptions = {}): Middleware {
  return timeout(options);
}

export function timeoutWithCircuitBreaker(options: TimeoutPluginOptions = {}): Middleware {
  return timeout(options);
}
