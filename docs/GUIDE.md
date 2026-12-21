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
`maxRedirects: 0` (do not follow redirects), `onResponse`, `onError`, `schema`, `fetchOptions`,
`allowAbsoluteUrls`, and plugin overrides
`retry: false | {...}`, `cache: false`, `onUploadProgress` / `onDownloadProgress` (with the `progress()`
plugin). Options such as `proxy`, `httpAgent`, `decompress`, `maxRate` are accepted for typing
compatibility only and have no effect (they are marked `@deprecated`); use a custom `transport` instead.

Set `cookies: true` (or pass a `CookieJar`) to enable an automatic server-side cookie jar. The built-in
`MemoryCookieJar` follows the essentials of RFC 6265: `Domain` cookies reach subdomains (host-only
cookies do not), same-name cookies on different paths coexist, `Max-Age` beats `Expires`, `Secure` /
`__Secure-` / `__Host-` rules are enforced and values are sent back exactly as received.

**Timeouts and streams.** `timeout` covers the time until the response headers arrive (and the body
for parsed response types). For `responseType: 'stream'`, `client.sse()` and `client.ndjson()` the
timer stops at the headers, but your `signal` stays linked to the download until the body is fully
read or cancelled, so `controller.abort()` always stops the transfer.

### Extra `fetch()` options (`fetchOptions`)

`fetchOptions` (client-wide and per request, shallow-merged) are passed to `fetch(request, fetchOptions)`
by the default transport: an undici `dispatcher` (proxy, pool, DNS pinning), `cache`, `mode`,
`keepalive`, `priority`, `referrerPolicy`, Next.js `next: { revalidate }`, ... The keys the client controls
(`method`, `headers`, `body`, `signal`, `redirect`) are ignored so timeouts and SSRF redirect checks
cannot be bypassed. Custom transports receive them as the second argument.

```typescript
import { ProxyAgent } from 'undici';
const api = createClient({ fetchOptions: { dispatcher: new ProxyAgent('http://proxy:8080') } });
await api.get('/feed', { fetchOptions: { cache: 'no-store' } });
```

### Keep requests on `baseURL` (`allowAbsoluteUrls: false`)

By default an absolute URL passed to a method replaces `baseURL` (axios / fetch semantics). If a path
can come from user or LLM input, set `allowAbsoluteUrls: false`: every URL, including
`https://other.host/...` and `//other.host/...`, is then resolved *below* `baseURL`, so default
headers such as `Authorization` can never reach another host. It can be overridden per request.

### Response validation (`schema`, Standard Schema v1)

Any [Standard Schema](https://standardschema.dev) validator (Zod 3.24+, Valibot, ArkType, Effect
Schema, ...) can validate the parsed body. Invalid bodies reject with `ValidationError`
(`field: 'schema'`, `value: issues`); on success `data` is the schema's output (e.g. with defaults
and transforms applied). Types are not inferred, so pass the type argument:

```typescript
const Todo = z.object({ id: z.number(), title: z.string() });
const { data } = await api.get<z.infer<typeof Todo>>('/todos/1', { schema: Todo });
```

### Custom Transport (Testing / Mock Server / Service Workers)

Pass a custom `transport: (req: Request, fetchOptions?) => Promise<Response>` to `createClient`:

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

Coalesces identical concurrent **in-flight** `GET`/`HEAD`/`OPTIONS` requests into a single transport call and calls `Response.clone()` for every caller. The default key (`defaultDedupeKeyGenerator`) is method + URL + a hash of `Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Accept` and `Accept-Language` (`DEDUPE_KEY_HEADERS`), so requests of different users or representations are never merged (before 1.8.0 they were). Nothing is remembered after the request completes unless you opt in with `maxAge` (applies to safe methods and 2xx responses only). `POST`/`PUT`/`PATCH`/`DELETE` are never deduplicated by default.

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

Only `GET` is cached, and only complete `200`/`203` responses (never `206` partial content; `Range`
requests bypass the cache). Requests carrying `Authorization` or `Cookie` are not cached unless
`cacheAuthenticated: true`; `Cache-Control: no-store | no-cache | private` and `Vary: *` responses are
never stored, and other `Vary` headers create per-variant entries. `cacheWithSWR` revalidates stale
entries in the background through the remaining middleware chain and your `transport` (or a custom
`revalidate` function), never via the global `fetch`; it follows the same `no-cache` / `max-age` /
`Vary` rules (a `max-age` shorter than `ttl` shortens freshness).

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
- `circuitBreaker({ failureThreshold, window, resetTimeout })` — trips open on repeated failures within a sliding window; open-circuit calls reject with `CircuitBreakerError`. One circuit per origin by default (since 1.8.0; use `keyGenerator: (req) => req.url` for per-URL circuits); only the half-open probe can close the circuit; storage is bounded by `maxEntries` (default 1000) and healthy circuits are dropped.
- `metrics({ onMetrics, sampling })` — latency, status, retry count and size telemetry
- `progress()` — upload/download progress; per-request callbacks come from `onUploadProgress` / `onDownloadProgress` request options
- `xsrf()` — reads the XSRF token cookie (`document.cookie` in browsers, the request `Cookie` header elsewhere) and sends it as `X-XSRF-TOKEN` on same-origin unsafe requests. It never generates tokens or sets cookies.
- `proxy()` / `httpAgents()` — **deprecated, informational only**: they store a proxy/agent on `ctx.state` but do not change how requests are sent. Use `fetchOptions: { dispatcher: new ProxyAgent(...) }` (undici) instead.
- Composition helpers from core: `compose`, `conditional`, `once` (runs a middleware once per request), `parallel` (runs side-effect middleware concurrently, then sends the request once), `withErrorHandling`, `withTiming`, `withLogging`.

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
> there is **no DNS-rebinding protection**. Even with it, fetch resolves the name again; on Node.js
> add the connect-time guard `createSafeLookup()` (below) for a strict guarantee.
>
> **Address policy:** `allowLocalhost` governs loopback/unspecified addresses (`localhost`,
> `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`); `allowPrivateIPs` governs every other private/reserved range.
> They are independent since 1.8.0 (`isDisallowedAddress(host, options)` exposes the rule).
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

### Connect-time guard against DNS rebinding (`createSafeLookup`, Node.js)

`createSafeLookup(options?)` returns a `dns.lookup`-compatible function for undici's
`Agent({ connect: { lookup } })` (used by Node's built-in `fetch` through `dispatcher`) and for
`http(s).Agent({ lookup })` (axios, got, `http.request`). It resolves the name, and if **any**
returned address is disallowed the connection fails with an error whose `code` is `'ESSRF'`; the
client reports it as `SecurityError` (`type: 'ssrf'`). Because the check runs on the address the
socket really connects to, a DNS server cannot answer "public" to the pre-check and "private" to the
connection.

```typescript
import { Agent } from 'undici';
import { createSafeClient, createSafeLookup, createNodeDnsResolver } from 'advanced-client-fetch';

const dispatcher = new Agent({
  connect: {
    lookup: createSafeLookup({
      // allowPrivateIPs: false, allowLocalhost: false (defaults)
      isAllowed: (address) => address !== '203.0.113.7', // optional extra policy
      onBlocked: ({ hostname, address }) => console.warn('blocked', hostname, address)
    })
  }
});

const safe = createSafeClient({
  resolveHost: createNodeDnsResolver(), // early, friendly rejection (optional)
  fetchOptions: { dispatcher }          // authoritative connect-time check
});
```

Notes: IP-literal URLs do not call `lookup` (`createSafeClient` rejects those itself); with an HTTP
proxy the socket connects to the proxy, so only the proxy address is checked; `node:dns` is loaded
lazily, so importing the package stays browser/Edge-safe.

---

## AI Agents & LLM Apps

### `fetch_url` tool (`createSafeFetchTool`)

```typescript
import {
  createSafeFetchTool,
  createSafeLookup,
  createNodeDnsResolver,
  toAnthropicTool,
  toOpenAITool
} from 'advanced-client-fetch';
import { Agent } from 'undici';

const fetchUrl = createSafeFetchTool({
  resolveHost: createNodeDnsResolver(),
  fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) },
  maxBytes: 2 * 1024 * 1024, // byte cap (headers + streamed body)
  timeoutMs: 15_000,         // deadline for the whole call, body included
  maxChars: 20_000           // text returned to the model
});

fetchUrl.name;        // 'fetch_url'
fetchUrl.inputSchema; // JSON Schema: { url: string } (MCP tool shape)
const out = await fetchUrl.execute({ url: 'https://example.com' }, { abortSignal });
// -> { url, status, contentType, text, truncated, bytesRead }
```

- **Anthropic Messages API:** `tools: [toAnthropicTool(fetchUrl)]`, then for each `tool_use` block call
  `fetchUrl.execute(block.input)` and send the JSON result back as a `tool_result`.
- **OpenAI Chat Completions / Responses:** `tools: [toOpenAITool(fetchUrl, { strict: true })]`.
- **MCP servers:** register `{ name, description, inputSchema }` as-is and call `execute()` in the
  `tools/call` handler.
- **Vercel AI SDK:** `tool({ description: fetchUrl.description, inputSchema: jsonSchema(fetchUrl.inputSchema), execute: (input, { abortSignal }) => fetchUrl.execute(input, { abortSignal }) })`.

Errors (`SecurityError`, timeout, `ValidationError`, `NetworkError`) reject `execute()`; non-2xx
statuses resolve normally with their `status`, so the model can see a 404 page.

### Streaming LLM output (SSE / NDJSON)

```typescript
const llm = createClient({ baseURL: 'https://api.anthropic.com', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
const controller = new AbortController(); // e.g. "Stop generating" button

for await (const evt of llm.sse('/v1/messages', {
  method: 'POST',
  body: { model, max_tokens: 1024, stream: true, messages },
  signal: controller.signal,
  maxEventBytes: 1024 * 1024 // per-event cap; maxEvents caps the count
})) {
  if (evt.event === 'content_block_delta') process.stdout.write(JSON.parse(evt.data).delta.text ?? '');
}
```

`stopOnDone` (default `true`) ends OpenAI-style streams at `data: [DONE]`. `client.ndjson()` does the
same for newline-delimited JSON (e.g. Ollama). Both parsers cancel the underlying stream on `break`,
abort or error, and accept the same request options as any other call (`retry` is not applied to a
stream once it has started).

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

Each preset configures defaults for timeouts, retries, caching and in-flight deduplication in its target runtime (presets never deduplicate or replay `POST`/`PUT` responses). Options you pass always win over a specialised preset's defaults (e.g. `createAPIServerClient({ cache: false })`), and `headers` may be a plain object or a `Headers` instance. Presets do not configure proxies, agents or cookies; pass a custom `transport` / `cookies` option instead. The browser preset sends no `User-Agent` header (it would force CORS preflights).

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

Set `allowAbsoluteUrls: false` (axios ≥ 1.8 option, client-wide or per request) to keep every `url` below `baseURL`. Core client options such as `fetchOptions` (e.g. an undici `dispatcher`) and `transport` are accepted too.

Supports `.get/.post/.put/.patch/.delete/.head/.options/.request`, calling the instance as `api(config)` / `api(url, config)`, `.create()`, mutable `defaults`, `interceptors` with axios ordering (request interceptors run in reverse insertion order; `onRejected` handlers can recover), per-request `baseURL`, `params`/`paramsSerializer`, `validateStatus`, basic `auth`, `CancelToken.source()`, `getUri`, `isAxiosError`, `isCancel`, and axios error codes.

---

## Error Hierarchy & Type Guards

- `ClientError` (`4xx`), `ServerError` (`5xx`) — carry `status`, `response` (still readable) and `data` (parsed error body)
- `NetworkError` (transport failure), `AdvancedClientFetchAbortError` (`reason: 'aborted' | 'timeout'`), `TimeoutError`
- `SecurityError` (`type: 'ssrf' | 'redirect' | 'header' | 'size' | 'validator'`; also for connections refused by `createSafeLookup`), `RateLimitError`, `CircuitBreakerError`, `ValidationError` (bad URL, `maxContentLength`/`maxBodyLength`, `schema` failures)
- `advanced-client-fetch` and `advanced-client-fetch/all` share one copy of core (since 1.8.0), so `instanceof` checks work across both entry points.
- Library errors are never re-wrapped; other errors thrown by your middleware are passed through unchanged.
- Type guards: `isHttpError`, `isNetworkError`, `isTimeoutError` (true for client timeouts too), `isAbortError`, `isSecurityError`, `isRetryError`, `isRateLimitError`, `isCircuitBreakerError`

Key generators: `hashKey`/`createKeyGenerator` accept `'fnv' | 'md5' | 'sha256' | 'base64' | 'none'`; `'md5'` and `'sha256'` are legacy names for the same non-cryptographic FNV-1a hash.

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
