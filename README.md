# advanced-client-fetch

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

**SSRF-hardened HTTP Client for AI Agents, Webhooks & Modern Apps.** Zero runtime dependencies, fetch-first universal runtime support (Node 18+, Browsers, Edge, Deno, Bun — Node 18 is EOL; covered by a runtime smoke test in CI), hop-by-hop redirect SSRF validation, composable retry/dedupe/cache middleware, and an optional Axios adapter.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Security →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md)** · **[llms.txt →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms.txt)** · **[Axios Adapter →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)** · **[Changelog →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)**

## Install

```bash
npm install advanced-client-fetch
```

One package, two entry points:

- `advanced-client-fetch` — core client, SSRF guards (`createSafeClient`, `createSafeLookup`), `createNodeDnsResolver`, `createSafeFetchTool` (+ `toAnthropicTool` / `toOpenAITool` / `toAISDKTool`), bounded SSE/NDJSON parsers, Standard Schema response validation, cookies, `createMockTransport` (offline tests)
- `advanced-client-fetch/all` — everything in core **plus** plugins (`retry`, `cache`, `dedupe`, `idempotencyKey`, ...) and runtime presets

## Quick Start: SSRF-Hardened Client (`createSafeClient`)

`createSafeClient` validates the initial URL AND every `301/302/303/307/308` redirect hop (`redirect: 'manual'`) before issuing the request, blocks loopback/private/reserved/cloud-metadata IP literals (including IPv4-mapped, IPv4-translated `::ffff:0:0:0/96`, NAT64 and 6to4 IPv6 forms), enforces `maxRedirects`, and strips credential headers on cross-origin redirects (`Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `X-CSRF-Token`, `X-XSRF-Token`, `Private-Token`, `X-Amz-Security-Token` — exported as `DEFAULT_SENSITIVE_HEADERS`). A redirect `Location` containing `user:pass@` is rejected:

```ts
import { createSafeClient, createNodeDnsResolver } from 'advanced-client-fetch';
import { retry } from 'advanced-client-fetch/all';

// Fetcher for AI Agent `fetch_url` tools & webhook dispatchers
const safeFetch = createSafeClient({
  timeout: 5000,
  maxRedirects: 5,
  maxResponseSize: 5 * 1024 * 1024,
  // Dynamically imports `node:dns/promises` — safe in browser/Edge bundles
  resolveHost: createNodeDnsResolver({ ttlMs: 0 }),
  // Strip your own credential headers too on cross-origin redirects
  sensitiveHeaders: ['x-my-token'], // added to DEFAULT_SENSITIVE_HEADERS (always stripped)
  blockHttpsDowngrade: true, // reject https: -> http: redirects (default: false)
  onSecurityViolation: (v) => console.warn('Blocked:', v.type, v.url),
  plugins: [retry({ retries: 2 })]
});

// Every method resolves to a ClientResponse envelope: { data, status, statusText, headers, request, meta }
const { data, status } = await safeFetch.get('https://api.example.com/public-feed');
```

## AI Agent `fetch_url` Tool & Bounded SSE / NDJSON Streaming

```ts
import { createClient, createSafeFetchTool, isSafeFetchToolError } from 'advanced-client-fetch';

// 1. Ready-to-register tool object ({ name, description, inputSchema, execute })
//    On Node.js / Bun / Deno every hostname is resolved and must be public (default since 1.9.0),
//    so `http://localtest.me/` (-> 127.0.0.1) is blocked too.
const fetchUrlTool = createSafeFetchTool({
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000,
  maxChars: 20_000,
  allowedContentTypes: ['text/', 'application/json'], // reject PDFs, images, ... before reading
  returnErrors: true // failures resolve to { url, error: { code, message } } instead of throwing
});
const result = await fetchUrlTool.execute({ url: 'https://example.com/docs' });
if (isSafeFetchToolError(result)) {
  // result.error.code: 'invalid_input' | 'url_not_allowed' | 'too_large' |
  //   'unsupported_content_type' | 'timeout' | 'aborted' | 'fetch_failed' (no resolved IPs in messages)
} else {
  // { url, status, contentType, text, truncated, bytesRead }
}

// 2. Bounded SSE streaming (stops cleanly on `data: [DONE]`, caps bytes/events)
const llm = createClient({ baseURL: 'https://api.openai.com' });
for await (const event of llm.sse('/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  body: { model: 'gpt-4o-mini', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  maxEventBytes: 1024 * 1024,
  maxEvents: 1000
})) {
  process.stdout.write(event.data);
}
```

> **What "SSRF-safe" covers.** `createSafeFetchTool()` resolves hostnames by default on Node.js /
> Bun / Deno (`createNodeDnsResolver()`; one cached lookup per host, fails closed when DNS is
> unavailable; opt out with `resolveHost: false`). `createSafeClient()` has no default resolver:
> without `resolveHost`, only IP-literal hosts are checked and a public hostname that resolves to a
> private address (or DNS rebinding) is **not** detected. With
> `resolveHost` (such as `createNodeDnsResolver()`), every resolved address must pass, but fetch
> performs its own DNS lookup afterwards, so a time-of-check/time-of-use window remains. On Node.js,
> close it with `createSafeLookup()` (below), which checks the address the socket actually
> connects to. In browsers, redirect targets cannot be inspected (`opaqueredirect`), so
> `createSafeClient` rejects redirects there; use it server-side.
>
> Plugins passed to `createSafeClient` run *inside* the SSRF middleware (once per redirect hop).
> Avoid response caches/dedupe there unless you understand that interaction; keep a safe client lean.

### DNS-rebinding-safe connections on Node.js (`createSafeLookup`)

`createSafeLookup()` is a drop-in `lookup` for undici's `Agent` (Node's built-in `fetch`) and for
`http(s).Agent`. Every address DNS returns must be public, otherwise the connection fails with an
`ESSRF` error. Pass the dispatcher through the new `fetchOptions`:

```ts
import { Agent } from 'undici'; // npm i undici (Node's fetch accepts an undici dispatcher)
import { createSafeClient, createSafeLookup } from 'advanced-client-fetch';

const dispatcher = new Agent({ connect: { lookup: createSafeLookup() } });
const safeFetch = createSafeClient({ fetchOptions: { dispatcher } });
```

IP-literal URLs never reach `lookup`, so keep `createSafeClient` in front (it rejects them and checks
every redirect hop). With an HTTP proxy the socket connects to the proxy, so only the proxy address
is checked.

### Never send default credentials to another host (`allowAbsoluteUrls: false`)

When a path can come from user or LLM input, an absolute URL would otherwise replace `baseURL` and
receive your default `Authorization` header:

```ts
const api = createClient({
  baseURL: 'https://api.example.com/v1',
  headers: { authorization: `Bearer ${token}` },
  allowAbsoluteUrls: false
});
await api.get(userPath); // 'https://evil.test/x' -> https://api.example.com/v1/https://evil.test/x
// '//evil.test/x' -> https://api.example.com/v1/evil.test/x
// '../admin', '%2e%2e/admin' -> ValidationError (the path stays below /v1, since 1.9.0)
```

With the default `allowAbsoluteUrls: true`, an absolute URL replaces `baseURL` (axios / fetch
semantics); a protocol-relative `//host/...` is passed through as is (browsers resolve it against the
page origin, Node rejects it). With `allowAbsoluteUrls: false` it becomes a path below `baseURL` (see above). `isWithinBaseURL(url, baseURL)` exposes the containment check (it also rejects encoded dot segments such as `..%2f`).

Security violations reject with typed errors: `SecurityError` (`type`: `ssrf` | `redirect` | `header` | `size` | `validator`) and `RateLimitError`.

## Validate responses with any Standard Schema library

```ts
import { z } from 'zod'; // or valibot, arktype, effect/schema ...
const User = z.object({ id: z.number(), name: z.string() });

const { data } = await api.get<z.infer<typeof User>>('/users/1', { schema: User });
// invalid body -> ValidationError (field: 'schema', value: issues[])
```

## Use the `fetch_url` tool with Claude, OpenAI, the Vercel AI SDK or MCP

```ts
import { createSafeFetchTool, toAnthropicTool, toOpenAITool, toAISDKTool } from 'advanced-client-fetch';
import { jsonSchema } from 'ai'; // only for the Vercel AI SDK adapter

// Deadline covers headers + body; DNS is checked by default on Node.js; errors come back as data
const fetchUrl = createSafeFetchTool({
  timeoutMs: 15_000,
  returnErrors: true,
  allowedDomains: ['docs.example.com'], // optional (alias of allowedHosts); blockedDomains too
});

// Anthropic Messages API:  tools: [toAnthropicTool(fetchUrl)]
// OpenAI Chat Completions: tools: [toOpenAITool(fetchUrl, { strict: true })]
// Vercel AI SDK:           tools: { fetch_url: toAISDKTool(fetchUrl, jsonSchema) }  (no dependency on `ai`)
// MCP: the tool already has the MCP shape { name, description, inputSchema }
const result = await fetchUrl.execute({ url: 'https://example.com/docs' }, { abortSignal });
```

With `returnErrors: true`, a blocked URL, timeout or oversized body resolves to
`{ url, error: { code, message } }` that you can hand straight back to the model;
`toSafeFetchToolError(err, url)` produces the same shape from any error if you keep the throwing default.

## Test without a network (`createMockTransport`)

```ts
import { createClient, createMockTransport } from 'advanced-client-fetch';
import { retry } from 'advanced-client-fetch/all';

const transport = createMockTransport([
  { method: 'GET', url: '/users/1', reply: { body: { id: 1, name: 'Ada' } } }, // JSON body
  { url: /\/flaky$/, reply: { status: 503 }, times: 2 },                     // first 2 calls
  { url: /\/flaky$/, reply: { body: 'ok' } }
]);
const api = createClient({ baseURL: 'https://api.test', transport, plugins: [retry({ retries: 2, minDelay: 1 })] });

(await api.get('/users/1')).data; // { id: 1, name: 'Ada' }
(await api.get('/flaky')).data;   // 'ok' after two 503s
transport.calls.length;           // 4 recorded Request clones
```

Routes match by method, exact URL, path, `RegExp` or predicate; replies can be a `Response`, a
`{ status, headers, body, delayMs }` object (delays respect aborts) or a function. Unmatched
requests get a `404` (or `fallback`).

## Upgrading to 1.9 / 1.10: default behaviour changes

| Change | Opt out / restore |
|--------|-------------------|
| `createSafeFetchTool()` checks DNS on Node.js / Bun / Deno | `resolveHost: false` (or pass your own `resolveHost`) |
| Credential headers in `DEFAULT_SENSITIVE_HEADERS` are stripped on cross-origin redirects (`createSafeClient`, fetch tool) | none (security fix); `sensitiveHeaders: [...]` adds names |
| `allowAbsoluteUrls: false` also keeps the *path* below `baseURL` (`../admin` → `ValidationError`) | none (security fix) |
| `MemoryCookieJar` rejects public-suffix `Domain=` cookies and is bounded (50 per domain, 3000 total, 4096 bytes each) | `createCookieJar({ isPublicSuffix, maxCookiesPerDomain, maxCookies, maxCookieSize })` |
| `createNodeClient()` caches only responses with `Cache-Control: max-age`/`s-maxage` or `Expires` | `createNodeClient({ cache: { requireCacheHeaders: false } })` |
| `rateLimit()` keys by request origin (`defaultRateLimitKey`) | `rateLimit({ ..., keyGenerator: (req) => req.url })` |
| `cache()` never stores `Set-Cookie`, streaming/raw (`stream`, `document`) or > `maxEntryBytes` (5 MiB) responses; unsafe methods invalidate the URL | `cache({ maxEntryBytes })` changes the size limit |
| Presets keep your `plugins` (they run after the preset middleware) | — |
| Error bodies of `responseType: 'stream'` / `'document'` / `sse()` / `ndjson()` are not read (`error.data` is `undefined`, `error.response.body` stays readable) | — |
| 1.9.1: `dedupe()` keeps callers with different credential headers apart (exact comparison, also with a custom `keyGenerator`); `cacheAuthenticated` entries are per credential set; invalid `sensitiveHeaders` names throw at creation; `hashKey('sha256' \| 'md5')` are real; `cache()` / `cacheWithSWR()` also skip requests with `X-API-Key` and the other `DEFAULT_SENSITIVE_HEADERS` (plus the client's `sensitiveHeaders`); `Expires` sets the TTL (past/invalid → not cached) | `cacheAuthenticated: true` |
| 1.9.1: `dedupe({ maxAge })` keeps a response only once its whole body arrived, up to `maxEntryBytes` (5 MiB); memory stores keep at most 50 MiB in total | `maxEntryBytes`, `maxTotalBytes` |
| 1.9.1: the rest of `retry({ totalTimeout })` also bounds reading a buffered body (`timeoutPerAttempt` still ends at the headers) | — |
| 1.9.1: `MemoryCookieJar` matches `__Secure-`/`__Host-` case-insensitively; an `http:` response cannot overwrite a `Secure` cookie | — (RFC 6265bis) |
| 1.9.2: `dedupe({ maxAge })` reuses only what `cache()` would (no `Set-Cookie`, `no-store`, `private`, `no-cache`, `Vary: *`); concurrent `GET`/`HEAD`/`OPTIONS` `dedupe()` callers never share a `Set-Cookie` response (followers send their own request; unsafe methods are never sent twice) | — (security fix) |
| 1.9.3: `dedupe()` keeps requests with different `Range` / conditional headers apart, and never hands a response to a caller with other values of the headers in its `Vary` | — (security fix) |
| 1.9.4: `query` dates are sent as ISO 8601 and plain objects as JSON; `circuitBreaker()` does not count requests aborted by the caller | pass strings / a custom `querySerializer` |
| 1.10.0: `blockedHosts` / `allowedHosts` entries such as `*.example.com`, `.example.com`, `bücher.de` or `example.com:8080` take effect (they never matched before) | — (security fix) |
| 1.10.0: `timeout()` and `retry({ totalTimeout })` no longer cut a raw `Response` download after its headers arrived | pass a `signal` with your own deadline |

See the [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md) for every fix.

## Comparison

| Feature | `advanced-client-fetch` | `ky` 2.x | `ofetch` | `undici` | `guarded-fetch` |
|---------|:-----------------------:|:--------:|:--------:|:--------:|:---------------:|
| Per-hop redirect SSRF validation | Built-in (`createSafeClient`) | No | No | No (SSRF interceptor proposed upstream) | Yes |
| DNS-rebinding protection | `createNodeDnsResolver` pre-check + `createSafeLookup` connect-time check | No | No | Custom `connect.lookup` | Yes (DNS pinning) |
| Credential headers stripped on cross-origin redirects | Yes (`DEFAULT_SENSITIVE_HEADERS`, configurable) | — | — | — | Yes (header sanitising) |
| Standard Schema response validation | Built-in (`schema`) | Built-in (`.json(schema)`) | No | No | — |
| Total + per-attempt timeouts | `timeout`, `retry({ totalTimeout, timeoutPerAttempt })` | `totalTimeout` + `timeout` | `timeout` | Dispatcher timeouts | — |
| Response size cap | `maxContentLength` / `maxResponseSize` (streamed bytes counted) | `maxResponseSize` | — | `maxResponseSize` (dispatcher option) | Bounded reads |
| `dispatcher` / extra fetch options | `fetchOptions` | Yes | Yes | Native | — |
| AI agent `fetch_url` tool + HTML stripping + provider adapters | Built-in (`createSafeFetchTool`, `toAnthropicTool` / `toOpenAITool` / `toAISDKTool`) | No | No | No | No (a guarded `fetch`) |
| Bounded SSE & NDJSON parsers (`maxEventBytes`, `[DONE]`) | Built-in (`client.sse` / `ndjson`) | No | No | `EventSource` (Node) | — |
| Retry / dedupe / SWR cache / rate-limit / circuit breaker | Built-in (`/all`) | Retry (`Retry-After` aware) + hooks | Retry + hooks | Interceptors (retry, cache, dns, redirect) | — |
| In-memory mock transport | `createMockTransport` | — | — | `MockAgent` | — |
| Universal (Node, Browser, Edge, Deno, Bun) | Yes | Yes | Yes | Node only | Node.js (built on `undici`) |
| Runtime dependencies | **0** | **0** | 3 (`destr`, `ufo`, `node-fetch-native`) | 0 | 2 (`undici`, `ipaddr.js`) |

"—" means not a documented feature of that library. Cells reflect each project's public docs as of
December 2026; please open an issue if one is out of date.

## Core & Plugin Summary

| Feature | Entry Point | Description |
|---------|-------------|-------------|
| `createSafeClient(opts?)` | `advanced-client-fetch` | SSRF-hardened client with per-hop redirect validation & credential stripping |
| `createNodeDnsResolver(opts?)` | `advanced-client-fetch` | Dynamic `node:dns/promises` resolver hook with optional TTL cache (browser/Edge-safe) |
| `createSafeLookup(opts?)` | `advanced-client-fetch` | Connect-time (DNS-rebinding-safe) SSRF guard for undici `Agent` / `http.Agent` (Node.js) |
| `toAnthropicTool` / `toOpenAITool` / `toAISDKTool` | `advanced-client-fetch` | Convert `createSafeFetchTool()` (or any MCP-shaped tool) to provider tool definitions (AI SDK: pass its `jsonSchema`) |
| `createSafeFetchTool(opts?)` | `advanced-client-fetch` | AI-agent `fetch_url` tool with SSRF + default DNS checks (Node), byte cap, content-type allowlist, HTML stripping, char truncation and `returnErrors` |
| `isSafeFetchToolError` / `toSafeFetchToolError` | `advanced-client-fetch` | Narrow / build the `{ url, error: { code, message } }` tool failure shape |
| `createMockTransport(routes)` | `advanced-client-fetch` | In-memory transport for tests & demos (routes, `times`, delays, recorded `calls`) |
| `isWithinBaseURL` / `DEFAULT_SENSITIVE_HEADERS` | `advanced-client-fetch` | `baseURL` containment check / credential headers stripped on cross-origin redirects |
| `client.sse` / `parseSSEStream` | `advanced-client-fetch` | Bounded SSE stream parser (`maxEventBytes`, `maxEvents`, `[DONE]`, abort cleanup) |
| `client.ndjson` / `parseNDJSONStream` | `advanced-client-fetch` | Bounded NDJSON stream parser (`maxLineBytes`, `maxEvents`, `ignoreInvalidLines`) |
| `createSSRFProtection(opts?)` | `advanced-client-fetch` | Middleware blocking IPv4/IPv6/FQDN/multicast/metadata SSRF & unsafe redirect hops |
| `isSafeUrl` / `validateUrlForSSRF` | `advanced-client-fetch` | Fast URL & hostname SSRF validators |
| `createClient` / `createDefaultClient` | `advanced-client-fetch` | Zero-dep fetch-first client with async interceptors & custom `transport` |
| `retry` / `timeout` / `dedupe` / `cache` / `cacheWithSWR` | `advanced-client-fetch/all` | Exponential backoff with full jitter (`Retry-After`), `AbortController` timeouts, in-flight GET coalescing & SWR caching |
| `rateLimit` / `circuitBreaker` / `metrics` | `advanced-client-fetch/all` | Fixed- or sliding-window rate limiter (per origin by default), circuit breaker with sliding failure window, timing telemetry |
| `idempotencyKey()` | `advanced-client-fetch/all` | One `Idempotency-Key` per logical `POST`/`PATCH`, reused across retries |
| `createNodeClient` / `Edge` / `Browser` / `Deno` / `Bun` | `advanced-client-fetch/all` | Runtime-tuned client presets |
| `createAxiosAdapter` | `advanced-client-fetch-axios-adapter` | Axios-compatible layer (~5 KB gzipped; `allowAbsoluteUrls`, `CancelToken`, interceptors) |

## Documentation & Links

- **[Full Guide: AI Agent `fetch_url`, Webhooks, Plugins & Presets →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[llms-full.txt (complete docs for AI assistants) →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms-full.txt)** — also shipped in the package (`advanced-client-fetch/llms-full.txt`)
- **[Interactive Playground & Redirect-Chain SSRF Simulator →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
