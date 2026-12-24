/**
 * Browser presets for Advanced Client Fetch
 */

import type { Client } from "../core/index";
import type { DedupePluginOptions, MetricsOptions, RetryPluginOptions } from "../plugins/index";
import type { PresetOptions } from "./build-client";
import { buildPresetClient, RECIPES } from "./build-client";

export interface BrowserPresetOptions extends PresetOptions {}

/** Options of the variants whose plugin settings are fixed by their name. */
type BasicOptions = Omit<BrowserPresetOptions, "retry" | "timeout" | "dedupe" | "metrics">;

/**
 * Client with retry, timeout and in-flight deduplication for browsers. It sets no User-Agent: that
 * header is not CORS-safelisted and would force a preflight on every cross-origin request.
 */
export function createBrowserClient(options: BrowserPresetOptions = {}): Client {
  return buildPresetClient(options);
}

/** Minimal Browser client: no plugins */
export function createMinimalBrowserClient(
  baseURL?: string,
  options: BrowserPresetOptions = {}
): Client {
  return createBrowserClient({ baseURL, ...RECIPES.minimal, ...options });
}

/** Browser client with every plugin of this preset, metrics included */
export function createFullBrowserClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({ ...RECIPES.full, ...options });
}

/** Single-page application settings */
export function createSPAClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 10000,
    metrics: true,
    ...options
  });
}

/** Progressive web app settings */
export function createPWAClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 15000,
    metrics: true,
    ...options
  });
}

/** Browser client with the retry plugin only */
export function createBrowserClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<BrowserPresetOptions, "retry"> = {}
): Client {
  return createBrowserClient({ ...clientOptions, ...RECIPES.minimal, retry: retryOptions });
}

/** Browser client with the timeout plugin only */
export function createBrowserClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<BrowserPresetOptions, "timeout"> = {}
): Client {
  return createBrowserClient({ ...clientOptions, ...RECIPES.minimal, timeout: timeoutMs });
}

/** Browser client with the dedupe plugin only */
export function createBrowserClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<BrowserPresetOptions, "dedupe"> = {}
): Client {
  return createBrowserClient({ ...clientOptions, ...RECIPES.minimal, dedupe: dedupeOptions });
}

/** Browser client with the metrics plugin only */
export function createBrowserClientWithMetrics(
  metricsOptions: MetricsOptions = {},
  clientOptions: Omit<BrowserPresetOptions, "metrics"> = {}
): Client {
  return createBrowserClient({ ...clientOptions, ...RECIPES.minimal, metrics: metricsOptions });
}

/** Development settings: short timeout, metrics */
export function createDevelopmentBrowserClient(options: BasicOptions = {}): Client {
  return createBrowserClient({ ...RECIPES.development, ...options });
}

/** Production settings */
export function createProductionBrowserClient(options: BasicOptions = {}): Client {
  return createBrowserClient({ ...RECIPES.production, ...options });
}

/** Test settings: no retries, no sharing */
export function createTestBrowserClient(options: BasicOptions = {}): Client {
  return createBrowserClient({ ...RECIPES.test, ...options });
}

/** Mobile settings: slower retries, longer timeout */
export function createMobileBrowserClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 200, maxDelay: 2000 },
    timeout: 20000,
    metrics: true,
    ...options
  });
}

/** Desktop settings */
export function createDesktopBrowserClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 30000,
    metrics: true,
    ...options
  });
}

/** Web Worker settings */
export function createWebWorkerClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 15000,
    ...options
  });
}

/** Service Worker settings */
export function createServiceWorkerClient(options: BrowserPresetOptions = {}): Client {
  return createBrowserClient({
    retry: { retries: 1, minDelay: 100, maxDelay: 500 },
    timeout: 10000,
    ...options
  });
}

/** Default browser client instance */
export const browserClient: Client = /* @__PURE__ */ createBrowserClient();
