/**
 * Core types for Advanced Client Fetch client
 */

// Re-export Web API types for convenience
export type Headers = globalThis.Headers;
export type Request = globalThis.Request;
export type Response = globalThis.Response;
export type AbortSignal = globalThis.AbortSignal;
export type RequestInit = globalThis.RequestInit;
export type ResponseInit = globalThis.ResponseInit;
export type AbortController = globalThis.AbortController;

// Base storage interfaces
export interface BaseStorage<T = unknown> {
  get(key: string): Promise<T | undefined>;
  set(key: string, value: T, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  has(key: string): Promise<boolean>;
}

export interface TimedStorage<T> extends BaseStorage<T> {
  increment(key: string, window: number): Promise<T>;
  reset(key: string): Promise<void>;
}

export interface CountableStorage<T> extends BaseStorage<T> {
  increment(key: string): Promise<number>;
  decrement(key: string): Promise<number>;
  getCount(key: string): Promise<number>;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
export type ResponseType = "json" | "text" | "blob" | "arrayBuffer" | "stream" | "document";

// Context interface
export interface Context {
  request: Request;
  response?: Response;
  error?: Error;
  retryCount?: number;
  startTime?: number;
  endTime?: number;
  metadata?: Record<string, unknown>;
  // Legacy properties for backward compatibility
  req: Request;
  res?: Response;
  signal: AbortSignal;
  meta: Record<string, any>;
  state: Record<string, any>;
}

// Plugin interface
export interface Plugin {
  name: string;
  priority?: number;
  enabled?: boolean;
  condition?: (context: Context) => boolean;
  timeout?: number;
  retries?: number;
  message?: string;
}

// Progress event interface
export interface ProgressEvent {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  percent?: number;
}

// Proxy configuration
export interface ProxyConfig {
  host: string;
  port: number;
  auth?: {
    username: string;
    password: string;
  };
  protocol?: "http" | "https";
}

// Transitional options
export interface TransitionalOptions {
  silentJSONParsing?: boolean;
  forcedJSONParsing?: boolean;
  clarifyTimeoutError?: boolean;
}

// Environment options
export interface EnvironmentOptions {
  FormData?: any;
}

// Form serializer options
export interface FormSerializerOptions {
  visitor?: (value: any, key: string, path: string, helpers: any) => any;
  dots?: boolean;
  metaTokens?: boolean;
  indexes?: boolean;
}

// Core request/response types
export interface RequestOptions {
  /** Request URL (can be relative if baseURL is set) */
  url: string | URL;
  /** HTTP method */
  method?: HttpMethod;
  /** Request headers */
  headers?: Record<string, string> | Headers;
  /** Query parameters: arrays repeat the key, dates are sent as ISO 8601, plain objects as JSON */
  query?: Record<
    string,
    | string
    | number
    | boolean
    | Date
    | readonly unknown[]
    | Record<string, unknown>
    | null
    | undefined
  >;
  /**
   * Request body. Plain objects/arrays are JSON-encoded; strings, Blob, FormData,
   * URLSearchParams, ArrayBuffer, typed arrays / Buffer / DataView, ReadableStream and Node.js
   * readable streams are sent as-is.
   */
  body?: BodyInit | string | number | boolean | object | null;
  /** AbortSignal for request cancellation */
  signal?: AbortSignal;
  /** Total timeout in milliseconds */
  timeout?: number;
  /** Expected response type */
  responseType?: ResponseType;
  /** Custom metadata for plugins */
  meta?: Record<string, any>;
  /**
   * Per-request retry override, read by the `retry()` plugin (exposed as `ctx.meta.retry`).
   * `false` disables retries for this request; an object overrides plugin options.
   * Has no effect unless the retry plugin is installed.
   */
  retry?: boolean | RetryOptions;
  /**
   * Per-request cache override, read by the `cache()` plugin (exposed as `ctx.meta.cache`).
   * `false` bypasses the cache for this request; other values have no effect.
   */
  cache?: boolean | CacheOptions;
  /** Upload progress callback (requires the `progress()` plugin; exposed as `ctx.meta.onUploadProgress`) */
  onUploadProgress?: (progressEvent: ProgressEvent) => void;
  /** Download progress callback (requires the `progress()` plugin; exposed as `ctx.meta.onDownloadProgress`) */
  onDownloadProgress?: (progressEvent: ProgressEvent) => void;
  /** XSRF cookie name (read by the `xsrf()` plugin) */
  xsrfCookieName?: string;
  /** XSRF header name (read by the `xsrf()` plugin) */
  xsrfHeaderName?: string;
  /**
   * @deprecated Has no effect. Fetch has no portable proxy support; configure a proxy-aware
   * `transport` (e.g. undici `ProxyAgent` via `dispatcher`) instead.
   */
  proxy?: ProxyConfig;
  /** @deprecated Has no effect. Use a custom `transport` to control connection pooling. */
  httpAgent?: any;
  /** @deprecated Has no effect. Use a custom `transport` to control connection pooling. */
  httpsAgent?: any;
  /** @deprecated Has no effect. */
  socketPath?: string;
  /** @deprecated Has no effect. */
  family?: 4 | 6;
  /** @deprecated Has no effect. */
  lookup?: any;
  /** @deprecated Has no effect. */
  beforeRedirect?: (options: any, responseDetails: any) => void;
  /**
   * Maximum redirects. Only `0` is honoured by the core client (redirects are not followed and the
   * 3xx response is returned / rejected by `validateStatus`). Other values are delegated to the
   * runtime's fetch implementation; use `createSafeClient` for an enforced per-hop limit.
   */
  maxRedirects?: number;
  /** @deprecated Has no effect; fetch always decompresses supported encodings. */
  decompress?: boolean;
  /** Maximum response body size in bytes (rejects with a `ValidationError` when exceeded) */
  maxContentLength?: number;
  /** Maximum request body size in bytes, checked when the body size is known (rejects with a `ValidationError`) */
  maxBodyLength?: number;
  /** @deprecated Has no effect. */
  transitional?: TransitionalOptions;
  /** @deprecated Has no effect. */
  env?: EnvironmentOptions;
  /** @deprecated Has no effect. */
  formSerializer?: FormSerializerOptions;
  /** @deprecated Has no effect. Use the `rateLimit()` plugin instead. */
  maxRate?: number | [number, number];
  /** @deprecated Has no effect. Use the `rateLimit()` plugin instead. */
  onRateLimit?: (retryAfter: number, options: any) => void;
  /** Called with the raw `Response` after a successful request */
  onResponse?: (response: Response) => void;
  /** Called with the final (typed) error before the request promise rejects */
  onError?: (error: Error) => void;
  /** Include credentials (cookies) on cross-site Fetch requests */
  withCredentials?: boolean;
  /**
   * Per-request override of {@link ClientOptions.allowAbsoluteUrls}.
   */
  allowAbsoluteUrls?: boolean;
  /**
   * Extra `fetch()` init options for this request, shallow-merged over `ClientOptions.fetchOptions`.
   * See {@link FetchOptions}.
   */
  fetchOptions?: FetchOptions;
  /**
   * Validate the parsed response body with any Standard Schema v1 validator (Zod 3.24+, Valibot,
   * ArkType, Effect Schema, ...). On failure the request rejects with a `ValidationError` whose
   * `value` holds the schema issues. On success `data` is the schema's output value.
   * Types are not inferred from the schema: pass the type argument, e.g. `get<z.infer<typeof S>>()`.
   */
  schema?: StandardSchemaV1;
}

/**
 * Minimal structural type of a Standard Schema v1 validator (https://standardschema.dev).
 * Declared here so the package keeps zero dependencies.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown
    ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

/** Result of a Standard Schema v1 `validate()` call */
export type StandardSchemaV1Result<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | {
      readonly issues: ReadonlyArray<{
        readonly message: string;
        readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
      }>;
    };

/**
 * Response envelope resolved by every `Client` method.
 * `data` holds the parsed body (JSON, text, Blob, ArrayBuffer, stream or raw Response).
 */
export interface ClientResponse<T = any> {
  /** Parsed response body */
  data: T;
  /** HTTP status code */
  status: number;
  /** HTTP status text */
  statusText: string;
  /** Response headers as a plain object (lower-cased names) */
  headers: Record<string, string>;
  /** The final `Request` that was sent (alias of `request`, kept for axios-style access) */
  config: Request;
  /** The final `Request` that was sent */
  request: Request;
  /** Request metadata (requestId, timings, plugin meta) */
  meta: Record<string, any>;
}

type ClientResult<T> = Promise<ClientResponse<T>>;

// Client types
/**
 * HTTP client. Every method resolves to a {@link ClientResponse} envelope; the parsed body is in
 * `.data`. (Up to 1.5.0 the methods were typed as `Promise<T>` although the runtime value was
 * always the envelope.)
 */
import type { NDJSONParseOptions, SSEEvent, SSEParseOptions } from "./streaming";

export interface SSERequestOptions
  extends Omit<RequestOptions, "url" | "responseType">,
    SSEParseOptions {}

export interface NDJSONRequestOptions
  extends Omit<RequestOptions, "url" | "responseType">,
    NDJSONParseOptions {}

export interface Client {
  <T = any>(options: RequestOptions): ClientResult<T>;
  request<T = any>(options: RequestOptions): ClientResult<T>;
  get<T = any>(url: string, options?: Omit<RequestOptions, "url" | "method">): ClientResult<T>;
  post<T = any>(
    url: string,
    data?: unknown,
    options?: Omit<RequestOptions, "url" | "method" | "body">
  ): ClientResult<T>;
  put<T = any>(
    url: string,
    data?: unknown,
    options?: Omit<RequestOptions, "url" | "method" | "body">
  ): ClientResult<T>;
  patch<T = any>(
    url: string,
    data?: unknown,
    options?: Omit<RequestOptions, "url" | "method" | "body">
  ): ClientResult<T>;
  delete<T = any>(url: string, options?: Omit<RequestOptions, "url" | "method">): ClientResult<T>;
  head<T = any>(url: string, options?: Omit<RequestOptions, "url" | "method">): ClientResult<T>;
  options<T = any>(url: string, options?: Omit<RequestOptions, "url" | "method">): ClientResult<T>;
  json<T = any>(
    url: string,
    options?: Omit<RequestOptions, "url" | "responseType">
  ): ClientResult<T>;
  text<T = string>(
    url: string,
    options?: Omit<RequestOptions, "url" | "responseType">
  ): ClientResult<T>;
  blob<T = Blob>(
    url: string,
    options?: Omit<RequestOptions, "url" | "responseType">
  ): ClientResult<T>;
  arrayBuffer<T = ArrayBuffer>(
    url: string,
    options?: Omit<RequestOptions, "url" | "responseType">
  ): ClientResult<T>;
  stream<T = ReadableStream<Uint8Array> | null>(
    url: string,
    options?: Omit<RequestOptions, "url" | "responseType">
  ): ClientResult<T>;
  sse(url: string, options?: SSERequestOptions): AsyncGenerator<SSEEvent>;
  ndjson<T = unknown>(url: string, options?: NDJSONRequestOptions): AsyncGenerator<T>;
}

export interface ClientOptions {
  /** Base URL for all requests */
  baseURL?: string;
  /**
   * Extra credential header names (case-insensitive), added to `DEFAULT_SENSITIVE_HEADERS`. They are
   * exposed to plugins as `ctx.meta.sensitiveHeaders`: `cache()` / `cacheWithSWR()` do not cache
   * requests carrying them and `dedupe()` keys on a hash of their values. `createSafeClient` also
   * strips them on cross-origin redirects. Example: `sensitiveHeaders: ['x-tenant-token']`.
   */
  sensitiveHeaders?: string[];
  /** Default headers for all requests */
  headers?: Record<string, string>;
  /** Custom transport function */
  transport?: Transport;
  /** Default timeout in ms */
  timeout?: number;
  /** Default AbortSignal */
  signal?: AbortSignal;
  /** Plugin middleware array */
  plugins?: Middleware[];
  /** Request/response interceptors */
  interceptors?: {
    request?: Array<(request: Request) => Request | Promise<Request>>;
    response?: Array<(response: any) => any>;
  };
  /** Query parameter serializer */
  paramsSerializer?: (params: Record<string, any>) => string;
  /** Validate status function */
  validateStatus?: (status: number) => boolean;
  /**
   * Max redirects. Only `0` is enforced by the core client (redirect: 'manual'); other values are
   * left to the runtime's fetch. `createSafeClient` enforces this per hop.
   */
  maxRedirects?: number;
  /** With credentials */
  withCredentials?: boolean;
  /**
   * Enable automatic cookie handling with an in-memory jar (`true`) or a custom `CookieJar`.
   * Intended for server-side runtimes; browsers manage cookies themselves.
   */
  cookies?: boolean | CookieJar;
  /**
   * When `false`, request URLs are always resolved below `baseURL`: absolute, protocol-relative and
   * other-scheme URLs passed to a method are treated as paths. Use it whenever a path can come
   * from user or LLM input, so default headers (e.g. `Authorization`) can never be sent to another
   * host. Default: `true` (an absolute URL replaces `baseURL`, as in axios/fetch).
   */
  allowAbsoluteUrls?: boolean;
  /** Extra `fetch()` init options for every request (see {@link FetchOptions}) */
  fetchOptions?: FetchOptions;
}

/**
 * Extra options forwarded to `fetch(request, fetchOptions)` by the default transport, e.g. an
 * undici `dispatcher` (proxy, connection pool, DNS-pinning `lookup`), `cache`, `mode`, `keepalive`,
 * `priority`, `referrerPolicy`, `integrity`, or framework extensions such as Next.js `next`.
 *
 * Keys the client controls itself (`method`, `headers`, `body`, `signal`, `redirect`) are ignored so
 * that timeouts, abort signals and the SSRF redirect validation cannot be bypassed. Other keys win
 * over the client's own init: e.g. `credentials` here overrides `withCredentials`.
 *
 * Note: a `dispatcher` with its own redirect handling (undici `interceptors.redirect`) follows
 * redirects inside undici, where `createSafeClient` cannot validate the hops; do not combine them.
 */
export type FetchOptions = Omit<
  RequestInit,
  "method" | "headers" | "body" | "signal" | "redirect"
> & {
  /** Node.js / undici dispatcher (e.g. `new Agent({ connect: { lookup: createSafeLookup() } })`) */
  dispatcher?: unknown;
  [key: string]: unknown;
};

// Transport and middleware types
export interface Transport {
  /**
   * @param request - the fully prepared Request
   * @param fetchOptions - merged client/request `fetchOptions` (may be undefined). Custom transports
   *   may ignore it.
   */
  // biome-ignore lint/style/useShorthandFunctionType: an interface, so that its docs show on hover
  (request: Request, fetchOptions?: FetchOptions): Promise<Response>;
}

/**
 * Continue the middleware chain. Plugins may pass a forked context (`{ ...ctx, signal }`) to run
 * the rest of the chain and the transport on that copy instead of the caller's context (used by
 * `dedupe()` and `cacheWithSWR()` so background/shared work never mutates a caller's context).
 */
export type Next = (ctx?: Context) => Promise<void>;

export type Middleware = (ctx: Context, next: Next) => Promise<void>;

export interface Interceptor {
  request?: (config: RequestOptions) => RequestOptions | Promise<RequestOptions>;
  response?: (response: Response) => Response | Promise<Response>;
  error?: (error: Error) => Error | Promise<Error>;
}

// Retry types
export interface RetryOptions {
  /** Number of retry attempts */
  retries?: number;
  /** HTTP methods that can be retried */
  methods?: HttpMethod[];
  /** Minimum delay between retries in ms */
  minDelay?: number;
  /** Maximum delay between retries in ms */
  maxDelay?: number;
  /** Exponential backoff factor */
  factor?: number;
  /** Add jitter to prevent thundering herd */
  jitter?: boolean;
  /**
   * Per-attempt timeout in ms, until the response headers arrive. It does not bound reading the
   * body: use `totalTimeout`, the client `timeout` or the `timeout()` plugin for that.
   */
  timeoutPerAttempt?: number;
  /** Total timeout for all attempts in ms */
  totalTimeout?: number;
  /** Respect Retry-After header */
  respectRetryAfter?: boolean;
  /** Cap for Retry-After header in ms */
  retryAfterCap?: number;
  /** Custom retry condition */
  retryOn?: (error: Error | Response) => boolean;
  /** Retry callback */
  onRetry?: (info: RetryInfo) => void;
}

export interface RetryInfo {
  attempt: number;
  delay: number;
  error?: Error;
  response?: Response;
  totalAttempts: number;
}

// Cache types
export interface CacheOptions {
  /** Cache TTL in ms */
  ttl?: number;
  /** Cache key generator (default: method and URL); same as `keyGenerator` */
  key?: (request: Request) => string;
  /** Cache storage implementation */
  storage?: CacheStorage;
  /** @deprecated No effect: `Cache-Control` / `Vary` response headers are always respected. */
  respectHeaders?: boolean;
  /** Stale-while-revalidate support */
  staleWhileRevalidate?: boolean;
}

export interface CacheStorage extends BaseStorage<Response> {
  // CacheStorage now extends BaseStorage<Response>
  // All methods are inherited from BaseStorage
}

// Error types - Moved to errors.ts as classes
// These interfaces are now replaced by concrete error classes

// Metrics types
export interface Metrics {
  url: string;
  method: string;
  status?: number;
  startTime: number;
  endTime?: number;
  duration?: number;
  retries: number;
  requestSize?: number;
  responseSize?: number;
  cacheHit?: boolean;
  error?: string;
}

// Security types
export interface SecurityViolation {
  type: "ssrf" | "redirect" | "header" | "size" | "rate_limit" | "validator";
  message: string;
  url?: string;
  headers?: Record<string, string>;
  size?: number;
  maxSize?: number;
  timestamp: number;
}

export interface SecurityOptions {
  /**
   * Only allow these hosts. `example.com` matches the host and its subdomains, `*.example.com` only
   * the subdomains, `example.com:8443` only that port, `*` every host.
   */
  allowedHosts?: string[];
  /** Block these hosts (same patterns as `allowedHosts`; a block wins over an allow) */
  blockedHosts?: string[];
  /** Allowed URL protocols (default: ['http:', 'https:']) */
  allowedProtocols?: string[];
  /** Request headers that are stripped before sending (case-insensitive); a 'header' violation is reported */
  blockedHeaders?: string[];
  /** Validate every redirect hop (default: true) */
  validateRedirects?: boolean;
  /** Maximum redirect hops (default: 5) */
  maxRedirects?: number;
  /** Maximum request body size in bytes (Content-Length or the known body size; streams and `FormData` without a Content-Length are not measured) */
  maxRequestSize?: number;
  /** Maximum response body size in bytes (Content-Length check plus streaming byte count) */
  maxResponseSize?: number;
  /** Alias of `maxRequestSize` (the smaller of the two wins) */
  maxBodySize?: number;
  /** Allow private / reserved IP addresses other than loopback (RFC 1918, link-local, ULA, ...) */
  allowPrivateIPs?: boolean;
  /**
   * Allow loopback / unspecified hosts: `localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`,
   * `::`. Independent of `allowPrivateIPs` (since 1.8.0; before, `127.0.0.1` also needed
   * `allowPrivateIPs`).
   */
  allowLocalhost?: boolean;
  /** Enable a per-host sliding-window rate limit inside the security middleware */
  enableRateLimiting?: boolean;
  /** Rate limit window in ms (default: 60000) */
  rateLimitWindow?: number;
  /** Max requests per window (default: 100) */
  rateLimitMax?: number;
  /** Called for every detected violation */
  onSecurityViolation?: (violation: SecurityViolation) => void;
  /** Extra async validators; returning `false` rejects the request with a `SecurityError` */
  customValidators?: Array<(ctx: Context) => Promise<boolean> | boolean>;
  /**
   * Optional DNS resolution hook. When provided, the hostname of the initial URL and of every
   * redirect hop is resolved and *every* returned address must pass the private/localhost checks.
   *
   * Without this hook only IP-literal hostnames are checked: a public hostname that resolves to a
   * private address (or DNS rebinding) is NOT detected. Note that even with the hook there is a
   * time-of-check/time-of-use gap, because fetch performs its own DNS lookup; for full protection
   * pin the resolved address in a custom transport/agent.
   *
   * Example (Node): `resolveHost: async (h) => (await dns.promises.lookup(h, { all: true })).map(a => a.address)`
   */
  resolveHost?: (hostname: string) => Promise<string[]>;
  /**
   * Extra request headers removed when a redirect goes to another origin (case-insensitive).
   * They are added to `DEFAULT_SENSITIVE_HEADERS` (`authorization`, `cookie`,
   * `proxy-authorization`, `x-api-key`, `api-key`, `x-auth-token`, `x-access-token`,
   * `x-goog-api-key`, `x-csrf-token`, `x-xsrf-token`, `private-token`, `x-amz-security-token`),
   * which are always stripped. Example: `sensitiveHeaders: ['x-my-token']`.
   */
  sensitiveHeaders?: string[];
  /**
   * Reject redirects from `https:` to `http:` (as browsers' mixed-content rules and curl's
   * `--proto-redir =https` do). Default: `false`.
   */
  blockHttpsDowngrade?: boolean;
}

export interface SafeClientOptions extends ClientOptions, SecurityOptions {
  /** Optional nested security configuration merged over top-level SecurityOptions */
  security?: SecurityOptions;
}

// Cookie types
export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: Date;
  maxAge?: number;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "strict" | "lax" | "none";
}

export interface CookieOptions {
  domain?: string;
  path?: string;
  expires?: Date;
  maxAge?: number;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "strict" | "lax" | "none";
}

export interface CookieJar {
  get(url: string): Promise<string>;
  set(url: string, cookie: string): Promise<void>;
  delete(url: string, name: string): Promise<void>;
  clear(): Promise<void>;
}

// Node.js specific types
export interface NodeAgentOptions {
  keepAlive?: boolean;
  maxSockets?: number;
  maxFreeSockets?: number;
  timeout?: number;
  freeSocketTimeout?: number;
}

export interface NodeSslOptions {
  rejectUnauthorized?: boolean;
  cert?: string;
  key?: string;
  ca?: string;
}

// Stream types
export interface StreamOptions {
  highWaterMark?: number;
  encoding?: string;
  objectMode?: boolean;
}

// Plugin specific types
export interface RetryPluginOptions extends BasePluginOptions {
  retries?: number;
  minDelay?: number;
  maxDelay?: number;
  factor?: number;
  jitter?: boolean;
  respectRetryAfter?: boolean;
  retryOn?: (error: Error | Response) => boolean;
  onRetry?: (info: RetryInfo) => void;
}

export interface CachePluginOptions extends BasePluginOptions {
  ttl?: number;
  keyGenerator?: (req: Request) => string;
  storage?: CacheStorage;
  staleWhileRevalidate?: boolean;
  onCacheHit?: (key: string) => void;
  onCacheMiss?: (key: string) => void;
}

export interface RateLimitPluginOptions extends BasePluginOptions {
  requests: number;
  window: number;
  keyGenerator?: (req: Request) => string;
  onLimitReached?: (key: string, limit: number) => void;
}

export interface CircuitBreakerPluginOptions extends BasePluginOptions {
  failureThreshold: number;
  window: number;
  resetTimeout: number;
  keyGenerator?: (req: Request) => string;
  onStateChange?: (key: string, state: CircuitBreakerState, failures: number) => void;
}

export interface DedupePluginOptions extends BasePluginOptions {
  /** Cache completed responses for this many ms (default: 0 = only share in-flight requests) */
  maxAge?: number;
  maxPending?: number;
  /** Methods eligible for deduplication (default: GET, HEAD, OPTIONS) */
  methods?: HttpMethod[];
  keyGenerator?: (req: Request) => string;
  onDedupe?: (key: string) => void;
}

export interface MetricsPluginOptions extends BasePluginOptions {
  onMetrics?: (data: Metrics) => void;
  sampling?: number;
  formatter?: (data: Metrics) => string;
}

// Circuit breaker types
export type CircuitBreakerState = "closed" | "open" | "half-open";

export interface CircuitBreakerInfo {
  state: CircuitBreakerState;
  failures: number;
  lastFailureTime?: number;
  nextAttemptTime?: number;
}

// Rate limit types
export interface RateLimitInfo {
  limit: number;
  remaining: number;
  reset: number;
  retryAfter?: number;
}

// Dedupe types
export interface DedupeEntry {
  promise: Promise<Response>;
  timestamp: number;
}

// Key Generator types
export interface KeyGeneratorOptions {
  /** Include HTTP method in key */
  includeMethod?: boolean;
  /** Include request body in key */
  includeBody?: boolean;
  /** Include specific headers in key */
  includeHeaders?: string[];
  /** Include all headers in key */
  includeAllHeaders?: boolean;
  /**
   * How the key is hashed (default: `'fnv'`, a fast non-cryptographic 64-bit hash). Use `'sha256'`
   * when it matters that nobody can construct two inputs with the same key.
   */
  hashAlgorithm?: "fnv" | "md5" | "sha256" | "base64" | "none";
  /** Custom key prefix */
  prefix?: string;
  /** Custom key suffix */
  suffix?: string;
  /** Include query parameters */
  includeQuery?: boolean;
  /** Include URL fragment */
  includeFragment?: boolean;
}

// Plugin Factory types
export interface BasePluginOptions {
  /** Enable/disable the plugin */
  enabled?: boolean;
  /** Plugin name for debugging */
  name?: string;
  /** Plugin priority (higher = earlier execution) */
  priority?: number;
  /** Condition function to determine if plugin should run */
  condition?: (context: Context) => boolean;
  /** Plugin timeout in milliseconds */
  timeout?: number;
  /** Number of retries for plugin operations */
  retries?: number;
  /** Custom error message */
  message?: string;
}

export interface PluginHooks {
  /** Called before the plugin executes */
  onBefore?: (ctx: Context) => void | Promise<void>;
  /** Called after the plugin executes successfully */
  onAfter?: (ctx: Context) => void | Promise<void>;
  /** Called when the plugin encounters an error */
  onError?: (error: Error, ctx: Context) => void | Promise<void>;
  /** Called when the plugin is disabled */
  onDisabled?: (ctx: Context) => void | Promise<void>;
}

// Performance types
export interface PerformanceMetrics {
  name: string;
  startTime: number;
  endTime: number;
  duration: number;
  timestamp: number;
}

// Build types
export interface BuildOptions {
  minify?: boolean;
  treeShaking?: boolean;
  codeSplitting?: boolean;
  compression?: boolean;
  sourceMap?: boolean;
  target?: string;
  format?: "esm" | "cjs" | "umd";
}

export interface BundleAnalysis {
  totalSize: number;
  totalModules: number;
  averageSize: number;
  medianSize: number;
  largestModules: Array<{ name: string; size: number; dependencies: string[] }>;
  sizeDistribution: {
    small: number;
    medium: number;
    large: number;
    xlarge: number;
  };
  dependencyGraph: Map<string, string[]>;
}

export interface OptimizationConfig {
  minify?: boolean;
  treeShaking?: boolean;
  codeSplitting?: boolean;
  compression?: boolean;
}

export type PluginImplementation<T extends BasePluginOptions> = (
  config: T,
  ctx: Context,
  next: () => Promise<void>
) => Promise<void>;
