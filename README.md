# advanced-client-fetch

Fetch-based HTTP client for Node.js 18+, browsers, Edge, Deno, and Bun with per-hop SSRF validation, bounded SSE/NDJSON streaming, and composable plugins. Zero runtime dependencies.

[![npm](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![CI](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml)
[![Demo](https://img.shields.io/badge/demo-live-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

[Demo](https://ytahirkose.github.io/advanced-client-fetch/) · [Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) · [Security](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md) · [Axios Adapter](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md) · [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)

## Install

```bash
npm install advanced-client-fetch
```

- `advanced-client-fetch`: core client, SSRF guards, `createSafeFetchTool`, bounded SSE/NDJSON parsers, Standard Schema validation, `createMockTransport`.
- `advanced-client-fetch/all`: core plus plugins (`retry`, `cache`, `dedupe`, `rateLimit`, `circuitBreaker`, `idempotencyKey`) and runtime presets.

## Quick Start

```ts
import { createNodeDnsResolver, createSafeClient } from 'advanced-client-fetch';
import { retry } from 'advanced-client-fetch/all';

const safeFetch = createSafeClient({
  timeout: 5000,
  maxRedirects: 5,
  maxResponseSize: 5 * 1024 * 1024,
  resolveHost: createNodeDnsResolver({ ttlMs: 0 }),
  blockHttpsDowngrade: true,
  plugins: [retry({ retries: 2 })],
});

const { data, status } = await safeFetch.get('https://api.example.com/feed');
```

`createSafeClient` validates the initial URL and every redirect hop (`redirect: 'manual'`), blocks loopback/private/metadata IP ranges (including IPv4-mapped/translated IPv6), and strips `DEFAULT_SENSITIVE_HEADERS` on cross-origin redirects.

## AI Agent Tool & Bounded Streaming

```ts
import { createClient, createSafeFetchTool, toAnthropicTool } from 'advanced-client-fetch';

const fetchUrl = createSafeFetchTool({
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000,
  maxChars: 20_000,
  allowedContentTypes: ['text/', 'application/json'],
  allowedDomains: ['docs.example.com'],
  returnErrors: true,
});

const tool = toAnthropicTool(fetchUrl); // also: toOpenAITool, toAISDKTool

const llm = createClient({ baseURL: 'https://api.openai.com' });
for await (const event of llm.sse('/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  body: { model: 'gpt-4o-mini', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  maxEventBytes: 1024 * 1024,
  maxEvents: 1000,
})) {
  process.stdout.write(event.data);
}
```

## Security Notes

`createSafeFetchTool()` checks DNS by default on Node.js, Bun, and Deno. `createSafeClient()` checks IP literals only unless you pass `resolveHost: createNodeDnsResolver()`, and on Node.js you should also pass `createSafeLookup()` via an undici `Agent` dispatcher to close the DNS-rebinding window. Set `allowAbsoluteUrls: false` when paths come from user or LLM input so default credentials stay on `baseURL`. Full threat model and limits: [SECURITY.md](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md).

## Core API

| Export | Entry point | Purpose |
| --- | --- | --- |
| `createSafeClient` / `createSafeLookup` | `advanced-client-fetch` | Hop-by-hop SSRF client and connect-time Node.js DNS guard |
| `createSafeFetchTool` | `advanced-client-fetch` | Bounded `fetch_url` tool with HTML stripping and provider adapters |
| `client.sse` / `client.ndjson` | `advanced-client-fetch` | Bounded SSE and NDJSON stream parsers |
| `createClient` + `schema` option | `advanced-client-fetch` | Fetch client with Standard Schema response validation |
| `createMockTransport` | `advanced-client-fetch` | In-memory transport for offline tests |
| `retry`, `cache`, `dedupe`, `rateLimit`, `circuitBreaker` | `advanced-client-fetch/all` | Composable resilience plugins and runtime presets |

## When to use

Use `ky` if you want a minimal fetch wrapper without SSRF or streaming helpers, `undici` if you are Node-only and want direct dispatcher control, or `guarded-fetch` if you only need a guarded `fetch` function on Node.js. Pick `advanced-client-fetch` when you need zero-dependency SSRF checks, bounded SSE/NDJSON, AI `fetch_url` tool adapters, and optional retry/cache plugins in one package across runtimes.

## Docs

- [Full Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) · [Migration](https://github.com/ytahirkose/advanced-client-fetch/blob/main/MIGRATION.md) · [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)
- [SECURITY.md](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md) · [AGENTS.md](https://github.com/ytahirkose/advanced-client-fetch/blob/main/AGENTS.md) · [llms.txt](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms.txt) · [llms-full.txt](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms-full.txt)

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
