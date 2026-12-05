# Advanced Client Fetch — Full Guide

> Fetch-first universal HTTP client for Node.js, Browsers, Edge, Deno, and Bun with composable middleware plugins, RFC 9111 caching, request deduplication, SSRF protection, and an Axios-compatible adapter.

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

const users = await client.get('/users', { query: { page: 1, tag: ['a', 'b'] } });
const created = await client.post('/users', { name: 'Ada' });
```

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

Retries network errors and retryable HTTP status codes (`408`, `429`, `500`, `502`, `503`, `504`), respects `Retry-After` headers, updates `ctx.retryCount`, and never retries `AbortError`:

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

Coalesces identical concurrent in-flight requests into a single transport call and safely calls `Response.clone()` for every caller:

```typescript
import { createClient, dedupe } from 'advanced-client-fetch/all';

const client = createClient({
  plugins: [
    dedupe({
      maxAge: 30000,
      maxPending: 10,
      onDedupe: (key) => console.log('Deduplicated:', key)
    })
  ]
});
```

### In-Memory Caching (`cache`, `cacheWithSWR`, `MemoryCacheStorage`)

```typescript
import { createClient, cache, MemoryCacheStorage } from 'advanced-client-fetch/all';

const storage = new MemoryCacheStorage(500);
const client = createClient({
  plugins: [cache({ ttl: 60000, storage })]
});

const r1 = await client.get('/feed'); // r1.meta.cacheHit === false
const r2 = await client.get('/feed'); // r2.meta.cacheHit === true (0ms)
```

### Timeout (`timeout`, `timeoutWithMessage`, `timeoutByMethod`)

Aborts slow requests cleanly via `AbortController` and always clears its timer in `finally`:

```typescript
import { createClient, timeout } from 'advanced-client-fetch/all';

const client = createClient({
  plugins: [timeout({ timeout: 300, message: 'Upstream timed out' })]
});
```

### Additional Built-in Plugins

- `rateLimit({ requests, window })` — token-bucket / sliding-window throttling
- `circuitBreaker({ failureThreshold, window, resetTimeout })` — trips open on repeated failures
- `metrics({ onMetrics, sampling })` — request latency & status telemetry
- `progress()` — upload/download progress events
- `xsrf()` — XSRF cookie/header protection
- `proxy()` / `httpAgents()` — Node.js proxy and keep-alive agent helpers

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

Built-in protection against Server-Side Request Forgery, including IPv4 private/loopback/CGNAT/metadata (`169.254.169.254`), IPv6 (`[::1]`, `fe80::`, `fc00::/7`), WHATWG hex-normalized IPv4-mapped IPv6 (`http://[::ffff:127.0.0.1]/` → `[::ffff:7f00:1]`), **and per-hop HTTP redirect validation**:

### `createSafeClient(options?)` — AI Agent `fetch_url` & Webhook Presets

`createSafeClient` wraps `createClient` with `createSSRFProtection({ validateRedirects: true, maxRedirects: 5, ...options })` enabled out of the box:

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

Each preset configures sensible defaults for timeouts, retries, caching, and connection pooling in its target runtime.

---

## Axios Adapter (`advanced-client-fetch-axios-adapter`)

Drop-in Axios replacement backed by `advanced-client-fetch`:

```typescript
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  transformRequest: [(data) => JSON.stringify(data)],
  transformResponse: [(data) => (typeof data === 'string' ? JSON.parse(data) : data)]
});

api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: 'Bearer token' };
  return config;
});

const source = api.CancelToken.source();
const res = await api.get('/users', { cancelToken: source.token });
```

Supports `.get`, `.post`, `.put`, `.patch`, `.delete`, `.head`, `.options`, `.request`, `.create()`, `interceptors.request`/`response`, `CancelToken.source()`, `isAxiosError`, `isCancel`, and `AxiosError` with HTTP response metadata.

---

## Error Hierarchy & Type Guards

- `ClientError` (`4xx`), `ServerError` (`5xx`), `NetworkError`, `TimeoutError`, `AdvancedClientFetchAbortError`, `RetryError`, `RateLimitError`, `CircuitBreakerError`, `ValidationError`
- Type guards: `isHttpError`, `isNetworkError`, `isTimeoutError`, `isAbortError`, `isRetryError`, `isRateLimitError`, `isCircuitBreakerError`

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
