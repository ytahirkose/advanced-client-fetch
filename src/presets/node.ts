/**
 * Node.js presets for Advanced Client Fetch
 */

import type { Client } from "../core/index";
import { VERSION } from "../core/index";
import type { ServerPresetOptions } from "./build-client";
import { buildPresetClient, RECIPES, withUserAgent } from "./build-client";
import { toHeaderRecord } from "./headers";

export interface NodePresetOptions extends ServerPresetOptions {}

type FeatureOptions = Pick<
  NodePresetOptions,
  "retry" | "timeout" | "cache" | "rateLimit" | "circuitBreaker" | "dedupe" | "metrics"
>;

/** Options of the variants whose plugin settings are fixed by their name. */
type BasicOptions = Omit<NodePresetOptions, keyof FeatureOptions>;

/** Client with retry, timeout, HTTP cache and in-flight deduplication for Node.js */
export function createNodeClient(options: NodePresetOptions = {}): Client {
  const { cache = true } = options;
  return buildPresetClient({ ...options, cache }, `advanced-client-fetch-node/${VERSION}`);
}

/** Minimal Node.js client: no plugins */
export function createMinimalNodeClient(baseURL?: string, options: NodePresetOptions = {}): Client {
  return createNodeClient({ baseURL, ...RECIPES.minimal, cache: false, ...options });
}

/** Settings for calls made by an API server */
export function createAPIServerClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    timeout: 5000,
    rateLimit: { requests: 1000, window: 60000 },
    circuitBreaker: true,
    metrics: true,
    ...options
  });
}

/** Settings for HTTP database APIs: no cache, no sharing */
export function createDatabaseClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 3, minDelay: 100, maxDelay: 2000 },
    timeout: 30000,
    cache: false,
    circuitBreaker: { failureThreshold: 3, window: 60000, resetTimeout: 30000 },
    dedupe: false,
    metrics: true,
    ...options
  });
}

/** Settings for service-to-service calls */
export function createMicroserviceClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    timeout: 10000,
    rateLimit: true,
    circuitBreaker: true,
    metrics: true,
    ...options
  });
}

/** Settings for batch jobs */
export function createBatchClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 5, minDelay: 1000, maxDelay: 10000 },
    timeout: 60000,
    cache: false,
    rateLimit: { requests: 10, window: 1000 },
    dedupe: false,
    metrics: true,
    ...options
  });
}

/** Settings for low-latency calls: no retries, short timeout */
export function createRealTimeClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: false,
    timeout: 1000,
    cache: false,
    dedupe: false,
    metrics: true,
    ...options
  });
}

/** Settings for streamed responses */
export function createStreamingClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    timeout: 60000,
    cache: false,
    dedupe: false,
    metrics: true,
    ...options
  });
}

/** Settings for the HTTP calls around a WebSocket */
export function createWebSocketClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    timeout: 5000,
    cache: false,
    circuitBreaker: true,
    dedupe: false,
    metrics: true,
    ...options
  });
}

/** Settings for serverless functions */
export function createServerlessClient(options: NodePresetOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 2, minDelay: 100, maxDelay: 1000 },
    timeout: 15000,
    ...options
  });
}

/** Node.js client with every plugin of this preset, metrics included */
export function createFullNodeClient(options: BasicOptions = {}): Client {
  return createNodeClient({ rateLimit: true, circuitBreaker: true, metrics: true, ...options });
}

/** Production settings */
export function createProductionNodeClient(options: BasicOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 5, minDelay: 100, maxDelay: 5000 },
    timeout: 60000,
    cache: { ttl: 600000 },
    rateLimit: { requests: 50, window: 60000 },
    circuitBreaker: { failureThreshold: 10, window: 300000, resetTimeout: 60000 },
    metrics: true,
    ...options
  });
}

/** Development settings: short timeout, no cache */
export function createDevelopmentNodeClient(options: BasicOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 2, minDelay: 50, maxDelay: 1000 },
    timeout: 10000,
    cache: false,
    metrics: true,
    ...options
  });
}

/** Test settings: no retries, no cache, no sharing */
export function createTestNodeClient(options: BasicOptions = {}): Client {
  return createNodeClient({ ...RECIPES.test, cache: false, ...options });
}

/** Node.js client with exactly the given features on top of the defaults */
export function createNodeClientWithFeatures(
  features: FeatureOptions,
  clientOptions: BasicOptions = {}
): Client {
  return createNodeClient({ ...clientOptions, ...features });
}

/** Node.js client of a named service (own User-Agent and `X-Service-Name`) */
export function createMicroserviceNodeClient(
  serviceName: string,
  options: BasicOptions = {}
): Client {
  return createFullNodeClient({
    ...options,
    headers: {
      "User-Agent": `advanced-client-fetch-node/${serviceName}/${VERSION}`,
      "X-Service-Name": serviceName,
      ...toHeaderRecord(options.headers)
    }
  });
}

/** Settings for an API gateway: high rate limit, short cache */
export function createAPIGatewayNodeClient(options: BasicOptions = {}): Client {
  return createNodeClient({
    retry: { retries: 2, minDelay: 50, maxDelay: 1000 },
    timeout: 10000,
    cache: { ttl: 60000 },
    rateLimit: { requests: 1000, window: 60000 },
    circuitBreaker: { failureThreshold: 20, window: 300000, resetTimeout: 60000 },
    metrics: true,
    ...withUserAgent(options, `advanced-client-fetch-node/api-gateway/${VERSION}`)
  });
}

/** Default Node.js client instance */
export const nodeClient: Client = /* @__PURE__ */ createNodeClient();
