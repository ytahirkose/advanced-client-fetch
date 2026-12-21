/**
 * Browser preset for Advanced Client Fetch
 * Optimized for browser environments
 */

import { createClient, type Client, type ClientOptions, type Middleware } from '@advanced-client-fetch/core';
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

export interface BrowserPresetOptions extends Omit<ClientOptions, 'timeout'> {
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
 * Create Advanced Client Fetch client optimized for browser
 */
export function createBrowserClient(options: BrowserPresetOptions = {}): Client {
  const {
    retry: retryOptions = true,
    timeout: timeoutOptions = 30000,
    dedupe: dedupeOptions = true,
    metrics: metricsOptions = false,
    middleware = [],
    ...clientOptions
  } = options;

  // No default User-Agent in browsers: it is a non-CORS-safelisted header and would force a
  // preflight on every cross-origin request.
  const defaultHeaders = {
    ...toHeaderRecord((clientOptions as any).headers),
  };

  const browserMiddleware: Middleware[] = [];

  // Add retry middleware
  if (retryOptions) {
    const retryConfig = typeof retryOptions === 'boolean' 
      ? { retries: 3, minDelay: 100, maxDelay: 2000, jitter: true }
      : retryOptions;
    browserMiddleware.push(retry(retryConfig));
  }

  // Add timeout middleware
  if (timeoutOptions) {
    const timeoutConfig = typeof timeoutOptions === 'number'
      ? { timeout: timeoutOptions }
      : { timeout: 30000 };
    browserMiddleware.push(timeout(timeoutConfig));
  }

  // Add deduplication middleware
  if (dedupeOptions) {
    const dedupeConfig = typeof dedupeOptions === 'boolean'
      ? {}
      : dedupeOptions;
    browserMiddleware.push(dedupe(dedupeConfig));
  }

  // Add metrics middleware
  if (metricsOptions) {
    const metricsConfig = typeof metricsOptions === 'boolean'
      ? { enabled: true }
      : metricsOptions;
    browserMiddleware.push(metrics(metricsConfig));
  }

  // Add custom middleware
  browserMiddleware.push(...middleware);

  return createClient({
    ...clientOptions,
    headers: defaultHeaders,
    // Caller `plugins` run after the preset middleware (they used to be dropped silently)
    plugins: [...browserMiddleware, ...(clientOptions.plugins ?? [])],
    withCredentials: (clientOptions as any).withCredentials || false,
  });
}

/**
 * Create minimal browser client
 */
export function createMinimalBrowserClient(baseURL?: string, options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    baseURL,
    retry: false,
    timeout: false,
    dedupe: false,
    metrics: false,
    ...options,
  } as any);
}

/**
 * Create full browser client with all features
 */
export function createFullBrowserClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: true,
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create SPA optimized client
 */
export function createSPAClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 10000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create PWA optimized client
 */
export function createPWAClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 15000,
    dedupe: true,
    metrics: true,
    ...options,
  });
}

/**
 * Create browser client with retry only
 */
export function createBrowserClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<BrowserPresetOptions, 'retry'> = {}
): Client {
  return createBrowserClient({
    ...clientOptions,
    retry: retryOptions,
    timeout: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create browser client with timeout only
 */
export function createBrowserClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<BrowserPresetOptions, 'timeout'> = {}
): Client {
  return createBrowserClient({
    ...clientOptions,
    timeout: timeoutMs,
    retry: false,
    dedupe: false,
    metrics: false,
  });
}

/**
 * Create browser client with deduplication only
 */
export function createBrowserClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<BrowserPresetOptions, 'dedupe'> = {}
): Client {
  return createBrowserClient({
    ...clientOptions,
    dedupe: dedupeOptions,
    retry: false,
    timeout: false,
    metrics: false,
  });
}

/**
 * Create browser client with metrics only
 */
export function createBrowserClientWithMetrics(
  metricsOptions: MetricsPluginOptions = {},
  clientOptions: Omit<BrowserPresetOptions, 'metrics'> = {}
): Client {
  return createBrowserClient({
    ...clientOptions,
    metrics: metricsOptions,
    retry: false,
    timeout: false,
    dedupe: false,
  });
}

/**
 * Create development browser client
 */
export function createDevelopmentBrowserClient(
  options: Omit<BrowserPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBrowserClient({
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
 * Create production browser client
 */
export function createProductionBrowserClient(
  options: Omit<BrowserPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBrowserClient({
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
 * Create test browser client
 */
export function createTestBrowserClient(
  options: Omit<BrowserPresetOptions, 'retry' | 'timeout' | 'dedupe' | 'metrics'> = {}
): Client {
  return createBrowserClient({
    retry: false,
    timeout: 5000,
    dedupe: false,
    metrics: false,
    ...options,
  });
}

/**
 * Create mobile browser client
 */
export function createMobileBrowserClient(
  options: BrowserPresetOptions = {}
): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 200, maxDelay: 2000 },
    timeout: 20000,
    dedupe: true,
    metrics: true,
    ...options,
    headers: {
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create desktop browser client
 */
export function createDesktopBrowserClient(
  options: BrowserPresetOptions = {}
): Client {
  return createBrowserClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 30000,
    dedupe: true,
    metrics: true,
    ...options,
    headers: {
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create web worker client
 */
export function createWebWorkerClient(
  options: BrowserPresetOptions = {}
): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 15000,
    dedupe: true,
    metrics: false,
    ...options,
    headers: {
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Create service worker client
 */
export function createServiceWorkerClient(
  options: BrowserPresetOptions = {}
): Client {
  return createBrowserClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 500 },
    timeout: 10000,
    dedupe: true,
    metrics: false,
    ...options,
    headers: {
      ...toHeaderRecord((options as any).headers),
    },
  } as any);
}

/**
 * Default browser client instance
 */
export const browserClient = createBrowserClient();

/**
 * Export for convenience
 */