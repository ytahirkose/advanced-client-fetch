/**
 * Advanced Client Fetch Presets - Platform-specific client configurations
 */

// Re-export core types for convenience
export type { Client, ClientOptions } from "../core/index";
// Browser preset
export {
  type BrowserPresetOptions,
  browserClient,
  createBrowserClient,
  createBrowserClientWithDedupe,
  createBrowserClientWithMetrics,
  createBrowserClientWithRetry,
  createBrowserClientWithTimeout,
  createDesktopBrowserClient,
  createDevelopmentBrowserClient,
  createFullBrowserClient,
  createMinimalBrowserClient,
  createMobileBrowserClient,
  createProductionBrowserClient,
  createPWAClient,
  createServiceWorkerClient,
  createSPAClient,
  createTestBrowserClient,
  createWebWorkerClient
} from "./browser";
// Bun preset
export {
  type BunPresetOptions,
  bunClient,
  createAPIGatewayBunClient,
  createBatchBunClient,
  createBunCLIClient,
  createBunClient,
  createBunClientWithDedupe,
  createBunClientWithMetrics,
  createBunClientWithRetry,
  createBunClientWithTimeout,
  createBunElysiaClient,
  createBunFreshClient,
  createBunHonoClient,
  createCDNBunClient,
  createDevelopmentBunClient,
  createFullBunClient,
  createMicroserviceBunClient,
  createMinimalBunClient,
  createProductionBunClient,
  createRealTimeBunClient,
  createServerlessBunClient,
  createStreamingBunClient,
  createTestBunClient,
  createWebSocketBunClient
} from "./bun";

// Deno preset
export {
  createAPIGatewayDenoClient,
  createBatchDenoClient,
  createCDNDenoClient,
  createDenoCLIClient,
  createDenoClient,
  createDenoClientWithDedupe,
  createDenoClientWithMetrics,
  createDenoClientWithRetry,
  createDenoClientWithTimeout,
  createDenoDeployClient,
  createDenoFreshClient,
  createDenoHonoClient,
  createDenoOakClient,
  createDevelopmentDenoClient,
  createFullDenoClient,
  createMicroserviceDenoClient,
  createMinimalDenoClient,
  createProductionDenoClient,
  createRealTimeDenoClient,
  createServerlessDenoClient,
  createStreamingDenoClient,
  createTestDenoClient,
  createWebSocketDenoClient,
  type DenoPresetOptions,
  denoClient
} from "./deno";
// Edge runtime preset
export {
  createAPIGatewayClient,
  createBatchClient as createEdgeBatchClient,
  createCDNClient,
  createCloudflareWorkersClient,
  createEdgeClient,
  createEdgeClientWithDedupe,
  createEdgeClientWithMetrics,
  createEdgeClientWithRetry,
  createEdgeClientWithTimeout,
  createFullEdgeClient,
  createMicroserviceClient as createEdgeMicroserviceClient,
  createMinimalEdgeClient,
  createRealTimeClient as createEdgeRealTimeClient,
  createServerlessClient as createEdgeServerlessClient,
  createStreamingClient as createEdgeStreamingClient,
  createVercelEdgeClient,
  createWebSocketClient as createEdgeWebSocketClient,
  type EdgePresetOptions,
  edgeClient
} from "./edge";
// Node.js preset
export {
  createAPIGatewayNodeClient,
  createAPIServerClient,
  createBatchClient,
  createDatabaseClient,
  createDevelopmentNodeClient,
  createFullNodeClient,
  createMicroserviceClient,
  createMicroserviceNodeClient,
  createMinimalNodeClient,
  createNodeClient,
  createNodeClientWithFeatures,
  createProductionNodeClient,
  createRealTimeClient,
  createServerlessClient,
  createStreamingClient,
  createTestNodeClient,
  createWebSocketClient,
  type NodePresetOptions,
  nodeClient
} from "./node";
