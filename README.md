# advanced-client-fetch

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

**SSRF-hardened HTTP Client for AI Agents, Webhooks & Modern Apps.** Zero runtime dependencies, fetch-first universal runtime support (Node 18+, Browsers, Edge, Deno, Bun), hop-by-hop redirect SSRF validation, composable retry/dedupe/cache middleware, and an optional Axios adapter.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Security →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md)** · **[llms.txt →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms.txt)** · **[Axios Adapter →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)** · **[Changelog →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)**

## Install

```bash
npm install advanced-client-fetch
```

One package, two entry points:

- `advanced-client-fetch` — core client, SSRF guards (`createSafeClient`, `createSafeLookup`), `createNodeDnsResolver`, `createSafeFetchTool` (+ `toAnthropicTool` / `toOpenAITool`), bounded SSE/NDJSON parsers, Standard Schema response validation, cookies
- `advanced-client-fetch/all` — everything in core **plus** plugins (`retry`, `cache`, `dedupe`, ...) and runtime presets

The `@advanced-client-fetch/*` workspace packages in this repository are internal build inputs and are not published.

## Quick Start: SSRF-Hardened Client (`createSafeClient`)

`createSafeClient` validates the initial URL AND every `301/302/303/307/308` redirect hop (`redirect: 'manual'`) before issuing the request, blocks loopback/private/reserved/cloud-metadata IP literals (including IPv4-mapped, IPv4-translated `::ffff:0:0:0/96`, NAT64 and 6to4 IPv6 forms), enforces `maxRedirects`, and strips `Authorization`/`Cookie` headers across cross-origin redirects:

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
  onSecurityViolation: (v) => console.warn('Blocked:', v.type, v.url),
  plugins: [retry({ retries: 2 })]
});

// Every method resolves to a ClientResponse envelope: { data, status, statusText, headers, request, meta }
const { data, status } = await safeFetch.get('https://api.example.com/public-feed');
```

## AI Agent `fetch_url` Tool & Bounded SSE / NDJSON Streaming

```ts
import {
  createClient,
  createNodeDnsResolver,
  createSafeFetchTool
} from 'advanced-client-fetch';

// 1. Ready-to-register tool object ({ name, description, inputSchema, execute })
const fetchUrlTool = createSafeFetchTool({
  resolveHost: createNodeDnsResolver(),
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000,
  maxChars: 20_000
});
const result = await fetchUrlTool.execute({ url: 'https://example.com/docs' });
// -> { url, status, contentType, text, truncated, bytesRead }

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

> **What "SSRF-safe" covers.** Without `resolveHost`, only IP-literal hosts are checked: a public
> hostname that resolves to a private address (or DNS rebinding) is **not** detected. With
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
```

Security violations reject with typed errors: `SecurityError` (`type`: `ssrf` | `redirect` | `header` | `size` | `validator`) and `RateLimitError`.

## Validate responses with any Standard Schema library

```ts
import { z } from 'zod'; // or valibot, arktype, effect/schema ...
const User = z.object({ id: z.number(), name: z.string() });

const { data } = await api.get<z.infer<typeof User>>('/users/1', { schema: User });
// invalid body -> ValidationError (field: 'schema', value: issues[])
```

## Use the `fetch_url` tool with Claude, OpenAI or MCP

```ts
import { createSafeFetchTool, toAnthropicTool, toOpenAITool } from 'advanced-client-fetch';

const fetchUrl = createSafeFetchTool({ timeoutMs: 15_000 }); // deadline covers headers + body

// Anthropic Messages API:  tools: [toAnthropicTool(fetchUrl)]
// OpenAI Chat Completions: tools: [toOpenAITool(fetchUrl, { strict: true })]
// MCP: the tool already has the MCP shape { name, description, inputSchema }
// Vercel AI SDK passes { abortSignal } as the 2nd argument: fetchUrl.execute(input, { abortSignal })
const result = await fetchUrl.execute({ url: 'https://example.com/docs' });
```

## Comparison

| Feature | `advanced-client-fetch` | `ky` | `ofetch` | `undici` |
|---------|:-----------------------:|:----:|:--------:|:--------:|
| Per-hop redirect SSRF validation | Built-in (`createSafeClient`) | No | No | No |
| DNS-rebinding protection | Built-in (`createNodeDnsResolver` pre-check + `createSafeLookup` connect-time check) | No | No | Custom `connect.lookup` |
| Standard Schema response validation | Built-in (`schema`) | Built-in | No | No |
| `dispatcher` / extra fetch options | `fetchOptions` | Yes | Yes | Native |
| AI agent `fetch_url` tool + HTML stripping | Built-in (`createSafeFetchTool`) | No | No | No |
| Bounded SSE & NDJSON parsers (`maxEventBytes`, `[DONE]`) | Built-in (`client.sse` / `ndjson`) | No | No | `EventSource` (Node) |
| Retry / dedupe / SWR cache / rate-limit / circuit breaker | Built-in (`/all`) | Retry + hooks | Retry + hooks | Interceptors (retry, cache) |
| Universal (Node, Browser, Edge, Deno, Bun) | Yes | Yes | Yes | Node only |
| Runtime dependencies | **0** | **0** | 3 (`destr`, `ufo`, `node-fetch-native`) | 0 |

## Core & Plugin Summary

| Feature | Entry Point | Description |
|---------|-------------|-------------|
| `createSafeClient(opts?)` | `advanced-client-fetch` | SSRF-hardened client with per-hop redirect validation & credential stripping |
| `createNodeDnsResolver(opts?)` | `advanced-client-fetch` | Dynamic `node:dns/promises` resolver hook with optional TTL cache (browser/Edge-safe) |
| `createSafeLookup(opts?)` | `advanced-client-fetch` | Connect-time (DNS-rebinding-safe) SSRF guard for undici `Agent` / `http.Agent` (Node.js) |
| `toAnthropicTool` / `toOpenAITool` | `advanced-client-fetch` | Convert `createSafeFetchTool()` (or any MCP-shaped tool) to provider tool definitions |
| `createSafeFetchTool(opts?)` | `advanced-client-fetch` | AI-agent `fetch_url` tool with SSRF checks, byte cap, HTML stripping & char truncation |
| `client.sse` / `parseSSEStream` | `advanced-client-fetch` | Bounded SSE stream parser (`maxEventBytes`, `maxEvents`, `[DONE]`, abort cleanup) |
| `client.ndjson` / `parseNDJSONStream` | `advanced-client-fetch` | Bounded NDJSON stream parser (`maxLineBytes`, `maxEvents`, `ignoreInvalidLines`) |
| `createSSRFProtection(opts?)` | `advanced-client-fetch` | Middleware blocking IPv4/IPv6/FQDN/multicast/metadata SSRF & unsafe redirect hops |
| `isSafeUrl` / `validateUrlForSSRF` | `advanced-client-fetch` | Fast URL & hostname SSRF validators |
| `createClient` / `createDefaultClient` | `advanced-client-fetch` | Zero-dep fetch-first client with async interceptors & custom `transport` |
| `retry` / `timeout` / `dedupe` / `cache` / `cacheWithSWR` | `advanced-client-fetch/all` | Exponential backoff with full jitter (`Retry-After`), `AbortController` timeouts, in-flight GET coalescing & SWR caching |
| `rateLimit` / `circuitBreaker` / `metrics` | `advanced-client-fetch/all` | Fixed- or sliding-window rate limiter, circuit breaker with sliding failure window, timing telemetry |
| `createNodeClient` / `Edge` / `Browser` / `Deno` / `Bun` | `advanced-client-fetch/all` | Runtime-tuned client presets |
| `createAxiosAdapter` | `advanced-client-fetch-axios-adapter` | Drop-in Axios compatibility layer (~3.4 KB gzipped, supports `allowAbsoluteUrls`) |

## Documentation & Links

- **[Full Guide: AI Agent `fetch_url`, Webhooks, Plugins & Presets →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[llms-full.txt (complete docs for AI assistants) →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms-full.txt)** — also shipped in the package (`advanced-client-fetch/llms-full.txt`)
- **[Interactive Playground & Redirect-Chain SSRF Simulator →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
