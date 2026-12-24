/**
 * Edge runtime presets (Cloudflare Workers, Vercel Edge Functions, ...)
 */

import type { Client } from "../core/index";
import { VERSION } from "../core/index";
import type { DedupePluginOptions, MetricsOptions, RetryPluginOptions } from "../plugins/index";
import type { PresetOptions } from "./build-client";
import { buildPresetClient, RECIPES, withUserAgent } from "./build-client";

export interface EdgePresetOptions extends PresetOptions {}

/** Client with retry, timeout and in-flight deduplication for Edge runtimes; at most 3 redirects */
export function createEdgeClient(options: EdgePresetOptions = {}): Client {
  return buildPresetClient(
    { ...options, maxRedirects: options.maxRedirects ?? 3 },
    `advanced-client-fetch-edge/${VERSION}`
  );
}

/** Minimal Edge client: no plugins */
export function createMinimalEdgeClient(baseURL?: string, options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ baseURL, ...RECIPES.minimal, ...options });
}

/** Edge client with every plugin of this preset, metrics included */
export function createFullEdgeClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.full, ...options });
}

/** Edge client with the retry plugin only */
export function createEdgeClientWithRetry(
  retryOptions: RetryPluginOptions = {},
  clientOptions: Omit<EdgePresetOptions, "retry"> = {}
): Client {
  return createEdgeClient({ ...clientOptions, ...RECIPES.minimal, retry: retryOptions });
}

/** Edge client with the timeout plugin only */
export function createEdgeClientWithTimeout(
  timeoutMs: number = 30000,
  clientOptions: Omit<EdgePresetOptions, "timeout"> = {}
): Client {
  return createEdgeClient({ ...clientOptions, ...RECIPES.minimal, timeout: timeoutMs });
}

/** Edge client with the dedupe plugin only */
export function createEdgeClientWithDedupe(
  dedupeOptions: DedupePluginOptions = {},
  clientOptions: Omit<EdgePresetOptions, "dedupe"> = {}
): Client {
  return createEdgeClient({ ...clientOptions, ...RECIPES.minimal, dedupe: dedupeOptions });
}

/** Edge client with the metrics plugin only */
export function createEdgeClientWithMetrics(
  metricsOptions: MetricsOptions = {},
  clientOptions: Omit<EdgePresetOptions, "metrics"> = {}
): Client {
  return createEdgeClient({ ...clientOptions, ...RECIPES.minimal, metrics: metricsOptions });
}

/** Cloudflare Workers client (own User-Agent) */
export function createCloudflareWorkersClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient(
    withUserAgent(options, `advanced-client-fetch-edge/cloudflare/${VERSION}`)
  );
}

/** Vercel Edge Functions client (own User-Agent) */
export function createVercelEdgeClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient(withUserAgent(options, `advanced-client-fetch-edge/vercel/${VERSION}`));
}

/** API gateway settings */
export function createAPIGatewayClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.apiGateway, ...options });
}

/** CDN settings */
export function createCDNClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.cdn, ...options });
}

/** Batch settings for Edge runtimes */
export function createBatchClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.batch, ...options });
}

/** Microservice settings for Edge runtimes */
export function createMicroserviceClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.microservice, ...options });
}

/** RealTime settings for Edge runtimes */
export function createRealTimeClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.realTime, ...options });
}

/** Serverless settings for Edge runtimes */
export function createServerlessClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.serverless, ...options });
}

/** Streaming settings for Edge runtimes */
export function createStreamingClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.streaming, ...options });
}

/** WebSocket settings for Edge runtimes */
export function createWebSocketClient(options: EdgePresetOptions = {}): Client {
  return createEdgeClient({ ...RECIPES.webSocket, ...options });
}

/** Default Edge client instance */
export const edgeClient: Client = /* @__PURE__ */ createEdgeClient();
