/**
 * Deno preset for Advanced Client Fetch
 * Optimized for Deno runtime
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

export interface DenoPresetOptions extends Omit<ClientOptions, 'timeout'> {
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
 * Create Advanced Client Fetch client optimized for Deno
 */
export function createDenoClient(options: DenoPresetOptions = {}): Client {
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
    'User-Agent': `advanced-client-fetch-deno/${VERSION}`,
    ...toHeaderRecord((clientOptions as any).headers),
  };

  const denoMiddleware: Middleware[] = [];

  // Add retry middleware
  if (retryOptions) {
    const retryConfig = typeof retryOptions === 'boolean' 
      ? { retries: 3, minDelay: 100, maxDelay: 2000, jitter: true }
      : retryOptions;
    denoMiddleware.push(retry(retryConfig));
  }

  // Add timeout middleware
  if (timeoutOptions) {
    const timeoutConfig = typeof timeoutOptions === 'number'
      ? { timeout: timeoutOptions }
      : { timeout: 30000 };
    denoMiddleware.push(timeout(timeoutConfig));
  }

  // Add deduplication middleware
  if (dedupeOptions) {
    const dedupeConfig = typeof dedupeOptions === 'boolean'
      ? {}
      : dedupeOptions;
    denoMiddleware.push(dedupe(dedupeConfig));
  }

  // Add metrics middleware
  if (metricsOptions) {
    const metricsConfig = typeof metricsOptions === 'boolean'
      ? { enabled: true }
      : metricsOptions;
    denoMiddleware.push(metrics(metricsConfig));
  }

  // Add custom middleware
  denoMiddleware.push(...middleware);

  return createClient({
    ...clientOptions,
    headers: defaultHeaders,
    // Caller `plugins` run after the preset middleware (they used to be dropped silently)
    plugins: [...denoMiddleware, ...(clientOptions.plugins ?? [])],
  });
}

/**
 * Create minimal Deno client
 */
export function createMinimalDenoClient(baseURL?: string, options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    baseURL,
    retry: false,
    timeout: false,
    dedupe: false,
    metrics: false,
    ...options,
  } as any);
}

/**
 * Create full Deno client with all features
 */
export function createFullDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    retry: true,
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create Deno Deploy client
 */
export function createDenoDeployClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-deno/deploy/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Deno CLI client
 */
export function createDenoCLIClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-deno/cli/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Deno Fresh client
 */
export function createDenoFreshClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-deno/fresh/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Deno Oak client
 */
export function createDenoOakClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-deno/oak/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Deno Hono client
 */
export function createDenoHonoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-deno/hono/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create Deno client with retry only
 */
export function createDenoClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<DenoPresetOptions, 'retry'> = {}
): Client {
  return createDenoClient({
    ...clientOptions,
    retry: retryOptions,
    timeout: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create Deno client with timeout only
 */
export function createDenoClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<DenoPresetOptions, 'timeout'> = {}
): Client {
  return createDenoClient({
    ...clientOptions,
    timeout: timeoutMs,
    retry: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create Deno client with deduplication only
 */
export function createDenoClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<DenoPresetOptions, 'dedupe'> = {}
): Client {
  return createDenoClient({
    ...clientOptions,
    dedupe: dedupeOptions,
    retry: false,
    timeout: false,
    metrics: false,
  });
}

/**
 * Create Deno client with metrics only
 */
export function createDenoClientWithMetrics(
  metricsOptions: MetricsPluginOptions = {},
  clientOptions: Omit<DenoPresetOptions, 'metrics'> = {}
): Client {
  return createDenoClient({
    ...clientOptions,
    metrics: metricsOptions,
    retry: false,
    timeout: false,
    dedupe: false,
  });
}

/**
 * Create development Deno client
 */
export function createDevelopmentDenoClient(
  options: Omit<DenoPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createDenoClient({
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
 * Create production Deno client
 */
export function createProductionDenoClient(
  options: Omit<DenoPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createDenoClient({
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
 * Create test Deno client
 */
export function createTestDenoClient(
  options: Omit<DenoPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createDenoClient({
    retry: false,
    timeout: 5000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create serverless Deno client
 */
export function createServerlessDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 1000 },
    timeout: 5000,
    dedupe: true,
    metrics: false,
    ...options,
  });
}

/**
 * Create microservice Deno client
 */
export function createMicroserviceDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 2, minDelay: 200, maxDelay: 2000 },
    timeout: 10000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create API Gateway Deno client
 */
export function createAPIGatewayDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 10000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create CDN Deno client
 */
export function createCDNDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: true,
    metrics: false,
    ...options,
  });
}

/**
 * Create WebSocket Deno client
 */
export function createWebSocketDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 500 },
    timeout: 10000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create real-time Deno client
 */
export function createRealTimeDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 1, minDelay: 50, maxDelay: 200 },
    timeout: 5000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create streaming Deno client
 */
export function createStreamingDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 60000,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create batch processing Deno client
 */
export function createBatchDenoClient(
  options: DenoPresetOptions = {}
): Client {
  return createDenoClient({
    retry: { retries: 3, minDelay: 500, maxDelay: 5000 },
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Default Deno client instance
 */
export const denoClient = createDenoClient();

/**
 * Export for convenience
 */