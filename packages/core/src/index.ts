/**
 * Advanced Client Fetch Core - Fetch-first HTTP client with plugin architecture
 */

// Core exports
export { createClient, createDefaultClient, createClientFor } from './client';
export { compose, parallel, conditional, once, withErrorHandling, withTiming, withLogging } from './compose';
export {
  combineSignals,
  combineSignalsWithCleanup,
  combineTimeoutAndSignal,
  createTimeoutSignal
} from './signal';
export { VERSION, DEFAULT_USER_AGENT } from './version';

// Re-export types from types.ts
export type {
  Headers,
  Request,
  Response,
  AbortSignal,
  RequestInit,
  ResponseInit,
  AbortController,
  Plugin,
  HttpMethod,
  ResponseType,
  ProgressEvent,
  ProxyConfig,
  TransitionalOptions,
  EnvironmentOptions,
  FormSerializerOptions,
  BaseStorage,
  TimedStorage,
  CountableStorage,
  CacheStorage
} from './types';

// Type exports
export type {
  Client,
  ClientOptions,
  ClientResponse,
  RequestOptions,
  SSERequestOptions,
  NDJSONRequestOptions,
  RetryOptions,
  RetryInfo,
  CacheOptions,
  Transport,
  FetchOptions,
  StandardSchemaV1,
  StandardSchemaV1Result,
  Context,
  Middleware,
  Interceptor,
  Metrics,
  SecurityOptions,
  SafeClientOptions,
  Cookie,
  CookieOptions,
  CookieJar,
  NodeAgentOptions,
  NodeSslOptions,
  StreamOptions,
  RetryPluginOptions,
  CachePluginOptions,
  RateLimitPluginOptions,
  CircuitBreakerPluginOptions,
  DedupePluginOptions,
  MetricsPluginOptions,
  CircuitBreakerInfo,
  RateLimitInfo,
  DedupeEntry,
  KeyGeneratorOptions,
  BasePluginOptions,
  PluginHooks,
  PluginImplementation,
  PerformanceMetrics,
  BuildOptions,
  BundleAnalysis,
  OptimizationConfig,
} from './types';

// Error exports
export {
  // Base error classes
  BaseError,
  BaseHttpError,
  BaseAbortError,
  // HTTP error classes
  ClientError,
  ServerError,
  NetworkError,
  // Abort error classes
  TimeoutError,
  // Other error classes
  RetryError,
  ValidationError,
  ConfigurationError,
  RateLimitError,
  CircuitBreakerError,
  SecurityError,
  // Legacy error classes (deprecated)
  AdvancedClientFetchError,
  AdvancedClientFetchAbortError,
  // Error utility functions
  isHttpError,
  isAbortError,
  isTimeoutError,
  isNetworkError,
  isRetryError,
  isValidationError,
  isConfigurationError,
  isRateLimitError,
  isCircuitBreakerError,
  isSecurityError,
  // Axios compatibility
  AxiosError,
} from './errors';

// Cancel Token exports
export {
  CancelToken,
  CancelError,
  isCancel,
  raceCancelTokens,
  timeoutCancelToken,
  type CancelTokenSource,
  type CancelTokenStatic,
  type CancelToken as CancelTokenInterface,
} from './cancel-token';

// Utility exports
export {
  isPlainObject,
  isURL,
  isHeaders,
  isIdempotentMethod,
  buildURL,
  isWithinBaseURL,
  attachResponseCleanup,
  copyResponseMeta,
  mergeHeaders,
  normalizeBody,
  getBodySize,
  getBodyKey,
  isReadableStream,
  registerRequestBody,
  getRegisteredRequestBody,
  generateRequestId,
  deepMerge,
  sleep,
  calculateBackoffDelay,
  parseRetryAfter,
  parseHttpDate,
  isAbsoluteURL,
  getContentType,
  isJSONResponse,
  isTextResponse,
  safeJSONParse,
  cloneRequest,
  getRequestSize,
  getResponseSize,
  isRetryableError,
  isRetryableResponse,
  calculateRetryDelay,
  waitForRetry,
  createAttemptSignal,
  createKeyGenerator,
  hashKey,
  defaultKeyGenerator,
  simpleKeyGenerator,
  bodyAwareKeyGenerator,
  headerAwareKeyGenerator,
} from './utils';

// Performance optimization exports
export {
  ObjectPool,
  headersPool,
  urlPool,
  requestPool,
  responsePool,
  errorPool,
  mapPool,
  setPool,
  arrayPool,
  getHeaders,
  releaseHeaders,
  getURL,
  releaseURL,
  getMap,
  releaseMap,
  getSet,
  releaseSet,
  getArray,
  releaseArray,
  clearAllPools,
} from './object-pool';

export {
  intern,
  internStrings,
  internObjectKeys,
  internHeaders,
  clearStringCache,
  getStringCacheStats,
  HTTP_METHODS,
  COMMON_HEADERS,
  CONTENT_TYPES,
  RESPONSE_TYPES,
} from './string-intern';

export {
  lazyLoad,
  lazyLoadAsync,
  lazyLoadWithCleanup,
  clearLazyCache,
  removeFromLazyCache,
  getLazyCacheStats,
  lazyLoaders,
  createLazyLoader,
} from './lazy-loading';

// Security exports
export {
  isPrivateIP,
  isLocalhost,
  isSafeUrl,
  isIPAddress,
  isDisallowedAddress,
  validateUrlForSSRF,
  cleanHopByHopHeaders,
  blockDangerousHeaders,
  createSSRFProtection,
  createRedirectSecurity,
  createSecurityMiddleware,
  createComprehensiveSecurity,
  createEnhancedSecurity,
  createSafeClient,
  createSecurityGuards,
  DEFAULT_SENSITIVE_HEADERS,
  type SecurityViolation,
} from './security';

// Cookie management exports
export {
  parseCookies,
  formatCookies,
  parseCookie,
  formatCookie,
  createCookieJar,
  createCookieMiddleware,
  createDomainCookieMiddleware,
  splitSetCookieHeader,
  getSetCookies,
  MemoryCookieJar,
  type MemoryCookieJarOptions,
} from './cookie-manager';

// Bounded SSE & NDJSON streaming exports
export {
  parseSSEStream,
  parseNDJSONStream,
  type SSEEvent,
  type SSEParseOptions,
  type NDJSONParseOptions,
} from './streaming';

// Connect-time (DNS-rebinding safe) SSRF guard for Node.js sockets
export {
  createSafeLookup,
  type SafeLookup,
  type SafeLookupOptions,
  type LookupAddress,
  type LookupCallback,
  type LookupFunction,
  type LookupOptions,
  type NodeLikeError,
} from './dns-guard';

// AI agent tool & Node DNS resolver exports
export {
  createNodeDnsResolver,
  createSafeFetchTool,
  stripHtmlToText,
  toAnthropicTool,
  toOpenAITool,
  toAISDKTool,
  isSafeFetchToolError,
  toSafeFetchToolError,
  type AISDKToolLike,
  type SafeFetchToolErrorCode,
  type SafeFetchToolErrorResult,
  type ToolDefinitionLike,
  type AnthropicToolDefinition,
  type OpenAIToolDefinition,
  type NodeDnsResolverOptions,
  type SafeFetchToolOptions,
  type SafeFetchToolInput,
  type SafeFetchToolCallOptions,
  type SafeFetchToolResult,
  type SafeFetchTool,
} from './agent-tool';

// In-memory transport for tests/demos
export {
  createMockTransport,
  type MockTransport,
  type MockRoute,
  type MockReply,
} from './mock-transport';
