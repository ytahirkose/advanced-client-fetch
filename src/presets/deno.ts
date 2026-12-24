/**
 * Deno presets for Advanced Client Fetch
 */

import type { Client } from "../core/index";
import { VERSION } from "../core/index";
import type { DedupePluginOptions, MetricsOptions, RetryPluginOptions } from "../plugins/index";
import type { PresetOptions } from "./build-client";
import { buildPresetClient, RECIPES, withUserAgent } from "./build-client";

export interface DenoPresetOptions extends PresetOptions {}

/** Options of the variants whose plugin settings are fixed by their name. */
type BasicOptions = Omit<DenoPresetOptions, "retry" | "timeout" | "dedupe" | "metrics">;

/** Client with retry, timeout and in-flight deduplication for Deno */
export function createDenoClient(options: DenoPresetOptions = {}): Client {
  return buildPresetClient(options, `advanced-client-fetch-deno/${VERSION}`);
}

/** Minimal Deno client: no plugins */
export function createMinimalDenoClient(baseURL?: string, options: DenoPresetOptions = {}): Client {
  return createDenoClient({ baseURL, ...RECIPES.minimal, ...options });
}

/** Deno client with every plugin of this preset, metrics included */
export function createFullDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.full, ...options });
}

/** Deno Deploy client (own User-Agent) */
export function createDenoDeployClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient(withUserAgent(options, `advanced-client-fetch-deno/deploy/${VERSION}`));
}

/** Deno CLI client (own User-Agent) */
export function createDenoCLIClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient(withUserAgent(options, `advanced-client-fetch-deno/cli/${VERSION}`));
}

/** Deno Fresh client (own User-Agent) */
export function createDenoFreshClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient(withUserAgent(options, `advanced-client-fetch-deno/fresh/${VERSION}`));
}

/** Deno Oak client (own User-Agent) */
export function createDenoOakClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient(withUserAgent(options, `advanced-client-fetch-deno/oak/${VERSION}`));
}

/** Deno Hono client (own User-Agent) */
export function createDenoHonoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient(withUserAgent(options, `advanced-client-fetch-deno/hono/${VERSION}`));
}

/** Deno client with the retry plugin only */
export function createDenoClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<DenoPresetOptions, "retry"> = {}
): Client {
  return createDenoClient({ ...clientOptions, ...RECIPES.minimal, retry: retryOptions });
}

/** Deno client with the timeout plugin only */
export function createDenoClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<DenoPresetOptions, "timeout"> = {}
): Client {
  return createDenoClient({ ...clientOptions, ...RECIPES.minimal, timeout: timeoutMs });
}

/** Deno client with the dedupe plugin only */
export function createDenoClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<DenoPresetOptions, "dedupe"> = {}
): Client {
  return createDenoClient({ ...clientOptions, ...RECIPES.minimal, dedupe: dedupeOptions });
}

/** Deno client with the metrics plugin only */
export function createDenoClientWithMetrics(
  metricsOptions: MetricsOptions = {},
  clientOptions: Omit<DenoPresetOptions, "metrics"> = {}
): Client {
  return createDenoClient({ ...clientOptions, ...RECIPES.minimal, metrics: metricsOptions });
}

/** Development settings: short timeout, metrics */
export function createDevelopmentDenoClient(options: BasicOptions = {}): Client {
  return createDenoClient({ ...RECIPES.development, ...options });
}

/** Production settings */
export function createProductionDenoClient(options: BasicOptions = {}): Client {
  return createDenoClient({ ...RECIPES.production, ...options });
}

/** Test settings: no retries, no sharing */
export function createTestDenoClient(options: BasicOptions = {}): Client {
  return createDenoClient({ ...RECIPES.test, ...options });
}

/** Serverless settings for Deno */
export function createServerlessDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.serverless, ...options });
}

/** Microservice settings for Deno */
export function createMicroserviceDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.microservice, ...options });
}

/** APIGateway settings for Deno */
export function createAPIGatewayDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.apiGateway, ...options });
}

/** CDN settings for Deno */
export function createCDNDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.cdn, ...options });
}

/** WebSocket settings for Deno */
export function createWebSocketDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.webSocket, ...options });
}

/** RealTime settings for Deno */
export function createRealTimeDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.realTime, ...options });
}

/** Streaming settings for Deno */
export function createStreamingDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.streaming, ...options });
}

/** Batch settings for Deno */
export function createBatchDenoClient(options: DenoPresetOptions = {}): Client {
  return createDenoClient({ ...RECIPES.batch, ...options });
}

/** Default Deno client instance */
export const denoClient: Client = /* @__PURE__ */ createDenoClient();
