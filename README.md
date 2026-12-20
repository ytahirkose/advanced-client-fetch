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

- `advanced-client-fetch` — core client, SSRF guards, `createNodeDnsResolver`, `createSafeFetchTool`, bounded SSE/NDJSON parsers, cookies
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
> performs its own DNS lookup afterwards, so a small time-of-check/time-of-use window remains — pin
> the resolved IP in a custom transport if you need airtight protection. In browsers, redirect
> targets cannot be inspected (`opaqueredirect`), so `createSafeClient` rejects redirects there;
> use it server-side.
>
> Plugins passed to `createSafeClient` run *inside* the SSRF middleware (once per redirect hop).
> Avoid response caches/dedupe there unless you understand that interaction; keep a safe client lean.

Security violations reject with typed errors: `SecurityError` (`type`: `ssrf` | `redirect` | `header` | `size` | `validator`) and `RateLimitError`.

## Comparison

| Feature | `advanced-client-fetch` | `ky` | `ofetch` | `undici` |
|---------|:-----------------------:|:----:|:--------:|:--------:|
| Per-hop redirect SSRF validation | Built-in (`createSafeClient`) | No | No | No |
| Optional DNS-rebinding hook (`node:dns/promises`) | Built-in (`createNodeDnsResolver`) | No | No | Custom |
| AI agent `fetch_url` tool + HTML stripping | Built-in (`createSafeFetchTool`) | No | No | No |
| Bounded SSE & NDJSON parsers (`maxEventBytes`, `[DONE]`) | Built-in (`client.sse` / `ndjson`) | No | No | `EventSource` (Node) |
| Retry / dedupe / SWR cache / rate-limit / circuit breaker | Built-in (`/all`) | Retry only | Retry only | Interceptors |
| Universal (Node, Browser, Edge, Deno, Bun) | Yes | Yes | Yes | Node only |
| Runtime dependencies | **0** | **0** | 2 (`destr`, `ufo`...) | 0 (large C/JS core) |

## Core & Plugin Summary

| Feature | Entry Point | Description |
|---------|-------------|-------------|
| `createSafeClient(opts?)` | `advanced-client-fetch` | SSRF-hardened client with per-hop redirect validation & credential stripping |
| `createNodeDnsResolver(opts?)` | `advanced-client-fetch` | Dynamic `node:dns/promises` resolver hook with optional TTL cache (browser/Edge-safe) |
| `createSafeFetchTool(opts?)` | `advanced-client-fetch` | AI-agent `fetch_url` tool with SSRF checks, byte cap, HTML stripping & char truncation |
| `client.sse` / `parseSSEStream` | `advanced-client-fetch` | Bounded SSE stream parser (`maxEventBytes`, `maxEvents`, `[DONE]`, abort cleanup) |
| `client.ndjson` / `parseNDJSONStream` | `advanced-client-fetch` | Bounded NDJSON stream parser (`maxLineBytes`, `maxEvents`, `ignoreInvalidLines`) |
| `createSSRFProtection(opts?)` | `advanced-client-fetch` | Middleware blocking IPv4/IPv6/FQDN/multicast/metadata SSRF & unsafe redirect hops |
| `isSafeUrl` / `validateUrlForSSRF` | `advanced-client-fetch` | Fast URL & hostname SSRF validators |
| `createClient` / `createDefaultClient` | `advanced-client-fetch` | Zero-dep fetch-first client with async interceptors & custom `transport` |
| `retry` / `timeout` / `dedupe` / `cache` / `cacheWithSWR` | `advanced-client-fetch/all` | Exponential backoff with full jitter (`Retry-After`), `AbortController` timeouts, in-flight GET coalescing & SWR caching |
| `rateLimit` / `circuitBreaker` / `metrics` | `advanced-client-fetch/all` | Fixed- or sliding-window rate limiter, circuit breaker with sliding failure window, timing telemetry |
| `createNodeClient` / `Edge` / `Browser` / `Deno` / `Bun` | `advanced-client-fetch/all` | Runtime-tuned client presets |
| `createAxiosAdapter` | `advanced-client-fetch-axios-adapter` | Drop-in Axios compatibility layer (~3 KB gzipped) |

## Documentation & Links

- **[Full Guide: AI Agent `fetch_url`, Webhooks, Plugins & Presets →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Playground & Redirect-Chain SSRF Simulator →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
