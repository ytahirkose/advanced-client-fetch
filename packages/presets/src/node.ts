/**
 * Node.js preset for Advanced Client Fetch
 * Optimized for Node.js runtime with full feature set
 */

import { createClient, VERSION, type Client, type ClientOptions, type Middleware } from '@advanced-client-fetch/core';
import {
  retry,
  timeout,
  cache,
  rateLimit,
  circuitBreaker,
  dedupe,
  metrics,
  type RetryPluginOptions,
  type CachePluginOptions,
  type RateLimitPluginOptions,
  type CircuitBreakerPluginOptions,
  type DedupePluginOptions,
  type MetricsOptions as MetricsPluginOptions
} from '@advanced-client-fetch/plugins';
import { toHeaderRecord } from './headers.js';

export interface NodePresetOptions extends Omit<ClientOptions, 'timeout'> {
  /** Enable retry middleware */
  retry?: boolean | RetryPluginOptions;
  /** Enable timeout middleware */
  timeout?: boolean | number;
  /** Enable cache middleware */
  cache?: boolean | CachePluginOptions;
  /** Enable rate limiting middleware */
  rateLimit?: boolean | RateLimitPluginOptions;
  /** Enable circuit breaker middleware */
  circuitBreaker?: boolean | CircuitBreakerPluginOptions;
  /** Enable deduplication middleware */
  dedupe?: boolean | DedupePluginOptions;
  /** Enable metrics middleware */
  metrics?: boolean | MetricsPluginOptions;
  /** Custom middleware */
  middleware?: Middleware[];
}

/**
 * Create Advanced Client Fetch client optimized for Node.js
 */
export function createNodeClient(options: NodePresetOptions = {}): Client {
  const {
    retry: retryOptions = true,
    timeout: timeoutOptions = 30000,
    cache: cacheOptions = true,
    rateLimit: rateLimitOptions = false,
    circuitBreaker: circuitBreakerOptions = false,
    dedupe: dedupeOptions = true,
    metrics: metricsOptions = false,
    middleware = [],
    ...clientOptions
  } = options;

  // Set default headers
  const defaultHeaders = {
    'User-Agent': `advanced-client-fetch-node/${VERSION}`,
    ...toHeaderRecord((clientOptions as any).headers),
  };

  const nodeMiddleware: Middleware[] = [];

  // Add retry middleware
  if (retryOptions) {
    const retryConfig = typeof retryOptions === 'boolean' 
      ? { retries: 3, minDelay: 100, maxDelay: 2000, jitter: true }
      : retryOptions;
    nodeMiddleware.push(retry(retryConfig));
  }

  // Add timeout middleware
  if (timeoutOptions) {
    const timeoutConfig = typeof timeoutOptions === 'number'
      ? { timeout: timeoutOptions }
      : { timeout: 30000 };
    nodeMiddleware.push(timeout(timeoutConfig));
  }

  // Add cache middleware
  if (cacheOptions) {
    // Since 1.9.0 only responses with explicit freshness (Cache-Control max-age / Expires) are
    // cached by default; pass `cache: { requireCacheHeaders: false }` for the old heuristic.
    const cacheConfig = typeof cacheOptions === 'boolean'
      ? { ttl: 300000, cacheOnlyGET: true, requireCacheHeaders: true }
      : { requireCacheHeaders: true, ...cacheOptions };
    nodeMiddleware.push(cache(cacheConfig));
  }

  // Add rate limiting middleware
  if (rateLimitOptions) {
    const rateLimitConfig = typeof rateLimitOptions === 'boolean'
      ? { requests: 100, window: 60000 }
      : rateLimitOptions;
    nodeMiddleware.push(rateLimit(rateLimitConfig));
  }

  // Add circuit breaker middleware
  if (circuitBreakerOptions) {
    const circuitBreakerConfig = typeof circuitBreakerOptions === 'boolean'
      ? { failureThreshold: 5, window: 60000, resetTimeout: 30000 }
      : circuitBreakerOptions;
    nodeMiddleware.push(circuitBreaker(circuitBreakerConfig));
  }

  // Add deduplication middleware
  if (dedupeOptions) {
    const dedupeConfig = typeof dedupeOptions === 'boolean'
      ? {}
      : dedupeOptions;
    nodeMiddleware.push(dedupe(dedupeConfig));
  }

  // Add metrics middleware
  if (metricsOptions) {
    const metricsConfig = typeof metricsOptions === 'boolean'
      ? { enabled: true }
      : metricsOptions;
    nodeMiddleware.push(metrics(metricsConfig));
  }

  // Add custom middleware
  nodeMiddleware.push(...middleware);

  return createClient({
    ...clientOptions,
    headers: defaultHeaders,
    // Caller `plugins` run after the preset middleware (they used to be dropped silently)
    plugins: [...nodeMiddleware, ...(clientOptions.plugins ?? [])],
  });
}

/**
 * Create minimal Node.js client with basic features
 */
export function createMinimalNodeClient(baseURL?: string, options: NodePresetOptions = {}): Client {
  return createNodeClient({
    baseURL,
    retry: false,
    timeout: false,
    cache: false,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: false,
    metrics: false,
    ...options,
  } as any);
}

/**
 * Create API server optimized client
 */
export function createAPIServerClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: true,
    timeout: 5000,
    cache: true,
    rateLimit: { requests: 1000, window: 60000 },
    circuitBreaker: true,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create database optimized client
 */
export function createDatabaseClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 30000,
    cache: false,
    rateLimit: false,
    circuitBreaker: { failureThreshold: 3, window: 60000, resetTimeout: 30000 },
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create microservice optimized client
 */
export function createMicroserviceClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: true,
    timeout: 10000,
    cache: true,
    rateLimit: true,
    circuitBreaker: true,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create batch processing optimized client
 */
export function createBatchClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 5, minDelay: 1000, maxDelay: 10000 },
    timeout: 60000,
    cache: false,
    rateLimit: { requests: 10, window: 1000 },
    circuitBreaker: false,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create real-time optimized client
 */
export function createRealTimeClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: false,
    timeout: 1000,
    cache: false,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create streaming optimized client
 */
export function createStreamingClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: true,
    timeout: 60000, // 60 seconds for streaming
    cache: false,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create WebSocket optimized client
 */
export function createWebSocketClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: true,
    timeout: 5000,
    cache: false,
    rateLimit: false,
    circuitBreaker: true,
    dedupe: false,
    metrics: true,
    ...options,
  });
}

/**
 * Create serverless optimized client
 */
export function createServerlessClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 15000,
    cache: true,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: true,
    metrics: false,
    ...options,
  });
}

/**
 * Create Node.js client with all features enabled
 */
export function createFullNodeClient(
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: true,
    timeout: 30000,
    cache: true,
    rateLimit: { requests: 100, window: 60000 },
    circuitBreaker: { failureThreshold: 5, window: 60000, resetTimeout: 30000 },
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create Node.js client with production settings
 */
export function createProductionNodeClient(
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: {
      retries: 5,
      minDelay: 100,
      maxDelay: 5000,
      jitter: true,
      respectRetryAfter: true,
    },
    timeout: 60000,
    cache: {
      ttl: 600000, // 10 minutes
      cacheOnlyGET: true,
    },
    rateLimit: {
      requests: 50,
      window: 60000,
    },
    circuitBreaker: {
      failureThreshold: 10,
      window: 300000, // 5 minutes
      resetTimeout: 60000, // 1 minute
    },
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
  });
}

/**
 * Create Node.js client with development settings
 */
export function createDevelopmentNodeClient(
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: {
      retries: 2,
      minDelay: 50,
      maxDelay: 1000,
      jitter: true,
    },
    timeout: 10000,
    cache: false,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
  });
}

/**
 * Create Node.js client with testing settings
 */
export function createTestNodeClient(
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: false,
    timeout: 5000,
    cache: false,
    rateLimit: false,
    circuitBreaker: false,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create Node.js client with specific features
 */
export function createNodeClientWithFeatures(
  features: {
    retry?: boolean | RetryPluginOptions;
    timeout?: boolean | number;
    cache?: boolean | CachePluginOptions;
    rateLimit?: boolean | RateLimitPluginOptions;
    circuitBreaker?: boolean | CircuitBreakerPluginOptions;
    dedupe?: boolean | DedupePluginOptions;
    metrics?: boolean | MetricsPluginOptions;
  },
  clientOptions: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    ...clientOptions,
    ...features,
  });
}

/**
 * Create Node.js client for microservices
 */
export function createMicroserviceNodeClient(
  serviceName: string,
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: {
      retries: 3,
      minDelay: 100,
      maxDelay: 2000,
      jitter: true,
    },
    timeout: 30000,
    cache: {
      ttl: 300000, // 5 minutes
      cacheOnlyGET: true,
    },
    rateLimit: {
      requests: 100,
      window: 60000,
    },
    circuitBreaker: {
      failureThreshold: 5,
      window: 60000,
      resetTimeout: 30000,
    },
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-node/${serviceName}/${VERSION}`,
      'X-Service-Name': serviceName,
      ...toHeaderRecord((options as any).headers),
    },
  });
}

/**
 * Create Node.js client for API gateway
 */
export function createAPIGatewayNodeClient(
  options: Omit<NodePresetOptions, 'retry' | 'timeout' | 'cache' | 'rateLimit' | 'circuitBreaker' | 'dedupe' | 'metrics'> = {}
): Client {
  return createNodeClient({
    retry: {
      retries: 2,
      minDelay: 50,
      maxDelay: 1000,
      jitter: true,
    },
    timeout: 10000,
    cache: {
      ttl: 60000, // 1 minute
      cacheOnlyGET: true,
    },
    rateLimit: {
      requests: 1000,
      window: 60000,
    },
    circuitBreaker: {
      failureThreshold: 20,
      window: 300000, // 5 minutes
      resetTimeout: 60000, // 1 minute
    },
    dedupe: true,
    metrics: {
      enabled: true,
    },
    ...options,
    headers: {
      'User-Agent': `advanced-client-fetch-node/api-gateway/${VERSION}`,
      ...toHeaderRecord((options as any).headers),
    },
  });
}

/**
 * Default Node.js client instance
 */
export const nodeClient = createNodeClient();

/**
 * Export for convenience
 */