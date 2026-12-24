/**
 * Advanced Client Fetch Core - Fetch-first HTTP client with plugin architecture
 */

export { createNodeDnsResolver } from "./agent/dns-resolver";
export { isSafeFetchToolError, toSafeFetchToolError } from "./agent/errors";
export { createSafeFetchTool } from "./agent/fetch-tool";
export { stripHtmlToText } from "./agent/html-to-text";
// AI agent tool & Node DNS resolver exports
export {
  type AISDKToolLike,
  type AnthropicToolDefinition,
  type OpenAIToolDefinition,
  type ToolDefinitionLike,
  toAISDKTool,
  toAnthropicTool,
  toOpenAITool
} from "./agent/tool-formats";
export type {
  NodeDnsResolverOptions,
  SafeFetchTool,
  SafeFetchToolCallOptions,
  SafeFetchToolErrorCode,
  SafeFetchToolErrorResult,
  SafeFetchToolInput,
  SafeFetchToolOptions,
  SafeFetchToolResult
} from "./agent/types";
// Cancel Token exports
export {
  CancelError,
  CancelToken,
  type CancelToken as CancelTokenInterface,
  type CancelTokenSource,
  type CancelTokenStatic,
  isCancel,
  raceCancelTokens,
  timeoutCancelToken
} from "./cancel-token";
// Core exports
export { createClient, createClientFor, createDefaultClient } from "./client";
export {
  compose,
  conditional,
  once,
  parallel,
  withErrorHandling,
  withLogging,
  withTiming
} from "./compose";
// Cookie management exports
export { createCookieJar, MemoryCookieJar, type MemoryCookieJarOptions } from "./cookies/jar";
export { createCookieMiddleware, createDomainCookieMiddleware } from "./cookies/middleware";
export {
  formatCookie,
  formatCookies,
  getSetCookies,
  parseCookie,
  parseCookies,
  splitSetCookieHeader
} from "./cookies/parse";
// Error exports
export {
  AdvancedClientFetchAbortError,
  // Legacy error classes (deprecated)
  AdvancedClientFetchError,
  // Axios compatibility
  AxiosError,
  BaseAbortError,
  // Base error classes
  BaseError,
  BaseHttpError,
  CircuitBreakerError,
  // HTTP error classes
  ClientError,
  ConfigurationError,
  isAbortError,
  isCircuitBreakerError,
  isConfigurationError,
  // Error utility functions
  isHttpError,
  isNetworkError,
  isRateLimitError,
  isRetryError,
  isSecurityError,
  isTimeoutError,
  isValidationError,
  NetworkError,
  RateLimitError,
  // Other error classes
  RetryError,
  SecurityError,
  ServerError,
  // Abort error classes
  TimeoutError,
  ValidationError
} from "./errors";
export { hashKey } from "./hash";
export { isHeaders, mergeHeaders } from "./headers";
export { parseHttpDate } from "./http-date";
export {
  clearLazyCache,
  createLazyLoader,
  getLazyCacheStats,
  lazyLoad,
  lazyLoadAsync,
  lazyLoaders,
  lazyLoadWithCleanup,
  removeFromLazyCache
} from "./lazy-loading";
// In-memory transport for tests/demos
export {
  createMockTransport,
  type MockReply,
  type MockRoute,
  type MockTransport
} from "./mock-transport";
// Performance optimization exports
export {
  arrayPool,
  clearAllPools,
  errorPool,
  getArray,
  getHeaders,
  getMap,
  getSet,
  getURL,
  headersPool,
  mapPool,
  ObjectPool,
  releaseArray,
  releaseHeaders,
  releaseMap,
  releaseSet,
  releaseURL,
  requestPool,
  responsePool,
  setPool,
  urlPool
} from "./object-pool";
export {
  cloneRequest,
  getBodySize,
  getRegisteredRequestBody,
  getRequestSize,
  isReadableStream,
  normalizeBody,
  registerRequestBody
} from "./request-body";
export {
  bodyAwareKeyGenerator,
  createKeyGenerator,
  defaultKeyGenerator,
  getBodyKey,
  headerAwareKeyGenerator,
  simpleKeyGenerator
} from "./request-key";
// Utility exports
export {
  attachResponseCleanup,
  copyResponseMeta,
  getContentType,
  getResponseSize,
  isJSONResponse,
  isTextResponse
} from "./response";
export {
  calculateBackoffDelay,
  calculateRetryDelay,
  isRetryableError,
  isRetryableResponse,
  parseRetryAfter,
  waitForRetry
} from "./retry-policy";

export { isDisallowedAddress, isIPAddress, isLocalhost, isPrivateIP } from "./security/address";
export { createSecurityGuards } from "./security/guards";
// Security exports
export {
  blockDangerousHeaders,
  cleanHopByHopHeaders,
  DEFAULT_SENSITIVE_HEADERS
} from "./security/header-policy";
export {
  createComprehensiveSecurity,
  createEnhancedSecurity,
  createRedirectSecurity,
  createSecurityMiddleware
} from "./security/middleware";
export { createSafeClient } from "./security/safe-client";
// Connect-time (DNS-rebinding safe) SSRF guard for Node.js sockets
export {
  createSafeLookup,
  type LookupAddress,
  type LookupCallback,
  type LookupFunction,
  type LookupOptions,
  type NodeLikeError,
  type SafeLookup,
  type SafeLookupOptions
} from "./security/safe-lookup";
export { createSSRFProtection } from "./security/ssrf-protection";
export { isSafeUrl, validateUrlForSSRF } from "./security/url-policy";
export {
  combineSignals,
  combineSignalsWithCleanup,
  combineTimeoutAndSignal,
  createTimeoutSignal
} from "./signal";
// Bounded SSE & NDJSON streaming exports
export {
  type NDJSONParseOptions,
  parseNDJSONStream,
  parseSSEStream,
  type SSEEvent,
  type SSEParseOptions
} from "./streaming";
export {
  COMMON_HEADERS,
  CONTENT_TYPES,
  clearStringCache,
  getStringCacheStats,
  HTTP_METHODS,
  intern,
  internHeaders,
  internObjectKeys,
  internStrings,
  RESPONSE_TYPES
} from "./string-intern";
export { createAttemptSignal, sleep } from "./timers";
// Re-export types from types.ts
// Type exports
export type {
  AbortController,
  AbortSignal,
  BasePluginOptions,
  BaseStorage,
  BuildOptions,
  BundleAnalysis,
  CacheOptions,
  CachePluginOptions,
  CacheStorage,
  CircuitBreakerInfo,
  CircuitBreakerPluginOptions,
  Client,
  ClientOptions,
  ClientResponse,
  Context,
  Cookie,
  CookieJar,
  CookieOptions,
  CountableStorage,
  DedupeEntry,
  DedupePluginOptions,
  EnvironmentOptions,
  FetchOptions,
  FormSerializerOptions,
  Headers,
  HttpMethod,
  Interceptor,
  KeyGeneratorOptions,
  Metrics,
  MetricsPluginOptions,
  Middleware,
  NDJSONRequestOptions,
  NodeAgentOptions,
  NodeSslOptions,
  OptimizationConfig,
  PerformanceMetrics,
  Plugin,
  PluginHooks,
  PluginImplementation,
  ProgressEvent,
  ProxyConfig,
  RateLimitInfo,
  RateLimitPluginOptions,
  Request,
  RequestInit,
  RequestOptions,
  Response,
  ResponseInit,
  ResponseType,
  RetryInfo,
  RetryOptions,
  RetryPluginOptions,
  SafeClientOptions,
  SecurityOptions,
  SecurityViolation,
  SSERequestOptions,
  StandardSchemaV1,
  StandardSchemaV1Result,
  StreamOptions,
  TimedStorage,
  TransitionalOptions,
  Transport
} from "./types";
export { buildURL, isAbsoluteURL, isWithinBaseURL } from "./url";
export {
  deepMerge,
  generateRequestId,
  isIdempotentMethod,
  isPlainObject,
  isURL,
  safeJSONParse
} from "./utils";
export { DEFAULT_USER_AGENT, VERSION } from "./version";
