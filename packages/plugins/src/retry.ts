/**
 * Retry plugin for Advanced Client Fetch
 */

import {
  isAbortError,
  parseRetryAfter,
  sleep,
  type Middleware,
  type RetryOptions,
  type HttpMethod
} from '@advanced-client-fetch/core';

export interface RetryPluginOptions extends RetryOptions {
  /** Enable retry plugin */
  enabled?: boolean;
  /** HTTP status codes that trigger a retry */
  retryStatusCodes?: number[];
  /** Whether to honor the Retry-After response header (default: true) */
  respectRetryAfter?: boolean;
}

const DEFAULT_RETRY_STATUS_CODES = [408, 429, 500, 502, 503, 504];

const DEFAULT_OPTIONS = {
  enabled: true,
  retries: 3,
  methods: ['GET', 'HEAD', 'OPTIONS'] as HttpMethod[],
  minDelay: 100,
  maxDelay: 2000,
  factor: 2,
  jitter: true,
  respectRetryAfter: true,
  retryStatusCodes: DEFAULT_RETRY_STATUS_CODES,
  retryOn: (error: any) =>
    error?.code === 'NETWORK_ERROR' ||
    (typeof error?.status === 'number' && error.status >= 500),
  onRetry: () => {}
};

function computeDelay(
  attempt: number,
  config: typeof DEFAULT_OPTIONS,
  response?: Response
): number {
  if (config.respectRetryAfter && response) {
    const header = response.headers.get('retry-after');
    if (header) {
      const parsed = parseRetryAfter(header);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.min(parsed, config.maxDelay);
      }
    }
  }

  const baseDelay = config.minDelay * Math.pow(config.factor, attempt - 1);
  const jitter = config.jitter ? Math.random() * 0.1 * baseDelay : 0;
  return Math.min(baseDelay + jitter, config.maxDelay);
}

/**
 * Create retry middleware
 */
export function retry(options: RetryPluginOptions = {}): Middleware {
  const config = { ...DEFAULT_OPTIONS, ...options } as typeof DEFAULT_OPTIONS &
    RetryPluginOptions;

  if (!config.enabled) {
    return async (_ctx, next) => next();
  }

  return async (ctx, next) => {
    const method = (ctx.req.method || 'GET').toUpperCase() as HttpMethod;
    if (!config.methods.includes(method)) {
      return next();
    }

    const maxAttempts = config.retries + 1;
    let attempt = 0;

    while (attempt < maxAttempts) {
      if (ctx.signal?.aborted) {
        throw ctx.signal.reason instanceof Error
          ? ctx.signal.reason
          : new Error('Request aborted');
      }

      attempt++;
      ctx.retryCount = attempt - 1;

      try {
        ctx.res = undefined;
        ctx.response = undefined;
        await next();

        const res = (ctx.res ?? ctx.response) as Response | undefined;
        if (
          res &&
          config.retryStatusCodes.includes(res.status) &&
          attempt < maxAttempts
        ) {
          const delay = computeDelay(attempt, config, res);
          config.onRetry({
            attempt,
            delay,
            error: new Error(`HTTP ${res.status}`),
            totalAttempts: maxAttempts
          } as any);
          await sleep(delay, ctx.signal);
          continue;
        }

        return;
      } catch (error) {
        if (isAbortError(error) || ctx.signal?.aborted) {
          throw error;
        }

        if (!config.retryOn(error as Error) || attempt >= maxAttempts) {
          throw error;
        }

        const delay = computeDelay(attempt, config);
        config.onRetry({
          attempt,
          delay,
          error: error as Error,
          totalAttempts: maxAttempts
        } as any);

        await sleep(delay, ctx.signal);
      }
    }
  };
}

export const createRetryMiddleware = retry;

export function retryIdempotent(options: Omit<RetryPluginOptions, 'methods'> = {}): Middleware {
  return retry({
    ...options,
    methods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']
  });
}

export function retryAll(options: Omit<RetryPluginOptions, 'methods'> = {}): Middleware {
  return retry({
    ...options,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
  });
}

export function retryAggressive(
  options: Omit<RetryPluginOptions, 'retries' | 'maxDelay'> = {}
): Middleware {
  return retry({
    ...options,
    retries: 5,
    maxDelay: 10000
  });
}

export function retryConservative(
  options: Omit<RetryPluginOptions, 'retries' | 'maxDelay'> = {}
): Middleware {
  return retry({
    ...options,
    retries: 1,
    maxDelay: 1000
  });
}
