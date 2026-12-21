/**
 * Bun preset for Advanced Client Fetch
 * Optimized for Bun runtime
 */

import { createClient, VERSION, type Client, type ClientOptions, type Middleware } from '@advanced-client-fetch/core';
import {
  retry,
  timeout,
  dedupe,
  metrics,
  type RetryPluginOptions,
  type DedupePluginOptions,
  type MetricsOptions as MetricsPluginOptions
} from '@advanced-client-fetch/plugins';
import { toHeaderRecord } from './headers.js';

export interface BunPresetOptions extends Omit<ClientOptions, 'timeout'> {
  /** Enable retry middleware */
  retry?: boolean | RetryPluginOptions;
  /** Enable timeout middleware */
  timeout?: boolean | number;
  /** Enable deduplication middleware */
  dedupe?: boolean | DedupePluginOptions;
  /** Enable metrics middleware */
  metrics?: boolean | MetricsPluginOptions;
  /** Custom middleware */
  middleware?: Middleware[];
}

/**
 * Create Advanced Client Fetch client optimized for Bun
 */
export function createBunClient(options: BunPresetOptions = {}): Client {
  const {
    retry: retryOptions = true,
    timeout: timeoutOptions = 30000,
    dedupe: dedupeOptions = true,
    metrics: metricsOptions = false,
    middleware = [],
    ...clientOptions
  } = options;

  // Set default headers
  const defaultHeaders = {
    'User-Agent': `advanced-client-fetch-bun/${VERSION}`,
    ...toHeaderRecord((clientOptions as any).headers),
  };

  const bunMiddleware: Middleware[] = [];

  // Add retry middleware
  if (retryOptions) {
    const retryConfig = typeof retryOptions === 'boolean' 
      ? { retries: 3, minDelay: 100, maxDelay: 2000, jitter: true }
      : retryOptions;
    bunMiddleware.push(retry(retryConfig));
  }

  // Add timeout middleware
  if (timeoutOptions) {
    const timeoutConfig = typeof timeoutOptions === 'number'
      ? { timeout: timeoutOptions }
      : { timeout: 30000 };
    bunMiddleware.push(timeout(timeoutConfig));
  }

  // Add deduplication middleware
  if (dedupeOptions) {
    const dedupeConfig = typeof dedupeOptions === 'boolean'
      ? {}
      : dedupeOptions;
    bunMiddleware.push(dedupe(dedupeConfig));
  }

  // Add metrics middleware
  if (metricsOptions) {
    const metricsConfig = typeof metricsOptions === 'boolean'
      ? { enabled: true }
      : metricsOptions;
    bunMiddleware.push(metrics(metricsConfig));
  }

  // Add custom middleware
  bunMiddleware.push(...middleware);

  return createClient({
    ...clientOptions,
    headers: defaultHeaders,
    // Caller `plugins` run after the preset middleware (they used to be dropped silently)
    plugins: [...bunMiddleware, ...(clientOptions.plugins ?? [])],
  });
}

/**
 * Create minimal Bun client
 */
export function createMinimalBunClient(baseURL?: string, options: BunPresetOptions = {}): Client {
  return createBunClient({
    baseURL,
    retry: false,
    timeout: false,
    dedupe: false,
    metrics: false,
    ...options,
  } as any);
}

/**
 * Create full Bun client with all features
 */
export function createFullBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    retry: true,
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create Bun Edge client
 */
export function createBunEdgeClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-bun/edge/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Bun CLI client
 */
export function createBunCLIClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-bun/cli/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Bun Fresh client
 */
export function createBunFreshClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-bun/fresh/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Bun Hono client
 */
export function createBunHonoClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-bun/hono/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Bun Elysia client
 */
export function createBunElysiaClient(options: BunPresetOptions = {}): Client {
  return createBunClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-bun/elysia/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Bun client with retry only
 */
export function createBunClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<BunPresetOptions, 'retry'> = {}
): Client {
  return createBunClient({
    ...clientOptions,
    retry: retryOptions,
    timeout: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create Bun client with timeout only
 */
export function createBunClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<BunPresetOptions, 'timeout'> = {}
): Client {
  return createBunClient({
    ...clientOptions,
    timeout: timeoutMs,
    retry: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create Bun client with deduplication only
 */
export function createBunClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<BunPresetOptions, 'dedupe'> = {}
): Client {
  return createBunClient({
    ...clientOptions,
    dedupe: dedupeOptions,
    retry: false,
    timeout: false,
    metrics: false,
  });
}

/**
 * Create Bun client with metrics only
 */
export function createBunClientWithMetrics(
  metricsOptions: MetricsPluginOptions = {},
  clientOptions: Omit<BunPresetOptions, 'metrics'> = {}
): Client {
  return createBunClient({
    ...clientOptions,
    metrics: metricsOptions,
    retry: false,
    timeout: false,
    dedupe: false,
  });
}

/**
 * Create development Bun client
 */
export function createDevelopmentBunClient(
  options: Omit<BunPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBunClient({
    retry: {
      retries: 2,
      minDelay: 50,
      maxDelay: 1000,
      jitter: true,
    },
    timeout: 10000,
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
  });
}

/**
 * Create production Bun client
 */
export function createProductionBunClient(
  options: Omit<BunPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBunClient({
    retry: {
      retries: 3,
      minDelay: 100,
      maxDelay: 2000,
      jitter: true,
    },
    timeout: 30000,
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
  });
}

/**
 * Create test Bun client
 */
export function createTestBunClient(
  options: Omit<BunPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBunClient({
    retry: false,
    timeout: 5000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create serverless Bun client
 */
export function createServerlessBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 1000 },
    timeout: 5000,
    dedupe: true,
    metrics: false,
    ...options,
  });
}

/**
 * Create microservice Bun client
 */
export function createMicroserviceBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 2, minDelay: 200, maxDelay: 2000 },
    timeout: 10000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create API Gateway Bun client
 */
export function createAPIGatewayBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 10000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create CDN Bun client
 */
export function createCDNBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: true,
    metrics: false,
    ...options,
  });
}

/**
 * Create WebSocket Bun client
 */
export function createWebSocketBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 500 },
    timeout: 10000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create real-time Bun client
 */
export function createRealTimeBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create streaming Bun client
 */
export function createStreamingBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 60000,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create batch processing Bun client
 */
export function createBatchBunClient(
  options: BunPresetOptions = {}
): Client {
  return createBunClient({
    retry: { retries: 3, minDelay: 500, maxDelay: 5000 },
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Default Bun client instance
 */
export const bunClient = createBunClient();

/**
 * Export for convenience
 */