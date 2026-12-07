# advanced-client-fetch

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

**SSRF-Safe HTTP Client for AI Agents, Webhooks & Modern Apps.** Zero runtime dependencies, fetch-first universal runtime support (Node 18+, Browsers, Edge, Deno, Bun), hop-by-hop redirect SSRF protection, composable retry/dedupe/cache middleware, and an optional Axios adapter.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Axios Adapter →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)** · **[Changelog →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)**

## Install

```bash
npm install advanced-client-fetch
```

## Quick Start: SSRF-Safe Client (`createSafeClient`)

`createSafeClient` validates the initial URL AND every `301/302/303/307/308` redirect hop (`redirect: 'manual'`) before issuing the request, blocks loopback/private/cloud-metadata/mapped-IPv6 targets, enforces `maxRedirects`, and strips `Authorization`/`Cookie` headers across cross-origin redirects:

```ts
import { createSafeClient } from 'advanced-client-fetch';
import { retry, timeout, dedupe, cache } from 'advanced-client-fetch/all';

// Drop-in fetcher for AI Agent `fetch_url` tools & webhook dispatchers
const safeFetch = createSafeClient({
  timeout: 5000,
  maxRedirects: 5,
  validateRedirects: true,
  onSecurityViolation: (v) => console.warn('Blocked SSRF:', v.type, v.url),
  plugins: [retry({ retries: 2 }), dedupe(), cache({ ttl: 30000 })]
});

// Blocks direct 169.254.169.254, [::ffff:7f00:1], AND 302 -> metadata redirect chains!
const { data, status } = await safeFetch.get('https://api.example.com/public-feed');
```

## Core & Plugin Summary

| Feature | Entry Point | Description |
|---------|-------------|-------------|
| `createSafeClient(opts?)` | `advanced-client-fetch` | SSRF-safe client with per-hop redirect validation & credential stripping |
| `createSSRFProtection(opts?)` | `advanced-client-fetch` | Middleware blocking IPv4/IPv6/FQDN/multicast/metadata SSRF & unsafe redirect hops |
| `isSafeUrl` / `validateUrlForSSRF` | `advanced-client-fetch` | Fast URL & hostname SSRF validators |
| `createClient` / `createDefaultClient` | `advanced-client-fetch` | Zero-dep fetch-first client with async interceptors & custom `transport` |
| `retry` / `timeout` / `dedupe` / `cache` / `cacheWithSWR` | `advanced-client-fetch/all` | Exponential backoff (`Retry-After`), `AbortController` timeouts, coalescing & SWR caching |
| `rateLimit` / `circuitBreaker` / `metrics` | `advanced-client-fetch/all` | Isolated sliding-window circuit breaker, rate limiter, and timing telemetry |
| `createNodeClient` / `Edge` / `Browser` / `Deno` / `Bun` | `advanced-client-fetch/all` | Runtime-tuned client presets |
| `createAxiosAdapter` | `advanced-client-fetch-axios-adapter` | Drop-in Axios compatibility layer (~3 KB gzipped) |

## Documentation & Links

- **[Full Guide: AI Agent `fetch_url`, Webhooks, Plugins & Presets →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Playground & Redirect-Chain SSRF Simulator →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
