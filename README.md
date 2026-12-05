# advanced-client-fetch

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18+-green.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

Fetch-first universal HTTP client for Node.js, Browsers, Edge, Deno, and Bun with composable middleware plugins, RFC 9111 caching, request deduplication, SSRF protection, and an optional Axios adapter.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Axios Adapter →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)** · **[Changelog →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)**

## Install

```bash
npm install advanced-client-fetch
```

## Quick Start

```ts
import {
  createClient,
  retry,
  timeout,
  cache,
  dedupe,
  isSafeUrl
} from 'advanced-client-fetch/all';

if (!isSafeUrl('https://api.example.com/users')) {
  throw new Error('Blocked unsafe SSRF target');
}

const api = createClient({
  baseURL: 'https://api.example.com',
  plugins: [
    retry({ retries: 3, minDelay: 100, maxDelay: 2000 }),
    timeout({ timeout: 5000 }),
    dedupe({ maxAge: 30000 }),
    cache({ ttl: 60000 })
  ]
});

const { data, status, meta } = await api.get('/users');
```

## Core & Plugin Summary

| Feature | Entry Point | Description |
|---------|-------------|-------------|
| `createClient` / `createDefaultClient` | `advanced-client-fetch` | Fetch-first client with async interceptors & custom `transport` |
| `isSafeUrl` / `validateUrlForSSRF` | `advanced-client-fetch` | SSRF protection blocking loopback, private, link-local & mapped IPv6 |
| `retry` / `timeout` | `advanced-client-fetch/all` | Exponential backoff (`Retry-After` aware) & AbortController timeouts |
| `cache` / `dedupe` | `advanced-client-fetch/all` | Safe `Response.clone()` in-memory caching & in-flight deduplication |
| `rateLimit` / `circuitBreaker` / `metrics` | `advanced-client-fetch/all` | Resilience, fault tolerance, and request timing telemetry |
| `createNodeClient` / `Edge` / `Browser` / `Deno` / `Bun` | `advanced-client-fetch/all` | Runtime-tuned client presets |
| `createAxiosAdapter` | `advanced-client-fetch-axios-adapter` | Drop-in Axios compatibility layer |

## Documentation & Links

- **[Full Guide, Plugin Options, Presets & Recipes →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive 5-Scenario Playground (Retry, Dedupe, Cache, Timeout, SSRF) →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
