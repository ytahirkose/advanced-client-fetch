# Advanced Client Fetch — Full Guide

> Fetch-first universal HTTP client for Node.js, Browsers, Edge, Deno, and Bun with composable middleware plugins, in-memory response caching, in-flight request deduplication, SSRF hardening, and an Axios-compatible adapter.

- **[Live Interactive Demo →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Root README →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md)**
- **[Axios Adapter README →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)**

---

## Installation

```bash
npm install advanced-client-fetch
# Optional Axios compatibility layer:
npm install advanced-client-fetch-axios-adapter
```

Entry points:
- `advanced-client-fetch` — lightweight core client, error hierarchy, interceptors, cookie jar, SSRF security utilities.
- `advanced-client-fetch/all` — core + all plugins (`retry`, `timeout`, `cache`, `dedupe`, `rateLimit`, `circuitBreaker`, `metrics`, `progress`, `xsrf`, `proxy`, `httpAgents`) + platform presets.

---

## Core Client (`createClient`)

```typescript
import { createClient } from 'advanced-client-fetch';

const client = createClient({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  withCredentials: true,
  headers: { 'x-app': 'web' },
  interceptors: {
    request: [
      async (req) => {
        const headers = new Headers(req.headers);
        headers.set('authorization', `Bearer ${await getToken()}`);
        return new Request(req, { headers });
      }
    ],
    response: [
      async (res) => res
    ]
  }
});

// Every method resolves to a ClientResponse<T> envelope
const { data: users, status, headers } = await client.get<User[]>('/users', {
  query: { page: 1, tag: ['a', 'b'] }
});
const created = await client.post<User>('/users', { name: 'Ada' }); // created.data: User
```

`ClientResponse<T>` = `{ data: T; status; statusText; headers: Record<string,string>; request; config; meta }`.

Request bodies: plain objects/arrays are JSON-encoded; strings, `Blob`, `FormData`, `URLSearchParams`,
`ArrayBuffer`, typed arrays / `Buffer` / `DataView` are sent as-is, and `ReadableStream` bodies are
streamed (`duplex: 'half'` is set automatically).

Useful per-request options: `timeout`, `signal`, `responseType`, `maxContentLength`, `maxBodyLength`,
`maxRedirects: 0` (do not follow redirects), `onResponse`, `onError`, and plugin overrides
`retry: false | {...}`, `cache: false`, `onUploadProgress` / `onDownloadProgress` (with the `progress()`
plugin). Options such as `proxy`, `httpAgent`, `decompress`, `maxRate` are accepted for typing
compatibility only and have no effect (they are marked `@deprecated`); use a custom `transport` instead.

Set `cookies: true` (or pass a `CookieJar`) to enable an automatic server-side cookie jar.

### Custom Transport (Testing / Mock Server / Service Workers)

Pass a custom `transport: (req: Request) => Promise<Response>` to `createClient`:

```typescript
const api = createClient({
  baseURL: 'https://api.example.com',
  transport: async (req) =>
    new Response(JSON.stringify({ url: req.url }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
});
```

---

## Middleware Plugins (`advanced-client-fetch/all`)

### Retry (`retry`, `retryIdempotent`, `retryAll`)

Retries network errors, per-attempt timeouts and retryable HTTP status codes (`408`, `429`, `500`, `502`, `503`, `504`) using exponential backoff with full jitter, respects `Retry-After` (capped by `retryAfterCap`, default `maxDelay`), supports `timeoutPerAttempt` / `totalTimeout`, updates `ctx.retryCount`, and never retries user aborts. Each attempt sends a fresh clone of the request, so `retryAll()` can replay `POST` bodies. Only `GET`/`HEAD`/`OPTIONS` are retried by default:

```typescript
import { createClient, retry } from 'advanced-client-fetch/all';

const client = createClient({
  plugins: [
    retry({
      retries: 3,
      minDelay: 100,
      maxDelay: 2000,
      factor: 2,
      jitter: true,
      respectRetryAfter: true,
      onRetry: ({ attempt, delay, error }) => {
        console.log(`Attempt #${attempt} failed (${error.message}), retrying in ${delay}ms`);
      }
    })
  ]
});
```

### Request Deduplication (`dedupe`)

Coalesces identical concurrent **in-flight** `GET`/`HEAD`/`OPTIONS` requests into a single transport call and calls `Response.clone()` for every caller. Nothing is remembered after the request completes unless you opt in with `maxAge` (applies to safe methods and 2xx responses only). `POST`/`PUT`/`PATCH`/`DELETE` are never deduplicated by default.

```typescript
import { createClient, dedupe, MemoryDedupeStorage, getDedupeStats } from 'advanced-client-fetch/all';

const storage = new MemoryDedupeStorage();
const client = createClient({
  plugins: [
    dedupe({
      storage,
      // methods: ['GET', 'HEAD', 'OPTIONS'], // default
      // maxAge: 1000,                        // opt-in: reuse completed GET responses for 1s
      onDedupe: (key) => console.log('Deduplicated:', key)
    })
  ]
});

await getDedupeStats(storage); // { totalEntries, pendingRequests, cacheHits }
```

`dedupeWithBody()` additionally includes the request body in the key (string / URLSearchParams / binary bodies; streams and FormData are never shared).

### In-Memory Caching (`cache`, `cacheWithSWR`, `MemoryCacheStorage`)

```typescript
import { createClient, cache, MemoryCacheStorage } from 'advanced-client-fetch/all';

const storage = new MemoryCacheStorage(500);
const client = createClient({
  plugins: [cache({ ttl: 60000, storage })]
});

const r1 = await client.get('/feed'); // r1.meta.cacheHit === false
const r2 = await client.get('/feed'); // r2.meta.cacheHit === true (0ms)
const r3 = await client.get('/feed', { cache: false }); // bypass for one request
```

Only `GET` is cached. Requests carrying `Authorization` or `Cookie` are not cached unless
`cacheAuthenticated: true`; `Cache-Control: no-store | no-cache | private` and `Vary: *` responses are
never stored, and other `Vary` headers create per-variant entries. `cacheWithSWR` revalidates stale
entries in the background through the remaining middleware chain and your `transport` (or a custom
`revalidate` function), never via the global `fetch`.

### Timeout (`timeout`, `timeoutWithMessage`, `timeoutByMethod`)

Aborts slow requests cleanly via `AbortController` and always clears its timer in `finally`:

```typescript
import { createClient, timeout } from 'advanced-client-fetch/all';

const client = createClient({
  plugins: [timeout({ timeout: 300, message: 'Upstream timed out' })]
});
```

### Additional Built-in Plugins

- `rateLimit({ requests, window, algorithm })` — client-side limiter; `algorithm: 'fixed-window'` (default) or `'sliding-window'`. Requests over the limit are rejected (not queued) with a `RateLimitError` (`retryAfter` in ms).
- `circuitBreaker({ failureThreshold, window, resetTimeout })` — trips open on repeated failures within a sliding window; open-circuit calls reject with `CircuitBreakerError`.
- `metrics({ onMetrics, sampling })` — latency, status, retry count and size telemetry
- `progress()` — upload/download progress; per-request callbacks come from `onUploadProgress` / `onDownloadProgress` request options
- `xsrf()` — reads the XSRF token cookie (`document.cookie` in browsers, the request `Cookie` header elsewhere) and sends it as `X-XSRF-TOKEN` on same-origin unsafe requests. It never generates tokens or sets cookies.
- `proxy()` / `httpAgents()` — **deprecated, informational only**: they store a proxy/agent on `ctx.state` but do not change how requests are sent. Use a custom `transport` (e.g. undici `ProxyAgent`/`Agent` via `dispatcher`).

### Writing a Custom Middleware

```typescript
import { createClient, type Middleware } from 'advanced-client-fetch';

const logger: Middleware = async (ctx, next) => {
  const start = performance.now();
  await next();
  console.log(`${ctx.req.method} ${ctx.req.url} -> ${ctx.res?.status} (${(performance.now() - start).toFixed(1)}ms)`);
};
```

---

## Security & SSRF Protection (`createSafeClient` & `createSSRFProtection`)

Built-in hardening against Server-Side Request Forgery: IPv4 private/loopback/CGNAT/link-local/metadata (`169.254.169.254`), documentation and benchmark nets (`192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`), multicast/reserved/broadcast, IPv6 (`::1`, `fe80::/10`, `fec0::/10`, `fc00::/7`, `ff00::/8`, Teredo `2001::/32`, `2001:db8::/32`), IPv4 embedded in IPv4-mapped, NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) addresses, **and per-hop HTTP redirect validation**.

> **DNS:** the checks above apply to IP-literal hosts. Hostnames are only resolved when you pass
> `resolveHost: (hostname) => Promise<string[]>`; then every resolved address must pass. Without it
> there is **no DNS-rebinding protection**. Even with it, fetch resolves the name again, so pin the
> address in a custom transport if you need a strict guarantee.
>
> **Browsers:** `redirect: 'manual'` yields an opaque response whose target cannot be read, so
> `createSSRFProtection` rejects it with a `SecurityError`; pass `validateRedirects: false` in browsers
> if redirects must be followed.

### `createSafeClient(options?)` — AI Agent `fetch_url` & Webhook Presets

`createSafeClient` wraps `createClient` with `createSSRFProtection({ validateRedirects: true, maxRedirects: 5, ...options })` enabled out of the box, plus request guards for `blockedHeaders` (stripped), `maxRequestSize`/`maxBodySize`, `maxResponseSize` (Content-Length and streamed byte count), `customValidators`, and an optional per-host sliding-window limit (`enableRateLimiting`, `rateLimitWindow`, `rateLimitMax`). Violations reject with `SecurityError` (or `RateLimitError`):

- Validates the initial URL before any request executes.
- Forces `redirect: 'manual'` and intercepts `301`, `302`, `303`, `307`, and `308` responses with a `Location` header.
- Resolves each `Location` relative to the hop URL and re-runs `validateUrlForSSRF()` **before** issuing the next hop request (blocking `https://api.example.com/go` → `302 http://169.254.169.254/latest/meta-data/` before connecting).
- Strips `authorization`, `cookie`, and `proxy-authorization` headers automatically on cross-origin redirects.
- Preserves HTTP method semantics (`303` → `GET`, `301`/`302` `POST` → `GET`, `307`/`308` → preserves method and body) and enforces `maxRedirects` (firing `onSecurityViolation` with `type: 'redirect'`).

```typescript
import { createSafeClient, isSafeUrl, createSSRFProtection } from 'advanced-client-fetch';
import { retry, timeout } from 'advanced-client-fetch/all';

// AI Agent fetch_url tool or webhook dispatcher
const safeClient = createSafeClient({
  timeout: 5000,
  maxRedirects: 5,
  validateRedirects: true,
  allowedProtocols: ['https:'],
  resolveHost: async (host) =>
    (await (await import('node:dns')).promises.lookup(host, { all: true })).map((a) => a.address),
  onSecurityViolation: (violation) => {
    console.warn(`[SSRF blocked] ${violation.type}: ${violation.url}`);
  },
  plugins: [retry({ retries: 2 })]
});

// Safe external URL succeeds (and strips Auth header if redirected cross-origin)
const res = await safeClient.get('https://api.example.com/article');

// Or compose createSSRFProtection manually on an existing client:
const customClient = createClient({
  plugins: [
    createSSRFProtection({
      allowedHosts: ['api.example.com', 'cdn.example.com'],
      validateRedirects: true,
      maxRedirects: 3
    }),
    timeout({ timeout: 4000 })
  ]
});

// Standalone URL helpers:
isSafeUrl('https://api.example.com/users');                 // true
isSafeUrl('https://127.0.0.1/admin');                       // false
isSafeUrl('http://[::ffff:7f00:1]/');                       // false
isSafeUrl('http://169.254.169.254/latest/meta-data/');      // false
```

---

## Platform Presets

```typescript
import {
  createNodeClient,
  createEdgeClient,
  createBrowserClient,
  createDenoClient,
  createBunClient
} from 'advanced-client-fetch/all';
```

Each preset configures defaults for timeouts, retries, caching and in-flight deduplication in its target runtime (presets never deduplicate or replay `POST`/`PUT` responses). Presets do not configure proxies, agents or cookies; pass a custom `transport` / `cookies` option instead. The browser preset sends no `User-Agent` header (it would force CORS preflights).

---

## Axios Adapter (`advanced-client-fetch-axios-adapter`)

Axios-compatible API backed by `advanced-client-fetch`:

```typescript
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({ baseURL: 'https://api.example.com', timeout: 5000 });

api.defaults.headers = { ...api.defaults.headers, common: { 'x-app': 'web' } };
api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: 'Bearer token' };
  return config;
});

const res = await api.get('/users', { params: { page: 2 } });
await api({ url: '/report', method: 'post', data: { a: 1 }, auth: { username: 'u', password: 'p' } });

try {
  await api.get('/missing');
} catch (err) {
  err.code;           // 'ERR_BAD_REQUEST' | 'ERR_BAD_RESPONSE' | 'ERR_NETWORK' | 'ECONNABORTED' | 'ERR_CANCELED'
  err.response?.data; // parsed error body
}
```

Supports `.get/.post/.put/.patch/.delete/.head/.options/.request`, calling the instance as `api(config)` / `api(url, config)`, `.create()`, mutable `defaults`, `interceptors` with axios ordering (request interceptors run in reverse insertion order; `onRejected` handlers can recover), per-request `baseURL`, `params`/`paramsSerializer`, `validateStatus`, basic `auth`, `CancelToken.source()`, `getUri`, `isAxiosError`, `isCancel`, and axios error codes.

---

## Error Hierarchy & Type Guards

- `ClientError` (`4xx`), `ServerError` (`5xx`) — carry `status`, `response` (still readable) and `data` (parsed error body)
- `NetworkError` (transport failure), `AdvancedClientFetchAbortError` (`reason: 'aborted' | 'timeout'`), `TimeoutError`
- `SecurityError` (`type: 'ssrf' | 'redirect' | 'header' | 'size' | 'validator'`), `RateLimitError`, `CircuitBreakerError`, `ValidationError` (bad URL, `maxContentLength`/`maxBodyLength`)
- Library errors are never re-wrapped; other errors thrown by your middleware are passed through unchanged.
- Type guards: `isHttpError`, `isNetworkError`, `isTimeoutError` (true for client timeouts too), `isAbortError`, `isSecurityError`, `isRetryError`, `isRateLimitError`, `isCircuitBreakerError`

Key generators: `hashKey`/`createKeyGenerator` accept `'fnv' | 'md5' | 'sha256' | 'base64' | 'none'`; `'md5'` and `'sha256'` are legacy names for the same non-cryptographic FNV-1a hash.

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
