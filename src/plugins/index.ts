/**
 * Advanced Client Fetch Plugins - Collection of middleware plugins
 */

export { cache, cacheByContentType, cacheWithCustomTTL } from "./cache/cache";
export { MemoryCacheStorage } from "./cache/memory-storage";
// Cache plugin
export type { CachePluginOptions } from "./cache/options";
export { cacheWithSWR } from "./cache/swr";
// Circuit breaker plugin
export {
  type CircuitBreakerEntry,
  type CircuitBreakerPluginOptions,
  circuitBreaker
} from "./circuit-breaker";
export { dedupe } from "./dedupe/dedupe";
export { DEDUPE_KEY_HEADERS, defaultDedupeKeyGenerator } from "./dedupe/keys";
export { MemoryDedupeStorage } from "./dedupe/memory-storage";
export type {
  DedupePluginOptions,
  DedupeStats,
  DedupeStorage,
  InFlightRequest
} from "./dedupe/options";
// Deduplication plugin
export {
  clearDedupeCache,
  dedupeWithBody,
  dedupeWithCustomKey,
  dedupeWithHeaders,
  getDedupeStats
} from "./dedupe/variants";
// HTTP Agents plugin
export {
  createHTTPAgent,
  createHTTPSAgent,
  type HTTPAgentsPluginOptions,
  httpAgents
} from "./http-agents";
// Idempotency-Key plugin
export { type IdempotencyKeyOptions, idempotencyKey } from "./idempotency";
// Metrics plugin
export {
  type DetailedMetrics,
  type MetricsOptions,
  metrics,
  metricsWithAggregation,
  metricsWithCollector,
  metricsWithFormatter,
  metricsWithHistogram,
  metricsWithJSONLogging,
  metricsWithLogging
} from "./metrics";
// Progress tracking plugin
export {
  type ProgressEvent,
  type ProgressPluginOptions,
  progress
} from "./progress";
// Proxy support plugin
export {
  type ProxyPluginOptions,
  proxy
} from "./proxy";
// Rate limiting plugin
export {
  defaultRateLimitKey,
  type RateLimitPluginOptions,
  rateLimit
} from "./rate-limit";
// Retry plugin
export {
  createRetryMiddleware,
  type RetryPluginOptions,
  retry,
  retryAggressive,
  retryAll,
  retryConservative,
  retryIdempotent
} from "./retry";
// Timeout plugin
export {
  globalTimeout,
  requestTimeout,
  type TimeoutPluginOptions,
  timeout,
  timeoutByMethod,
  timeoutForMethods,
  timeoutPerAttempt,
  timeoutWithBackoff,
  timeoutWithCircuitBreaker,
  timeoutWithMessage,
  timeoutWithRetryAfter,
  totalTimeout
} from "./timeout";
// XSRF protection plugin
export {
  type XSRFPluginOptions,
  xsrf
} from "./xsrf";
