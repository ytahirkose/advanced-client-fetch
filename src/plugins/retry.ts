/**
 * Retry plugin for Advanced Client Fetch
 */

import type { Context, HttpMethod, Middleware, RetryOptions } from "../core/index";
import {
  attachResponseCleanup,
  calculateBackoffDelay,
  createAttemptSignal,
  getRegisteredRequestBody,
  isAbortError,
  isTimeoutError,
  parseRetryAfter,
  registerRequestBody,
  sleep,
  TimeoutError
} from "../core/index";
import { isStreamedExchange } from "./timeout";

export interface RetryPluginOptions extends RetryOptions {
  /** Enable retry plugin */
  enabled?: boolean;
  /** HTTP status codes that trigger a retry */
  retryStatusCodes?: number[];
  /** Whether to honor the Retry-After response header (default: true) */
  respectRetryAfter?: boolean;
  /**
   * What to do when `Retry-After` asks for a longer wait than `retryAfterCap` (default `maxDelay`):
   * - `'cap'` (default): wait `retryAfterCap` and retry anyway (may hit the limit again)
   * - `'stop'`: do not retry; return the 429/503 response (or error) to the caller right away,
   *   as ky and got do. Recommended for rate-limited APIs.
   */
  retryAfterExceedsCap?: "cap" | "stop";
}

const DEFAULT_RETRY_STATUS_CODES = [408, 429, 500, 502, 503, 504];

const DEFAULT_OPTIONS = {
  enabled: true,
  retries: 3,
  methods: ["GET", "HEAD", "OPTIONS"] as HttpMethod[],
  minDelay: 100,
  maxDelay: 2000,
  factor: 2,
  jitter: true,
  respectRetryAfter: true,
  retryAfterExceedsCap: "cap" as "cap" | "stop",
  retryAfterCap: undefined as number | undefined,
  timeoutPerAttempt: undefined as number | undefined,
  totalTimeout: undefined as number | undefined,
  retryStatusCodes: DEFAULT_RETRY_STATUS_CODES,
  retryOn: (error: any) =>
    error?.code === "NETWORK_ERROR" ||
    isTimeoutError(error) ||
    (typeof error?.status === "number" && error.status >= 500),
  onRetry: (() => {}) as NonNullable<RetryOptions["onRetry"]>
};

type ResolvedRetryConfig = typeof DEFAULT_OPTIONS & RetryPluginOptions;

/**
 * Compute the delay before the next attempt.
 * Uses the core `calculateBackoffDelay` (exponential backoff, full jitter when `jitter` is on).
 * A `Retry-After` header is honoured up to `retryAfterCap` (default: `maxDelay`).
 */
function computeDelay(attempt: number, config: ResolvedRetryConfig, response?: Response): number {
  if (config.respectRetryAfter && response) {
    const header = response.headers.get("retry-after");
    if (header) {
      const parsed = parseRetryAfter(header);
      if (Number.isFinite(parsed) && parsed >= 0) {
        const cap = config.retryAfterCap ?? config.maxDelay;
        if (parsed > cap && config.retryAfterExceedsCap === "stop") return Infinity;
        return Math.min(parsed, cap);
      }
    }
  }

  return calculateBackoffDelay(
    attempt,
    config.minDelay,
    config.maxDelay,
    config.factor,
    config.jitter
  );
}

/** `{ retries: undefined }` means "not set": it must not replace the default. */
function definedOnly<T extends object>(options: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

function resolvePerRequestConfig(
  ctx: Context,
  base: ResolvedRetryConfig
): ResolvedRetryConfig | false {
  const override = ctx.meta?.retry;
  if (override === false) return false;
  if (override && typeof override === "object") {
    return { ...base, ...definedOnly(override) } as ResolvedRetryConfig;
  }
  return base;
}

/**
 * Create retry middleware.
 *
 * Every attempt sends a fresh clone of the original request, so requests with bodies (e.g. POST
 * via `retryAll`) can be replayed. Per-request overrides are read from `ctx.meta.retry`
 * (`RequestOptions.retry`): `false` disables retries, an object overrides options.
 */
export function retry(options: RetryPluginOptions = {}): Middleware {
  const baseConfig = { ...DEFAULT_OPTIONS, ...definedOnly(options) } as ResolvedRetryConfig;

  if (!baseConfig.enabled) {
    return async (_ctx, next) => next();
  }

  return async (ctx, next) => {
    const config = resolvePerRequestConfig(ctx, baseConfig);
    if (!config || config.enabled === false) {
      return next();
    }

    const method = (ctx.req.method || "GET").toUpperCase() as HttpMethod;
    if (!config.methods.some((m) => m.toUpperCase() === method)) {
      return next();
    }

    const maxAttempts = Math.max(0, config.retries) + 1;
    const template = ctx.req;
    const templateBody = getRegisteredRequestBody(template);
    const outerSignal = ctx.signal;
    const deadline =
      config.totalTimeout && config.totalTimeout > 0 ? Date.now() + config.totalTimeout : undefined;
    let attempt = 0;

    const remainingTime = () => (deadline === undefined ? Infinity : deadline - Date.now());

    try {
      while (attempt < maxAttempts) {
        if (outerSignal?.aborted) {
          throw outerSignal.reason instanceof Error
            ? outerSignal.reason
            : new Error("Request aborted");
        }

        attempt++;
        ctx.retryCount = attempt - 1;

        // Fresh request for every attempt: a request body can only be read once.
        const attemptReq = template.clone();
        if (templateBody !== undefined) registerRequestBody(attemptReq, templateBody);

        const perAttemptMs = Math.min(
          config.timeoutPerAttempt && config.timeoutPerAttempt > 0
            ? config.timeoutPerAttempt
            : Infinity,
          remainingTime()
        );
        let attemptSignal: ReturnType<typeof createAttemptSignal> | undefined;
        let keepLinked = false;
        if (Number.isFinite(perAttemptMs)) {
          if (perAttemptMs <= 0) {
            throw new TimeoutError(config.totalTimeout ?? 0, outerSignal);
          }
          attemptSignal = createAttemptSignal(outerSignal, perAttemptMs);
          ctx.signal = attemptSignal;
          ctx.req = new Request(attemptReq, { signal: attemptSignal });
          if (templateBody !== undefined) registerRequestBody(ctx.req, templateBody);
        } else {
          ctx.req = attemptReq;
        }
        ctx.request = ctx.req;

        try {
          ctx.res = undefined;
          ctx.response = undefined;
          try {
            await next();
          } catch (error) {
            // Attempt-level timeout (outer signal still alive) -> typed, retryable TimeoutError
            if (attemptSignal?.aborted && !outerSignal?.aborted) {
              throw new TimeoutError(perAttemptMs, attemptSignal);
            }
            throw error;
          }

          const res = (ctx.res ?? ctx.response) as Response | undefined;
          if (res && config.retryStatusCodes.includes(res.status) && attempt < maxAttempts) {
            const delay = computeDelay(attempt, config, res);
            if (delay < remainingTime()) {
              config.onRetry({
                attempt,
                delay,
                response: res,
                error: new Error(`HTTP ${res.status}`),
                totalAttempts: maxAttempts
              });
              // Do not await: cancelling one branch of a tee'd body (e.g. a clone handed out by
              // another plugin) only settles once every branch is cancelled.
              res.body?.cancel().catch(() => {});
              await sleep(delay, outerSignal);
              continue;
            }
          }

          if (attemptSignal && res?.body && !res.bodyUsed) {
            // `timeoutPerAttempt` ends with the headers (the body is read after retry() returned, so
            // it can no longer be retried). For buffered responses the remaining `totalTimeout` also
            // bounds reading the body (a stalled body would otherwise hang forever); streamed/raw
            // responses stay open. Either way the caller's signal stays linked until the body ends.
            attemptSignal.clearTimer();
            if (deadline !== undefined && !isStreamedExchange(ctx, res)) {
              attemptSignal.rearm(
                Math.max(0, deadline - Date.now()),
                new TimeoutError(config.totalTimeout ?? 0, attemptSignal)
              );
            }
            const linked = attemptSignal;
            const wrapped = attachResponseCleanup(res, () => linked.cleanup());
            ctx.res = wrapped;
            ctx.response = wrapped;
            keepLinked = true;
          }
          return;
        } catch (error) {
          if (outerSignal?.aborted || (isAbortError(error) && !isTimeoutError(error))) {
            throw error;
          }

          if (!config.retryOn(error as Error) || attempt >= maxAttempts) {
            throw error;
          }

          const delay = computeDelay(attempt, config);
          if (delay >= remainingTime()) {
            throw error;
          }
          config.onRetry({
            attempt,
            delay,
            error: error as Error,
            totalAttempts: maxAttempts
          });

          await sleep(delay, outerSignal);
        } finally {
          if (!keepLinked) attemptSignal?.cleanup();
          ctx.signal = outerSignal;
        }
      }
    } finally {
      if (template.body && !template.bodyUsed) {
        template.body.cancel().catch(() => {});
      }
    }
  };
}

export const createRetryMiddleware: (options?: RetryPluginOptions) => Middleware = retry;

export function retryIdempotent(options: Omit<RetryPluginOptions, "methods"> = {}): Middleware {
  return retry({
    ...options,
    methods: ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]
  });
}

export function retryAll(options: Omit<RetryPluginOptions, "methods"> = {}): Middleware {
  return retry({
    ...options,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
  });
}

export function retryAggressive(
  options: Omit<RetryPluginOptions, "retries" | "maxDelay"> = {}
): Middleware {
  return retry({
    ...options,
    retries: 5,
    maxDelay: 10000
  });
}

export function retryConservative(
  options: Omit<RetryPluginOptions, "retries" | "maxDelay"> = {}
): Middleware {
  return retry({
    ...options,
    retries: 1,
    maxDelay: 1000
  });
}
