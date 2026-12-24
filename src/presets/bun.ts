/**
 * Bun presets for Advanced Client Fetch
 */

import type { Client } from "../core/index";
import { VERSION } from "../core/index";
import type { DedupePluginOptions, MetricsOptions, RetryPluginOptions } from "../plugins/index";
import type { PresetOptions } from "./build-client";
import { buildPresetClient, RECIPES, withUserAgent } from "./build-client";

export interface BunPresetOptions extends PresetOptions {}

/** Options of the variants whose plugin settings are fixed by their name. */
type BasicOptions = Omit<BunPresetOptions, "retry" | "timeout" | "dedupe" | "metrics">;

/** Client with retry, timeout and in-flight deduplication for Bun */
export function createBunClient(options: BunPresetOptions = {}): Client {
  return buildPresetClient(options, `advanced-client-fetch-bun/${VERSION}`);
}

/** Minimal Bun client: no plugins */
export function createMinimalBunClient(baseURL?: string, options: BunPresetOptions = {}): Client {
  return createBunClient({ baseURL, ...RECIPES.minimal, ...options });
}

/** Bun client with every plugin of this preset, metrics included */
export function createFullBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.full, ...options });
}

/** Bun CLI client (own User-Agent) */
export function createBunCLIClient(options: BunPresetOptions = {}): Client {
  return createBunClient(withUserAgent(options, `advanced-client-fetch-bun/cli/${VERSION}`));
}

/** Bun Fresh client (own User-Agent) */
export function createBunFreshClient(options: BunPresetOptions = {}): Client {
  return createBunClient(withUserAgent(options, `advanced-client-fetch-bun/fresh/${VERSION}`));
}

/** Bun Hono client (own User-Agent) */
export function createBunHonoClient(options: BunPresetOptions = {}): Client {
  return createBunClient(withUserAgent(options, `advanced-client-fetch-bun/hono/${VERSION}`));
}

/** Bun Elysia client (own User-Agent) */
export function createBunElysiaClient(options: BunPresetOptions = {}): Client {
  return createBunClient(withUserAgent(options, `advanced-client-fetch-bun/elysia/${VERSION}`));
}

/** Bun client with the retry plugin only */
export function createBunClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<BunPresetOptions, "retry"> = {}
): Client {
  return createBunClient({ ...clientOptions, ...RECIPES.minimal, retry: retryOptions });
}

/** Bun client with the timeout plugin only */
export function createBunClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<BunPresetOptions, "timeout"> = {}
): Client {
  return createBunClient({ ...clientOptions, ...RECIPES.minimal, timeout: timeoutMs });
}

/** Bun client with the dedupe plugin only */
export function createBunClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<BunPresetOptions, "dedupe"> = {}
): Client {
  return createBunClient({ ...clientOptions, ...RECIPES.minimal, dedupe: dedupeOptions });
}

/** Bun client with the metrics plugin only */
export function createBunClientWithMetrics(
  metricsOptions: MetricsOptions = {},
  clientOptions: Omit<BunPresetOptions, "metrics"> = {}
): Client {
  return createBunClient({ ...clientOptions, ...RECIPES.minimal, metrics: metricsOptions });
}

/** Development settings: short timeout, metrics */
export function createDevelopmentBunClient(options: BasicOptions = {}): Client {
  return createBunClient({ ...RECIPES.development, ...options });
}

/** Production settings */
export function createProductionBunClient(options: BasicOptions = {}): Client {
  return createBunClient({ ...RECIPES.production, ...options });
}

/** Test settings: no retries, no sharing */
export function createTestBunClient(options: BasicOptions = {}): Client {
  return createBunClient({ ...RECIPES.test, ...options });
}

/** Serverless settings for Bun */
export function createServerlessBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.serverless, ...options });
}

/** Microservice settings for Bun */
export function createMicroserviceBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.microservice, ...options });
}

/** APIGateway settings for Bun */
export function createAPIGatewayBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.apiGateway, ...options });
}

/** CDN settings for Bun */
export function createCDNBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.cdn, ...options });
}

/** WebSocket settings for Bun */
export function createWebSocketBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.webSocket, ...options });
}

/** RealTime settings for Bun */
export function createRealTimeBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.realTime, ...options });
}

/** Streaming settings for Bun */
export function createStreamingBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.streaming, ...options });
}

/** Batch settings for Bun */
export function createBatchBunClient(options: BunPresetOptions = {}): Client {
  return createBunClient({ ...RECIPES.batch, ...options });
}

/** Default Bun client instance */
export const bunClient: Client = /* @__PURE__ */ createBunClient();
