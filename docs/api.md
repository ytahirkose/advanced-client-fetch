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
| `allowAbsoluteUrls` | `boolean` | `true` | `false` resolves every request URL below `baseURL`, path included (`../` → `ValidationError`). With `true`, absolute URLs replace `baseURL`; protocol-relative `//host` is passed through (resolved by the runtime); with `false` it becomes a path below `baseURL` |
| `paramsSerializer` | `(params) => string` | URLSearchParams | Query serializer |
| `validateStatus` | `(status) => boolean` | `2xx` | Which statuses resolve |
| `withCredentials` | `boolean` | `false` | `credentials: 'include'` |
| `interceptors` | `{ request?, response? }` | - | Request (`Request` → `Request`) / response (envelope → envelope) interceptors |
| `cookies` | `boolean \| CookieJar` | `false` | Automatic cookie jar (server-side) |
| `sensitiveHeaders` | `string[]` | - | Extra credential headers (since 1.9.1 on every client): `cache()` does not cache requests with them, `dedupe()` keeps their callers apart (`ctx.meta.sensitiveHeaders`; a request's `meta.sensitiveHeaders` can add names, not remove these); `createSafeClient` also strips them on cross-origin redirects. Trimmed and lower-cased; an invalid name throws `ConfigurationError` at creation |
| `plugins` in presets | `Middleware[]` | `[]` | Kept by every preset (run after the preset middleware) |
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
| `query` | `Record<string, ...>` | Query parameters (arrays repeat the key, `Date` → ISO 8601, objects → JSON; inserted before `#fragment`) |
| `body` | `any` | Objects/arrays → JSON; strings, Blob, FormData, URLSearchParams, ArrayBuffer, typed arrays, DataView, ReadableStream sent as-is |
| `timeout` | `number` | Request timeout |
| `signal` | `AbortSignal` | Abort signal |
| `responseType` | `'json' \| 'text' \| 'blob' \| 'arrayBuffer' \| 'stream' \| 'document'` | Default: auto by content-type |
| `maxContentLength` / `maxBodyLength` | `number` | Response / request byte limits (`ValidationError`) |
| `maxRedirects` | `number` | `0` disables redirect following |
| `onResponse` / `onError` | callbacks | Raw `Response` after success / final error before rejection |
| `retry` | `false \| options` | Overrides the `retry()` plugin for this request |
| `cache` | `false` | Skips the `cache()` / `cacheWithSWR()` plugin for this request |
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
| `ValidationError` | invalid URL/request (incl. a path escaping `baseURL` with `allowAbsoluteUrls: false`), `maxContentLength`, `maxBodyLength`, `schema` failure, invalid NDJSON line |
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
  `Agent({ connect: { lookup } })` (undici 7 on Node.js 22 and 24) / `http(s).Agent({ lookup })`. Options: `allowPrivateIPs`,
  `allowLocalhost`, `isAllowed(address, family, hostname)`, `onBlocked(info)`, `lookup` (custom
  resolver). Blocked connections fail with `code: 'ESSRF'` (`SecurityError` through the client).
- `createNodeDnsResolver({ ttlMs?, maxEntries? })` — `resolveHost` implementation (Node.js).
- `SecurityOptions.resolveHost?: (hostname) => Promise<string[]>` enables DNS checks; without it
  only IP-literal hosts are validated (`createSafeFetchTool` sets it by default on Node.js / Bun / Deno).
- `SecurityOptions.sensitiveHeaders?: string[]` — extra headers removed on cross-origin redirects, added
  to `DEFAULT_SENSITIVE_HEADERS` (always stripped): (`authorization`, `cookie`, `proxy-authorization`, `x-api-key`, `api-key`,
  `x-auth-token`, `x-access-token`, `x-goog-api-key`, `x-csrf-token`, `x-xsrf-token`, `private-token`, `x-amz-security-token`). Redirects whose
  `Location` contains `user:pass@` are rejected.
- `SecurityOptions.blockHttpsDowngrade?: boolean` (default `false`) — reject `https:` → `http:` redirects.
- `createRedirectSecurity()` strips spoofable headers (Host, Origin, Referer, X-Forwarded-*, ...);
  it does **not** validate redirects.
- `cleanHopByHopHeaders`, `blockDangerousHeaders`.

### AI agent tools

- `createSafeFetchTool(options?)` → `{ name, description, inputSchema, execute(input, { signal?, abortSignal? }?) }`.
  Options: every `createSafeClient` option except `timeout` and `maxResponseSize` (use `timeoutMs` /
  `maxBytes`), plus:

  | Option | Default | Description |
  |--------|---------|-------------|
  | `resolveHost` | `createNodeDnsResolver()` on Node.js / Bun / Deno, none elsewhere | DNS check before every request and redirect hop; `false` disables it |
  | `name` / `description` | `'fetch_url'` / built-in | Tool metadata |
  | `maxBytes` | 2 MiB | Response byte cap (streamed bytes counted) |
  | `timeoutMs` | `15000` | Deadline for connection, headers and body |
  | `maxChars` | `20000` | Returned text length |
  | `stripHtml` | `true` | HTML → text |
  | `allowedContentTypes` | all | Content-Type prefixes accepted (e.g. `['text/', 'application/json']`); others are cancelled before the body is read |
  | `allowedDomains` / `blockedDomains` | - | Aliases of `allowedHosts` / `blockedHosts` (`example.com` includes subdomains, `*.example.com` only subdomains, `example.com:8443` one port) |
  | `returnErrors` | `false` | Resolve failures to `{ url, error: { code, message } }` instead of throwing |

  Result: `{ url, status, contentType, text, truncated, bytesRead }` (`SafeFetchToolResult`) or, with
  `returnErrors`, `SafeFetchToolErrorResult` with `code: SafeFetchToolErrorCode` (`'invalid_input' |
  'url_not_allowed' | 'too_large' | 'unsupported_content_type' | 'timeout' | 'aborted' |
  'fetch_failed'`); messages never contain resolved IP addresses.
- `isSafeFetchToolError(value)` — type guard for the failure shape; `toSafeFetchToolError(error, url)`
  maps any error to it.
- `toAnthropicTool(tool)` → `{ name, description, input_schema }`.
- `toOpenAITool(tool, { strict? })` → `{ type: 'function', function: { name, description, parameters, strict? } }`
  (Chat Completions; for the Responses API spread `.function` next to `type`).
- `toAISDKTool(tool, jsonSchema?)` → `{ description, inputSchema, execute(input, { abortSignal? }) }`
  (`AISDKToolLike`) for the Vercel AI SDK `tools` map; pass the SDK's `jsonSchema` helper (no dependency).
- `stripHtmlToText(html)` — linear-time HTML → text.
- `parseSSEStream(stream, options?)`, `parseNDJSONStream(stream, options?)` — standalone bounded parsers.

### Testing (`createMockTransport`)

```typescript
import { createClient, createMockTransport } from 'advanced-client-fetch';

const transport = createMockTransport(
  [
    { method: 'GET', url: '/users/1', reply: { body: { id: 1 } } },   // JSON body
    { url: /\/flaky$/, reply: { status: 503 }, times: 2 },            // first 2 matches only
    { url: (u) => u.pathname === '/raw', reply: new Response('hi') },  // predicate + Response
    { url: '/slow', reply: { body: 'late', delayMs: 500 } }           // delay respects aborts
  ],
  { fallback: { status: 404 } }                                        // default for unmatched
);
const client = createClient({ baseURL: 'https://api.test', transport });
transport.calls;  // Request clones received
transport.on({ url: '/new', reply: { body: 1 } }).reset();
```

Types: `MockRoute` (`method?`, `url`, `reply`, `times?`), `MockReply`, `MockTransport`.

### Cookies

```typescript
import { createCookieJar, createCookieMiddleware, createDomainCookieMiddleware } from 'advanced-client-fetch';

const jar = createCookieJar({ maxCookiesPerDomain: 50, maxCookies: 3000, maxCookieSize: 4096 });
const client = createClient({ cookies: jar }); // or plugins: [createCookieMiddleware(jar)]
const cookieHeader = await jar.get('https://example.com/'); // jar methods are async
// Only use the jar for these domains (and subdomains):
const scoped = createClient({ plugins: [createDomainCookieMiddleware(jar, ['example.com'])] });
```

`MemoryCookieJarOptions`: `isPublicSuffix(domain)` (plug in a full Public Suffix List; a small built-in
list is always checked), `maxCookiesPerDomain` (50), `maxCookies` (3000), `maxCookieSize` (4096 bytes).
`Domain=` cookies for a public suffix are rejected (host-only when the suffix is the host itself);
the oldest cookie is evicted when a limit is reached.

### Utilities

`buildURL(baseURL, url, query?, serializer?, allowAbsoluteUrls = true)`, `mergeHeaders(...sources)`, `normalizeBody`,
`getRequestSize`, `getBodySize`, `calculateBackoffDelay`, `parseRetryAfter`, `sleep`,
`createKeyGenerator`, `hashKey(key, 'fnv' | 'md5' | 'sha256' | 'base64' | 'none')` (`'fnv'`: unkeyed,
non-cryptographic; `'sha256'` / `'md5'`: real SHA-256 / MD5 since 1.9.1, FNV before), `combineSignals`,
`combineSignalsWithCleanup`, `combineTimeoutAndSignal`, `VERSION`,
`isWithinBaseURL(url, baseURL)` (same origin and at/below the `baseURL` path after dot-segment
normalisation), `attachResponseCleanup(response, cleanup)` (returns a `Response` whose body runs
`cleanup` once it is read to the end, errors or is cancelled; useful in custom middleware that links
signals to a download), `copyResponseMeta(wrapper, source)` (copies `url` / `redirected` / `type` onto
a wrapper `Response` and its clones; internal helper for the bundled plugins).

`lazyLoaders` / `lazyLoad*` helpers are deprecated (use dynamic `import('node:…')`).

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
| `retryAfterExceedsCap` | `'cap'` | `'cap'`: wait the cap and retry; `'stop'`: return the 429/503 when `Retry-After` exceeds the cap |
| `timeoutPerAttempt` | - | Abort and retry attempts that take longer until the response headers |
| `totalTimeout` | - | Overall budget across attempts; since 1.9.1 the rest of it also bounds reading a buffered body (streamed/raw responses stay open) |
| `retryOn(error)` | network/timeout/5xx | Which thrown errors are retried |
| `onRetry(info)` | - | `{ attempt, delay, error?, response?, totalAttempts }` |

### `cache(options)` / `cacheWithSWR(options)`

| Option | Default | Description |
|--------|---------|-------------|
| `ttl` | `300000` | TTL in ms for responses without freshness headers. `max-age`, `s-maxage` and `Expires` win, less the response's `Age` |
| `storage` | `MemoryCacheStorage` | Storage implementation. If it fails, a read counts as a miss and a write or delete is ignored |
| `keyGenerator` (or `key`) | `METHOD:url` | Cache key |
| `cacheAuthenticated` | `false` | Cache requests with credentials: `Authorization`, `Cookie` and, since 1.9.1, the other `DEFAULT_SENSITIVE_HEADERS` (`X-API-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token`, ...) and the client's / plugin's `sensitiveHeaders`. Since 1.9.1 entries are kept per credential set (keyed digest in the key, exact comparison on every hit) |
| `sensitiveHeaders` | - | Extra credential headers |
| `maxTotalBytes` | 50 MiB | Total body bytes of the default `MemoryCacheStorage` (`new MemoryCacheStorage(maxEntries, maxTotalBytes)`), LRU |
| `validateResponse` | `200`/`203`, not `no-store`/`private` (SWR also `no-cache`, `max-age=0`) | Storability check; `206` and `Range` requests are never cached |
| `staleTtl` (SWR) | `ttl` | Extra stale window (not used for `must-revalidate` responses) |
| `revalidateTimeout` (SWR) | `30000` | Deadline of a background revalidation |
| `revalidate` (SWR) | middleware chain | Custom background fetcher (runs on its own context and signal) |
| `cacheOnlyGET` | `true` | `false` also caches other methods (body included in the key) |
| `maxEntryBytes` | 5 MiB | Larger bodies are not stored |
| `requireCacheHeaders` | `false` (`true` in Node.js presets) | Store only responses with `Cache-Control: max-age`/`s-maxage` or `Expires` |

Never stored: `Set-Cookie` responses, streaming responses (SSE / NDJSON / `responseType: 'stream'`).
Request `Cache-Control: no-store` bypasses and `no-cache` skips the stored entry; a successful
`POST`/`PUT`/`PATCH`/`DELETE` invalidates entries for the same URL. `MemoryCacheStorage` is LRU.
`respectHeaders` is deprecated (headers are always respected).

### `rateLimit({ requests, window, algorithm?, keyGenerator?, onLimitReached? })`

`algorithm`: `'fixed-window'` (default) or `'sliding-window'`. Rejects with `RateLimitError`.
Default `keyGenerator`: `defaultRateLimitKey` = request origin (one budget per upstream host, since
1.9.0); use `(req) => req.url` for per-URL budgets.

### `idempotencyKey({ header?, methods?, generate? })`

Adds `Idempotency-Key` (default header) to `POST` / `PATCH` (default methods) once per logical
request, generated with `crypto.randomUUID()` unless `generate` is given. Retries of the same call
reuse the key in any plugin order (it is kept on `ctx.meta.idempotencyKey`), including as a caller
plugin of a preset; a caller-supplied key is kept. Options type: `IdempotencyKeyOptions`.

### `circuitBreaker({ failureThreshold, window, resetTimeout, isFailure?, halfOpenMaxAttempts?, onStateChange? })`

Rejects with `CircuitBreakerError` while open. Default `keyGenerator`: request origin (one circuit per
upstream; use `(req) => req.url` for per-URL). `maxEntries` (default `1000`) bounds storage.

### `dedupe(options)`

| Option | Default | Description |
|--------|---------|-------------|
| `methods` | `['GET','HEAD','OPTIONS']` | Methods whose in-flight requests are shared |
| `maxAge` | `0` | Opt-in reuse of completed responses (safe methods, 2xx only, not with `Set-Cookie`, `Cache-Control: no-store / private / no-cache` or `Vary: *`, as `cache()`; stored once the whole body arrived) |
| `maxEntryBytes` | 5 MiB | Largest body kept for `maxAge` (larger, failed or aborted bodies are not kept) |
| `maxPending` | `100` | Tracked in-flight requests |
| `keyGenerator` | `defaultDedupeKeyGenerator` | Key (may be async); default = method + URL + hashed `DEDUPE_KEY_HEADERS` (every `DEFAULT_SENSITIVE_HEADERS` entry + `accept`, `accept-language`). With any generator the plugin appends a keyed digest of the credential headers (defaults + client's / plugin's `sensitiveHeaders`) and only joins / reuses entries whose credential headers are exactly equal |
| `sensitiveHeaders` | - | Extra credential headers (invalid names throw `ConfigurationError` at creation) |
| `maxTotalBytes` | 50 MiB | Total body bytes of the default `MemoryDedupeStorage` (`new MemoryDedupeStorage(maxEntryAge, maxEntries, maxTotalBytes)`) |
| `storage` | `MemoryDedupeStorage` | Completed-response storage + stats (`getDedupeStats`); `new MemoryDedupeStorage(maxEntryAge = 300000, maxEntries = 1000)` |
| `onDedupe` | - | Called when a request is shared |

Each caller gets its own response and abort; the shared request is aborted only when every caller
aborted. Streaming requests are never shared.

### `metrics({ onMetrics?, sampling?, formatter? })`

Reports `url`, `method`, `status`, `duration`, `retries`, `requestSize`, `responseSize`, `cacheHit`, `error`.

### `progress()`, `xsrf()`, `timeout()`

`timeout({ timeout })` bounds the request until the headers and, for buffered responses
(`json`/`text`/`blob`/`arrayBuffer`), also while the body is read; `stream` / `document` and
SSE/NDJSON responses are bounded until the headers only. See the [Guide](./GUIDE.md). `proxy()` and `httpAgents()` are deprecated no-ops (informational only).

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

Supports `allowAbsoluteUrls: false` (client-wide or per request; `//host` becomes a path below `baseURL`,
`../` escapes reject with `ERR_INVALID_URL`) and core options such as `fetchOptions` / `transport`. `CancelToken` works as
a constructor (`new CancelToken((cancel) => ...)`) and via `CancelToken.source()`; `create()` starts
from the instance's current `defaults` (axios semantics); response headers have case-insensitive `get()` / `has()`.

Error codes: `ERR_BAD_REQUEST` (4xx), `ERR_BAD_RESPONSE` (other statuses), `ERR_NETWORK`, `ECONNABORTED`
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

Preset options: `retry`, `timeout`, `cache` (node; only responses with explicit freshness headers
unless `cache: { requireCacheHeaders: false }`), `rateLimit`, `circuitBreaker`, `dedupe`,
`metrics` (each `boolean | options`), `middleware`, `plugins` (kept, run after the preset
middleware), plus any `ClientOptions` (use `fetchOptions` for an
undici `dispatcher`/proxy). Options you pass override the defaults of specialised presets such as
`createAPIServerClient`.
