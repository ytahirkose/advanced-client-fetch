# API Reference

Install `advanced-client-fetch` (core) — plugins and presets are exported from the
`advanced-client-fetch/all` entry point. The Axios layer is the separate
`advanced-client-fetch-axios-adapter` package.

## Core API (`advanced-client-fetch`)

### `createClient(options)`

```typescript
import { createClient } from 'advanced-client-fetch';

const client = createClient({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  plugins: [],
  headers: { 'User-Agent': 'MyApp/1.0' }
});
```

#### Client options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `baseURL` | `string` | - | Base URL for relative request URLs |
| `timeout` | `number` | `0` (none) | Request timeout in ms |
| `plugins` | `Middleware[]` | `[]` | Middleware chain (outermost first) |
| `headers` | `Record<string, string>` | `{}` | Default headers |
| `signal` | `AbortSignal` | - | Default abort signal |
| `transport` | `(req: Request, fetchOptions?) => Promise<Response>` | `fetch` | Transport function |
| `fetchOptions` | `FetchOptions` | - | Extra `fetch()` init (`dispatcher`, `cache`, `keepalive`, ...); `method`/`headers`/`body`/`signal`/`redirect` are ignored |
| `allowAbsoluteUrls` | `boolean` | `true` | `false` keeps every request URL below `baseURL` |
| `paramsSerializer` | `(params) => string` | URLSearchParams | Query serializer |
| `validateStatus` | `(status) => boolean` | `2xx` | Which statuses resolve |
| `withCredentials` | `boolean` | `false` | `credentials: 'include'` |
| `interceptors` | `{ request?, response? }` | - | Request (`Request` → `Request`) / response (envelope → envelope) interceptors |
| `cookies` | `boolean \| CookieJar` | `false` | Automatic cookie jar (server-side) |
| `maxRedirects` | `number` | - | Only `0` is enforced by the core (don't follow redirects) |

### HTTP methods

`client(options)`, `client.request(options)`, `get`, `delete`, `head`, `options` (`(url, options?)`),
`post`, `put`, `patch` (`(url, data?, options?)`), and `json`, `text`, `blob`, `arrayBuffer`,
`stream` (force a `responseType`), and the async generators `sse(url, options?)` /
`ndjson<T>(url, options?)` (bounded SSE / NDJSON parsing; accept every request option plus
`maxEventBytes` / `maxLineBytes`, `maxEvents`, `stopOnDone`, `ignoreInvalidLines`).

Every method resolves to a `ClientResponse<T>`:

```typescript
interface ClientResponse<T = any> {
  data: T;                          // parsed body
  status: number;
  statusText: string;
  headers: Record<string, string>;
  request: Request;                 // final request sent (also as `config`)
  config: Request;
  meta: Record<string, any>;        // requestId, timings, plugin metadata (e.g. cacheHit)
}

const { data } = await client.get<User[]>('/users', { query: { page: 1 } });
```

### Request options

| Option | Type | Description |
|--------|------|-------------|
| `headers` | `Record<string, string> \| Headers` | Request headers |
| `query` | `Record<string, ...>` | Query parameters |
| `body` | `any` | Objects/arrays → JSON; strings, Blob, FormData, URLSearchParams, ArrayBuffer, typed arrays, DataView, ReadableStream sent as-is |
| `timeout` | `number` | Request timeout |
| `signal` | `AbortSignal` | Abort signal |
| `responseType` | `'json' \| 'text' \| 'blob' \| 'arrayBuffer' \| 'stream' \| 'document'` | Default: auto by content-type |
| `maxContentLength` / `maxBodyLength` | `number` | Response / request byte limits (`ValidationError`) |
| `maxRedirects` | `number` | `0` disables redirect following |
| `onResponse` / `onError` | callbacks | Raw `Response` after success / final error before rejection |
| `retry` / `cache` | `false \| options` | Per-request overrides read by the `retry()` / `cache()` plugins |
| `onUploadProgress` / `onDownloadProgress` | callbacks | Used by the `progress()` plugin |
| `xsrfCookieName` / `xsrfHeaderName` | `string` | Used by the `xsrf()` plugin |
| `meta` | `Record<string, any>` | Custom metadata exposed as `ctx.meta` |
| `schema` | `StandardSchemaV1` | Validate the parsed body (Zod, Valibot, ArkType, ...); `ValidationError` with `field: 'schema'` on failure |
| `fetchOptions` | `FetchOptions` | Merged over the client `fetchOptions` |
| `allowAbsoluteUrls` | `boolean` | Per-request override |

`proxy`, `httpAgent`, `httpsAgent`, `socketPath`, `family`, `lookup`, `beforeRedirect`, `decompress`,
`transitional`, `env`, `formSerializer`, `maxRate`, `onRateLimit` are `@deprecated` and have no effect.

### Error handling

```typescript
import {
  isHttpError,
  isNetworkError,
  isTimeoutError,
  isSecurityError,
  ClientError
} from 'advanced-client-fetch';

try {
  await client.get('/api/data');
} catch (error) {
  if (isHttpError(error)) {
    console.log(error.status, error.data); // data = parsed error body
  } else if (isTimeoutError(error)) {
    // client timeout or TimeoutError
  } else if (isNetworkError(error)) {
    // transport failure (error.cause holds the original error)
  } else if (isSecurityError(error)) {
    console.log(error.type, error.url); // 'ssrf' | 'redirect' | 'header' | 'size' | 'validator'
  }
}
```

| Class | When |
|-------|------|
| `ClientError` / `ServerError` | 4xx / 5xx (with `status`, `response`, `data`) |
| `NetworkError` | transport threw |
| `AdvancedClientFetchAbortError` | abort (`reason: 'aborted'`) or client timeout (`reason: 'timeout'`) |
| `TimeoutError` | `timeout()` plugin / retry `timeoutPerAttempt` |
| `ValidationError` | invalid URL/request, `maxContentLength`, `maxBodyLength`, `schema` failure, invalid NDJSON line |
| `SecurityError` | SSRF (incl. connections refused by `createSafeLookup`), redirect, size, header, custom validator violations |
| `RateLimitError` | `rateLimit()` plugin / security rate limit (`retryAfter`, `limit`) |
| `CircuitBreakerError` | open circuit (`state`, `failureCount`, `nextAttempt`) |

Library errors are passed through unchanged; other errors thrown by your middleware are rethrown as-is.

### Security

- `createSafeClient(options)` — client with SSRF guard + redirect-hop validation (see GUIDE).
- `createSSRFProtection(options)`, `createSecurityGuards(options)`, `createSecurityMiddleware(options)`.
- `isSafeUrl(url, options?)` / `validateUrlForSSRF(url, options?)`, `isPrivateIP(ip)`, `isLocalhost(host)`,
  `isIPAddress(value)`, `isDisallowedAddress(host, { allowPrivateIPs?, allowLocalhost? })`.
- `createSafeLookup(options?)` — Node.js connect-time guard (`dns.lookup`-compatible) for undici
  `Agent({ connect: { lookup } })` / `http(s).Agent({ lookup })`. Options: `allowPrivateIPs`,
  `allowLocalhost`, `isAllowed(address, family, hostname)`, `onBlocked(info)`, `lookup` (custom
  resolver). Blocked connections fail with `code: 'ESSRF'` (`SecurityError` through the client).
- `createNodeDnsResolver({ ttlMs?, maxEntries? })` — `resolveHost` implementation (Node.js).
- `SecurityOptions.resolveHost?: (hostname) => Promise<string[]>` enables DNS checks; without it
  only IP-literal hosts are validated.
- `createRedirectSecurity()` strips spoofable headers (Host, Origin, Referer, X-Forwarded-*, ...);
  it does **not** validate redirects.
- `cleanHopByHopHeaders`, `blockDangerousHeaders`.

### AI agent tools

- `createSafeFetchTool(options?)` → `{ name, description, inputSchema, execute(input, { signal?, abortSignal? }?) }`.
  Options: every `createSafeClient` option plus `name`, `description`, `maxBytes` (2 MiB), `timeoutMs`
  (15000, covers the body), `maxChars` (20000), `stripHtml` (true). Result:
  `{ url, status, contentType, text, truncated, bytesRead }`.
- `toAnthropicTool(tool)` → `{ name, description, input_schema }`.
- `toOpenAITool(tool, { strict? })` → `{ type: 'function', function: { name, description, parameters, strict? } }`.
- `stripHtmlToText(html)` — linear-time HTML → text.
- `parseSSEStream(stream, options?)`, `parseNDJSONStream(stream, options?)` — standalone bounded parsers.

### Cookies

```typescript
import { createCookieJar, createCookieMiddleware } from 'advanced-client-fetch';

const jar = createCookieJar();
const client = createClient({ cookies: jar }); // or plugins: [createCookieMiddleware(jar)]
const cookieHeader = await jar.get('https://example.com/'); // jar methods are async
```

### Utilities

`buildURL(baseURL, url, query?, serializer?, allowAbsoluteUrls = true)`, `mergeHeaders(...sources)`, `normalizeBody`,
`getRequestSize`, `getBodySize`, `calculateBackoffDelay`, `parseRetryAfter`, `sleep`,
`createKeyGenerator`, `hashKey(key, 'fnv' | 'md5' | 'sha256' | 'base64' | 'none')` (`'md5'` and
`'sha256'` are legacy aliases of the same non-cryptographic FNV-1a hash), `combineSignals`,
`combineSignalsWithCleanup`, `combineTimeoutAndSignal`, `VERSION`.

## Plugin API (`advanced-client-fetch/all`)

### `retry(options)`

| Option | Default | Description |
|--------|---------|-------------|
| `retries` | `3` | Retry attempts |
| `methods` | `['GET','HEAD','OPTIONS']` | Retried methods (`retryIdempotent`, `retryAll` presets) |
| `minDelay` / `maxDelay` / `factor` | `100` / `2000` / `2` | Exponential backoff |
| `jitter` | `true` | Full jitter (same as `calculateBackoffDelay`) |
| `retryStatusCodes` | `[408,429,500,502,503,504]` | Responses that trigger a retry |
| `respectRetryAfter` / `retryAfterCap` | `true` / `maxDelay` | Honour `Retry-After`, capped |
| `timeoutPerAttempt` | - | Abort and retry slow attempts |
| `totalTimeout` | - | Overall budget across attempts |
| `retryOn(error)` | network/timeout/5xx | Which thrown errors are retried |
| `onRetry(info)` | - | `{ attempt, delay, error?, response?, totalAttempts }` |

### `cache(options)` / `cacheWithSWR(options)`

| Option | Default | Description |
|--------|---------|-------------|
| `ttl` | `300000` | TTL in ms (`Cache-Control: max-age` wins) |
| `storage` | `MemoryCacheStorage` | Storage implementation |
| `keyGenerator` | `METHOD:url` | Cache key |
| `cacheAuthenticated` | `false` | Cache requests with `Authorization`/`Cookie` |
| `validateResponse` | `200`/`203`, not `no-store`/`private` (SWR also `no-cache`, `max-age=0`) | Storability check; `206` and `Range` requests are never cached |
| `staleTtl` (SWR) | `ttl` | Extra stale window |
| `revalidate` (SWR) | middleware chain | Custom background fetcher |

### `rateLimit({ requests, window, algorithm?, keyGenerator?, onLimitReached? })`

`algorithm`: `'fixed-window'` (default) or `'sliding-window'`. Rejects with `RateLimitError`.

### `circuitBreaker({ failureThreshold, window, resetTimeout, isFailure?, halfOpenMaxAttempts?, onStateChange? })`

Rejects with `CircuitBreakerError` while open. Default `keyGenerator`: request origin (one circuit per
upstream; use `(req) => req.url` for per-URL). `maxEntries` (default `1000`) bounds storage.

### `dedupe(options)`

| Option | Default | Description |
|--------|---------|-------------|
| `methods` | `['GET','HEAD','OPTIONS']` | Methods whose in-flight requests are shared |
| `maxAge` | `0` | Opt-in reuse of completed responses (safe methods, 2xx only) |
| `maxPending` | `100` | Tracked in-flight requests |
| `keyGenerator` | `defaultDedupeKeyGenerator` | Key (may be async); default = method + URL + hashed `DEDUPE_KEY_HEADERS` (`authorization`, `cookie`, `proxy-authorization`, `x-api-key`, `accept`, `accept-language`) |
| `storage` | `MemoryDedupeStorage` | Completed-response storage + stats (`getDedupeStats`) |
| `onDedupe` | - | Called when a request is shared |

### `metrics({ onMetrics?, sampling?, formatter? })`

Reports `url`, `method`, `status`, `duration`, `retries`, `requestSize`, `responseSize`, `cacheHit`, `error`.

### `progress()`, `xsrf()`, `timeout()`

See the [Guide](./GUIDE.md). `proxy()` and `httpAgents()` are deprecated no-ops (informational only).

## Axios Adapter API (`advanced-client-fetch-axios-adapter`)

```typescript
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';
import { retry } from 'advanced-client-fetch/all';

const axios = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  plugins: [retry()]
});

const response = await axios.get('/users', { params: { page: 1 } });
const created = await axios({ url: '/users', method: 'post', data: { name: 'John' } });
```

Supports `allowAbsoluteUrls: false` (client-wide or per request) and core options such as
`fetchOptions` / `transport`.

Error codes: `ERR_BAD_REQUEST` (4xx), `ERR_BAD_RESPONSE` (5xx), `ERR_NETWORK`, `ECONNABORTED`
(timeout), `ERR_CANCELED`. `error.response.data` holds the parsed body.

## Presets API (`advanced-client-fetch/all`)

```typescript
import {
  createNodeClient,
  createEdgeClient,
  createBrowserClient,
  createDenoClient,
  createBunClient
} from 'advanced-client-fetch/all';

const nodeClient = createNodeClient({ baseURL: 'https://api.example.com' });
```

Preset options: `retry`, `timeout`, `cache` (node), `rateLimit`, `circuitBreaker`, `dedupe`,
`metrics` (each `boolean | options`), `middleware`, plus any `ClientOptions` (use `fetchOptions` for an
undici `dispatcher`/proxy). Options you pass override the defaults of specialised presets such as
`createAPIServerClient`.
