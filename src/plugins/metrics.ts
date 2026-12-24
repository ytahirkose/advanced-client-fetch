/**
 * Metrics plugin for Advanced Client Fetch
 */

import type { Metrics, Middleware } from "../core/index";
import { getRequestSize } from "../core/index";

export interface MetricsOptions {
  /** Callback for metrics data */
  onMetrics?: (data: Metrics) => void;
  /** Sampling rate (0-1) */
  sampling?: number;
  /** Metrics formatter */
  formatter?: (data: Metrics) => string;
  /** Enable metrics */
  enabled?: boolean;
}

export interface DetailedMetrics extends Metrics {
  /** Request headers */
  requestHeaders?: Record<string, string>;
  /** Response headers */
  responseHeaders?: Record<string, string>;
  /** User agent */
  userAgent?: string;
  /** Referer */
  referer?: string;
  /** Cache status */
  cacheStatus?: "hit" | "miss" | "stale";
  /** Retry count */
  retryCount?: number;
  /** Error details */
  errorDetails?: {
    name: string;
    message: string;
    stack?: string;
  };
}

/**
 * Create metrics middleware
 */
export function metrics(options: MetricsOptions = {}): Middleware {
  const {
    onMetrics,
    sampling = 1.0,
    formatter = (data: any) => JSON.stringify(data),
    enabled = true
  } = options as any;

  if (!enabled) {
    return async (_ctx: any, next: any) => next();
  }

  return async (ctx: any, next: any) => {
    const startTime = performance.now();

    // Skip if sampling
    if (Math.random() > sampling) {
      return next();
    }

    let error: Error | undefined;

    try {
      await next();
    } catch (err) {
      error = err as Error;
      throw err;
    } finally {
      const endTime = performance.now();
      const duration = endTime - startTime;

      const res = ctx.res ?? ctx.response;
      const contentLength = res?.headers?.get("content-length");
      let requestSize = ctx.meta.requestSize;
      if (requestSize === undefined) {
        try {
          requestSize = getRequestSize(ctx.req);
        } catch {
          requestSize = undefined;
        }
      }

      const metricsData: Metrics = {
        url: ctx.req.url,
        method: ctx.req.method,
        status: res?.status,
        startTime,
        endTime,
        duration,
        // Number of retries performed by the retry plugin (when metrics wraps it) or the
        // attempt index (when metrics runs inside it)
        retries: typeof ctx.retryCount === "number" ? ctx.retryCount : 0,
        requestSize,
        responseSize:
          ctx.meta.responseSize ?? (contentLength ? parseInt(contentLength, 10) : undefined),
        cacheHit: ctx.meta.cacheHit,
        error: error?.message
      };

      // A failing metrics sink must never turn a successful request into a failure
      try {
        if (onMetrics) {
          onMetrics(metricsData);
        } else {
          console.log(formatter(metricsData));
        }
      } catch {
        // ignore
      }
    }
  };
}

/**
 * Create metrics middleware with collector
 */
export function metricsWithCollector(
  collector: (data: Metrics) => void,
  options: Omit<MetricsOptions, "onMetrics"> = {}
): Middleware {
  return metrics({
    ...options,
    onMetrics: collector
  });
}

/**
 * Create metrics middleware with logging
 */
export function metricsWithLogging(
  options: Omit<MetricsOptions, "onMetrics" | "formatter"> = {}
): Middleware {
  return metrics({
    ...options,
    onMetrics: (data) => {
      console.log(
        `[Advanced Client Fetch Metrics] ${data.method} ${data.url} - ${data.status} (${data.duration?.toFixed(2)}ms)`
      );
    }
  });
}

/**
 * Create metrics middleware with JSON logging
 */
export function metricsWithJSONLogging(
  options: Omit<MetricsOptions, "onMetrics" | "formatter"> = {}
): Middleware {
  return metrics({
    ...options,
    formatter: (data) => JSON.stringify(data, null, 2)
  });
}

/**
 * Create metrics middleware with custom formatter
 */
export function metricsWithFormatter(
  formatter: (data: Metrics) => string,
  options: Omit<MetricsOptions, "formatter"> = {}
): Middleware {
  return metrics({
    ...options,
    formatter
  });
}

/**
 * Create metrics middleware with aggregation
 */
export function metricsWithAggregation(
  windowSize: number = 60000, // 1 minute
  options: Omit<MetricsOptions, "onMetrics"> = {}
): Middleware {
  const aggregatedMetrics = new Map<
    string,
    {
      count: number;
      totalDuration: number;
      errors: number;
      lastReset: number;
    }
  >();

  return metrics({
    ...options,
    onMetrics: (data) => {
      const now = Date.now();
      let pathname = data.url;
      try {
        pathname = new URL(data.url).pathname;
      } catch {
        // Keep raw url when unparseable
      }
      const key = `${data.method}:${pathname}`;

      if (aggregatedMetrics.size > 1000) {
        const oldest = aggregatedMetrics.keys().next().value;
        if (oldest !== undefined) aggregatedMetrics.delete(oldest);
      }

      let aggregated = aggregatedMetrics.get(key);
      if (!aggregated || now - aggregated.lastReset > windowSize) {
        aggregated = {
          count: 0,
          totalDuration: 0,
          errors: 0,
          lastReset: now
        };
      }

      aggregated.count++;
      aggregated.totalDuration += data.duration || 0;
      if (data.error) {
        aggregated.errors++;
      }

      aggregatedMetrics.set(key, aggregated);

      // Log aggregated metrics
      console.log(
        `[Advanced Client Fetch Aggregated] ${key}: ${aggregated.count} requests, avg ${(aggregated.totalDuration / aggregated.count).toFixed(2)}ms, ${aggregated.errors} errors`
      );
    }
  });
}

/**
 * Create metrics middleware with histogram
 */
export function metricsWithHistogram(
  buckets: number[] = [10, 50, 100, 500, 1000, 5000],
  options: Omit<MetricsOptions, "onMetrics"> = {}
): Middleware {
  const histogram = new Map<string, number[]>();

  return metrics({
    ...options,
    onMetrics: (data) => {
      let pathname = data.url;
      try {
        pathname = new URL(data.url).pathname;
      } catch {
        // Keep raw url when unparseable
      }
      const key = `${data.method}:${pathname}`;
      const duration = data.duration || 0;

      if (histogram.size > 1000 && !histogram.has(key)) {
        const oldest = histogram.keys().next().value;
        if (oldest !== undefined) histogram.delete(oldest);
      }

      const bucketCounts = histogram.get(key) || new Array(buckets.length + 1).fill(0);

      // Find appropriate bucket
      let bucketIndex = buckets.length; // +Inf bucket
      for (let i = 0; i < buckets.length; i++) {
        if (duration <= buckets[i]!) {
          bucketIndex = i;
          break;
        }
      }

      bucketCounts[bucketIndex]++;
      histogram.set(key, bucketCounts);

      // Log histogram
      console.log(
        `[Advanced Client Fetch Histogram] ${key}:`,
        bucketCounts
          .map((count, i) => {
            const bucket = i === buckets.length ? "+Inf" : buckets[i]!.toString();
            return `${bucket}: ${count}`;
          })
          .join(", ")
      );
    }
  });
}
