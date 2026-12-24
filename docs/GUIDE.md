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
- `advanced-client-fetch/all` — core + all plugins (`retry`, `timeout`, `cache`, `dedupe`, `rateLimit`, `circuitBreaker`, `metrics`, `progress`, `xsrf`, `idempotencyKey`, `proxy`, `httpAgents`) + platform presets.

Supported runtimes: Node.js 18+ (Node 18 is EOL; covered by a runtime smoke test in CI), browsers, Edge runtimes, Deno and Bun.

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
`__Secure-` / `__Host-` rules are enforced (prefixes matched case-insensitively; an `http:` response cannot
overwrite or shadow a `Secure` cookie, RFC 6265bis) and values are sent back exactly as received. Since 1.9.0 it
also refuses "supercookies": a `Domain=` naming a public suffix (`com`, `co.uk`, `github.io`, ... from a
small built-in list) is rejected unless it equals the host (then the cookie is host-only), `Domain=` on
IP hosts must match exactly, and cookies with control characters are dropped. The jar is bounded
(oldest evicted) and cookies are stored for the final URL after redirects:

```typescript
import { createClient, createCookieJar } from 'advanced-client-fetch';

const jar = createCookieJar({
  // optional: a complete Public Suffix List (e.g. from a PSL library); the built-in list is always checked
  isPublicSuffix: (domain) => myPublicSuffixes.has(domain),
  maxCookiesPerDomain: 50, // defaults (RFC 6265 §6.1)
  maxCookies: 3000,
  maxCookieSize: 4096
});
const client = createClient({ cookies: jar });
```

`createDomainCookieMiddleware(jar, ['example.com'])` limits the jar to the listed domains (and their
subdomains).

**Timeouts and streams.** `timeout` covers the time until the response headers arrive (and the body
for parsed response types). For `responseType: 'stream'`, `client.sse()` and `client.ndjson()` the
timer stops at the headers, but your `signal` stays linked to the download until the body is fully
read or cancelled, so `controller.abort()` always stops the transfer. `maxContentLength` is enforced
while such bodies are read. For error statuses the body of a `'stream'` / `'document'` request (and of
`sse()` / `ndjson()`) is not read: `error.data` is `undefined` and `error.response.body` is still
readable, so an endless error stream cannot hang the call.

**Query parameters.** `query` values are serialised with `URLSearchParams` semantics; arrays repeat
the key, `Date` values become ISO 8601 strings and plain objects are JSON-encoded. Parameters are
inserted before a `#fragment`, and a query string already present in `baseURL` is kept.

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

By default an absolute URL passed to a method replaces `baseURL` (axios / fetch semantics); a
protocol-relative `//other.host/...` is passed through as is (browsers resolve it against the page
origin). If a path can come from user or LLM input, set `allowAbsoluteUrls: false`: every URL,
including `https://other.host/...` and `//other.host/...`, is then resolved *below* `baseURL`, and since
1.9.0 the path must stay below the `baseURL` path too (`../admin` and encoded forms such as
`%2e%2e/admin`, `..%2fadmin` and other encoded dot segments reject with `ValidationError`). Default headers such as `Authorization` can therefore
never reach another host or another part of the API. It can be overridden per request, and
`isWithinBaseURL(url, baseURL)` exposes the same check.

```typescript
const api = createClient({ baseURL: 'https://api.example.com/v1', allowAbsoluteUrls: false });
await api.get('https://evil.test/x'); // -> https://api.example.com/v1/https://evil.test/x
await api.get('//evil.test/x');       // -> https://api.example.com/v1/evil.test/x
await api.get('../admin');            // -> ValidationError
```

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

For tests and demos, `createMockTransport(routes, { fallback? })` answers from routes instead of the
network. A route has `url` (exact URL, path such as `/users/1`, `RegExp` or predicate), optional
`method` and `times`, and a `reply`: a `Response` (cloned per call), `{ status, headers, body, delayMs }`
(objects become JSON; delays respect aborts) or `(request) => Response`. Unmatched requests get a
`404`. The transport records `calls` (request clones), and has `on(route)` and `reset()`:

```typescript
import { createClient, createMockTransport } from 'advanced-client-fetch';

const transport = createMockTransport([
  { method: 'GET', url: '/users/1', reply: { body: { id: 1 } } },
  { url: /\/flaky$/, reply: { status: 503 }, times: 2 },
  { url: /\/flaky$/, reply: { body: 'ok' } }
]);
const api = createClient({ baseURL: 'https://api.test', transport });
await api.get('/users/1'); // data: { id: 1 }
transport.calls[0].url;    // 'https://api.test/users/1'
```

Or pass any `transport: (req: Request, fetchOptions?) => Promise<Response>` to `createClient`:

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

Retries network errors, per-attempt timeouts and retryable HTTP status codes (`408`, `429`, `500`, `502`, `503`, `504`) using exponential backoff with full jitter, respects `Retry-After` (capped by `retryAfterCap`, default `maxDelay`), supports `timeoutPerAttempt` (until the headers) / `totalTimeout` (what is left of it also bounds reading a buffered body; streamed/raw responses stay open), updates `ctx.retryCount`, and never retries user aborts. Each attempt sends a fresh clone of the request, so `retryAll()` can replay `POST` bodies. Only `GET`/`HEAD`/`OPTIONS` are retried by default. When `Retry-After` asks for longer than the cap, `retryAfterExceedsCap: 'cap'` (default) waits the cap and retries anyway, `'stop'` returns the response to the caller right away:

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
      retryAfterExceedsCap: 'stop', // Retry-After longer than retryAfterCap: return the 429/503 now
      onRetry: ({ attempt, delay, error }) => {
        console.log(`Attempt #${attempt} failed (${error.message}), retrying in ${delay}ms`);
      }
    })
  ]
});
```

### Request Deduplication (`dedupe`)

Coalesces identical concurrent **in-flight** `GET`/`HEAD`/`OPTIONS` requests into a single transport call (since 1.9.2, for `GET`/`HEAD`/`OPTIONS` a response with `Set-Cookie` goes to the first waiting caller only; the others send their own request, so no caller receives another's session; unsafe methods deduplicated with `dedupeWithBody()` are never sent twice and keep sharing). Each caller gets its own response and keeps its own abort/timeout: one caller aborting does not reject the others, and the shared request is aborted only when every caller aborted. Since 1.9.3, `Range` and conditional headers (`If-None-Match`, …) are part of the key, and a response with `Vary` only goes to callers with equal values of the named headers; the others send their own request. Streaming requests (SSE / NDJSON / `responseType: 'stream'`) are never shared, and `dedupe()` works behind `retry()` (the preset order). The default key (`defaultDedupeKeyGenerator`) is method + URL + a hash of every `DEFAULT_SENSITIVE_HEADERS` credential header (`Authorization`, `Cookie`, `X-API-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token`, ...) plus `Accept` and `Accept-Language` (`DEDUPE_KEY_HEADERS`; since 1.9.1, before only the first four credentials). Whatever the key generator (default or custom), the plugin adds credential separation: a keyed digest (random per-process key) of the credential headers (`DEFAULT_SENSITIVE_HEADERS` plus the client's and the plugin's `sensitiveHeaders`) is appended to the key, and a request only joins or reuses an entry whose credential headers are exactly equal to its own, so requests of different users are never merged, even if two keys collided. Keys and `onDedupe` never contain credential values. Nothing is remembered after the request completes unless you opt in with `maxAge` (applies to safe methods and 2xx responses only, and since 1.9.2 never to responses that `cache()` would not reuse either: `Set-Cookie`, `Cache-Control: no-store | private | no-cache`, `Vary: *`; since 1.9.3 other `Vary` responses only for equal header values; the response is kept once its whole body arrived, up to `maxEntryBytes`, default 5 MiB, and `maxTotalBytes`, default 50 MiB in total). `POST`/`PUT`/`PATCH`/`DELETE` are never deduplicated by default.

```typescript
import { createClient, dedupe, MemoryDedupeStorage, getDedupeStats } from 'advanced-client-fetch/all';

const storage = new MemoryDedupeStorage(/* maxEntryAge ms */ 300_000, /* maxEntries */ 1000);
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

Only `GET` is cached (`cacheOnlyGET: false` also caches other methods and includes the body in the
key), and only complete `200`/`203` responses (never `206` partial content; `Range`
requests bypass the cache). Responses with `Set-Cookie`, streaming responses (SSE / NDJSON /
`responseType: 'stream'`) and bodies larger than `maxEntryBytes` (default 5 MiB) are never stored. A
request with `Cache-Control: no-store` bypasses the cache, `no-cache` skips the stored entry, and a
successful `POST` / `PUT` / `PATCH` / `DELETE` invalidates cached entries of the same URL.
`requireCacheHeaders: true` stores only responses with explicit freshness (`Cache-Control:
max-age`/`s-maxage` or `Expires`; the Node.js presets set it); a past or invalid `Expires` (strict HTTP-date) means "not
cacheable" and a future one sets the TTL. `MemoryCacheStorage` evicts the least
recently used entry and keeps at most `maxTotalBytes` (default 50 MiB) of bodies. Requests carrying
credentials (`Authorization`, `Cookie` and, since 1.9.1, the other `DEFAULT_SENSITIVE_HEADERS` such as
`X-API-Key`, plus the client's / plugin's `sensitiveHeaders`) are not cached unless
`cacheAuthenticated: true` (then entries are kept per credential set, compared exactly); `Cache-Control: no-store | no-cache | private` and `Vary: *` responses are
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

- `rateLimit({ requests, window, algorithm })` — client-side limiter; `algorithm: 'fixed-window'` (default) or `'sliding-window'`. Requests over the limit are rejected (not queued) with a `RateLimitError` (`retryAfter` in ms). Since 1.9.0 the default key is the request origin (`defaultRateLimitKey`, one budget per upstream host); use `keyGenerator: (req) => req.url` for per-URL budgets.
- `idempotencyKey({ header?, methods?, generate? })` — adds one `Idempotency-Key` (default methods `POST`, `PATCH`; `crypto.randomUUID()`) per logical request; every retry of that call reuses the key, whatever the plugin order (also as `plugins: [idempotencyKey()]` of a preset). A key set by the caller is kept.
- `circuitBreaker({ failureThreshold, window, resetTimeout })` — trips open on repeated failures within a sliding window; open-circuit calls reject with `CircuitBreakerError`. One circuit per origin by default (since 1.8.0; use `keyGenerator: (req) => req.url` for per-URL circuits); only the half-open probe can close the circuit; storage is bounded by `maxEntries` (default 1000) and healthy circuits are dropped.
- `metrics({ onMetrics, sampling })` — latency, status, retry count and size telemetry (a throwing `onMetrics` never fails the request)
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

Built-in hardening against Server-Side Request Forgery: IPv4 private/loopback/CGNAT/link-local/metadata (`169.254.169.254`), documentation and benchmark nets (`192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`), multicast/reserved/broadcast, IPv6 (`::1`, `fe80::/10`, `fec0::/10`, `fc00::/7`, `ff00::/8`, Teredo `2001::/32`, `2001:2::/48`, `2001:10::/28`, `2001:20::/28`, `2001:db8::/32`, `3fff::/20`, `5f00::/16`), IPv4 embedded in IPv4-mapped, NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) addresses, **and per-hop HTTP redirect validation**.

> **DNS:** the checks above apply to IP-literal hosts. `createSafeClient` resolves hostnames only when
> you pass `resolveHost: (hostname) => Promise<string[]>`; then every resolved address must pass.
> Without it there is **no DNS-rebinding protection**. (`createSafeFetchTool` resolves by default on
> Node.js / Bun / Deno since 1.9.0; see below.) Even with it, fetch resolves the name again; on Node.js
> add the connect-time guard `createSafeLookup()` (below) for a strict guarantee.
>
> **Address policy:** `allowLocalhost` governs loopback/unspecified addresses (`localhost`,
> `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`); `allowPrivateIPs` governs every other private/reserved range.
> They are independent since 1.8.0 (`isDisallowedAddress(host, options)` exposes the rule).
>
> **Host lists:** an `allowedHosts` / `blockedHosts` entry covers the host and its subdomains;
> `*.example.com` or `.example.com` covers the subdomains only, `example.com:8443` one port, `*` every
> host. International names may be written as such (`bücher.de`).
>
> **Browsers:** `redirect: 'manual'` yields an opaque response whose target cannot be read, so
> `createSSRFProtection` rejects it with a `SecurityError`; pass `validateRedirects: false` in browsers
> if redirects must be followed.

### `createSafeClient(options?)` — AI Agent `fetch_url` & Webhook Presets

`createSafeClient` wraps `createClient` with `createSSRFProtection({ validateRedirects: true, maxRedirects: 5, ...options })` enabled out of the box, plus request guards for `blockedHeaders` (stripped), `maxRequestSize`/`maxBodySize`, `maxResponseSize` (Content-Length and streamed byte count), `customValidators`, and an optional per-host sliding-window limit (`enableRateLimiting`, `rateLimitWindow`, `rateLimitMax`). Violations reject with `SecurityError` (or `RateLimitError`):

- Validates the initial URL before any request executes.
- Forces `redirect: 'manual'` and intercepts `301`, `302`, `303`, `307`, and `308` responses with a `Location` header.
- Resolves each `Location` relative to the hop URL and re-runs `validateUrlForSSRF()` **before** issuing the next hop request (blocking `https://api.example.com/go` → `302 http://169.254.169.254/latest/meta-data/` before connecting).
- Strips credential headers on cross-origin redirects: `DEFAULT_SENSITIVE_HEADERS` (`authorization`, `cookie`, `proxy-authorization`, `x-api-key`, `api-key`, `x-auth-token`, `x-access-token`, `x-goog-api-key`, `x-csrf-token`, `x-xsrf-token`, `private-token`, `x-amz-security-token`). Add your own with `sensitiveHeaders: ['x-my-token']` (names are added to the defaults, which are always stripped).
- Rejects a redirect `Location` with `user:pass@`; `blockHttpsDowngrade: true` also rejects `https:` → `http:` hops.
- Replays registered request bodies for `307`/`308` without buffering a copy; a streamed upload that would need a replay fails with `SecurityError` (`type: 'redirect'`).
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
  isSafeFetchToolError,
  toAnthropicTool,
  toOpenAITool,
  toAISDKTool
} from 'advanced-client-fetch';
import { Agent } from 'undici';

const fetchUrl = createSafeFetchTool({
  // resolveHost: default createNodeDnsResolver() on Node.js / Bun / Deno; `false` disables it
  fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) },
  maxBytes: 2 * 1024 * 1024, // byte cap (headers + streamed body)
  timeoutMs: 15_000,         // deadline for the whole call, body included
  maxChars: 20_000,          // text returned to the model
  allowedContentTypes: ['text/', 'application/json', 'application/xml'],
  // allowedDomains / blockedDomains: aliases of allowedHosts / blockedHosts
  returnErrors: true         // failures resolve to { url, error: { code, message } }
});

fetchUrl.name;        // 'fetch_url'
fetchUrl.inputSchema; // JSON Schema: { url: string } (MCP tool shape)
const out = await fetchUrl.execute({ url: 'https://example.com' }, { abortSignal });
if (isSafeFetchToolError(out)) out.error.code; // e.g. 'url_not_allowed'
else out.text;                                 // { url, status, contentType, text, truncated, bytesRead }
```

**Default DNS check (since 1.9.0).** On Node.js / Bun / Deno the tool resolves every hostname
(initial URL and each redirect hop) with `createNodeDnsResolver()` and requires every address to be
public, so names such as `localtest.me` that resolve to `127.0.0.1` are blocked. It costs one cached
lookup per host and fails closed when DNS is unavailable. Pass your own `resolveHost`, or
`resolveHost: false` to only check IP literals. In browsers / Edge there is no DNS API and only
IP-literal hosts are checked. The connect-time `createSafeLookup()` dispatcher above closes the
remaining DNS-rebinding window.

- **Anthropic Messages API:** `tools: [toAnthropicTool(fetchUrl)]`, then for each `tool_use` block call
  `fetchUrl.execute(block.input)` and send the JSON result back as a `tool_result`.
- **OpenAI Chat Completions / Responses:** `tools: [toOpenAITool(fetchUrl, { strict: true })]`.
- **MCP servers:** register `{ name, description, inputSchema }` as-is and call `execute()` in the
  `tools/call` handler.
- **Vercel AI SDK:** `tools: { fetch_url: toAISDKTool(fetchUrl, jsonSchema) }` (pass the SDK's own
  `jsonSchema` helper from `ai`; no dependency is added). The adapter forwards `{ abortSignal }`.

By default errors (`SecurityError`, timeout, `ValidationError`, `NetworkError`) reject `execute()`.
With `returnErrors: true` they resolve to `{ url, error: { code, message } }` with `code` one of
`invalid_input`, `url_not_allowed`, `too_large`, `unsupported_content_type`, `timeout`, `aborted`,
`fetch_failed` (`SafeFetchToolErrorCode`); messages never contain resolved IP addresses, so the tool
cannot be used as a DNS oracle. `isSafeFetchToolError(value)` narrows the result and
`toSafeFetchToolError(error, url)` maps any error to the same shape. Non-2xx statuses resolve normally
with their `status`, so the model can see a 404 page.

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

Each preset configures defaults for timeouts, retries, caching and in-flight deduplication in its target runtime (presets never deduplicate or replay `POST`/`PUT` responses). Your own `plugins` are kept and run after the preset middleware (since 1.9.0). The Node.js preset caches only responses with explicit freshness headers (`createNodeClient({ cache: { requireCacheHeaders: false } })` restores the old "cache every 200 GET" behaviour). Options you pass always win over a specialised preset's defaults (e.g. `createAPIServerClient({ cache: false })`), and `headers` may be a plain object or a `Headers` instance. Presets do not configure proxies, agents or cookies; pass a custom `transport` / `cookies` option instead. The browser preset sends no `User-Agent` header (it would force CORS preflights).

---

## Axios Adapter (`advanced-client-fetch-axios-adapter`)

Axios-compatible API backed by `advanced-client-fetch`:

```typescript
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({ baseURL: 'https://api.example.com', timeout: 5000 });

api.defaults.headers!.common['x-app'] = 'web';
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

Set `allowAbsoluteUrls: false` (axios ≥ 1.8 option, client-wide or per request) to keep every `url` below `baseURL`; protocol-relative `//evil.example/x` is treated as a path below `baseURL` (`<baseURL>/evil.example/x`) and `../` / encoded dot segments that would escape it reject with `ERR_INVALID_URL`. Core client options such as `fetchOptions` (e.g. an undici `dispatcher`) and `transport` are accepted too.

Supports `.get/.post/.put/.patch/.delete/.head/.options/.request`, calling the instance as `api(config)` / `api(url, config)`, `.create()`, mutable `defaults`, `interceptors` with axios ordering (request interceptors run in reverse insertion order; `onRejected` handlers can recover), per-request `baseURL`, `params`/`paramsSerializer`, `validateStatus`, basic `auth`, `CancelToken` (`new CancelToken(executor)` and `CancelToken.source()`, with `reason` / `promise` / `throwIfRequested()`), `getUri`, `isAxiosError`, `isCancel`, and axios error codes. `instance.create()` starts from the instance's current `defaults` (including changes made after the instance was created), `defaults.headers.common` and per-method groups exist up front, and response headers have case-insensitive `get()` / `has()` helpers (non-enumerable, so keys and JSON are unchanged).

---

## Error Hierarchy & Type Guards

- `ClientError` (`4xx`), `ServerError` (`5xx`) — carry `status`, `response` (still readable) and `data` (parsed error body)
- `NetworkError` (transport failure), `AdvancedClientFetchAbortError` (`reason: 'aborted' | 'timeout'`), `TimeoutError`
- `SecurityError` (`type: 'ssrf' | 'redirect' | 'header' | 'size' | 'validator'`; also for connections refused by `createSafeLookup`), `RateLimitError`, `CircuitBreakerError`, `ValidationError` (bad URL, `maxContentLength`/`maxBodyLength`, `schema` failures)
- `advanced-client-fetch` and `advanced-client-fetch/all` share one copy of core (since 1.8.0), so `instanceof` checks work across both entry points.
- Library errors are never re-wrapped; other errors thrown by your middleware are passed through unchanged.
- Type guards: `isHttpError`, `isNetworkError`, `isTimeoutError` (true for client timeouts too), `isAbortError`, `isSecurityError`, `isRetryError`, `isRateLimitError`, `isCircuitBreakerError`

Key generators: `hashKey`/`createKeyGenerator` accept `'fnv' | 'md5' | 'sha256' | 'base64' | 'none'`. `'fnv'` (default) is a fast, unkeyed, non-cryptographic 64-bit hash: fine for keys, never a security boundary. `'sha256'` and `'md5'` compute real SHA-256 / MD5 since 1.9.1 (before, they returned the FNV hash).

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
