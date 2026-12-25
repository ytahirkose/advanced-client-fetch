# advanced-client-fetch

An HTTP client built on `fetch` that can safely request URLs you do not control, such as a webhook address from a user or a link picked by an LLM. It checks every address and every redirect, so such a URL cannot reach your internal network.

[![npm](https://img.shields.io/npm/v/advanced-client-fetch.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![CI](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

## Install

```bash
npm install advanced-client-fetch
```

Works on Node.js 18+, Bun, Deno, edge runtimes and in browsers. No runtime dependencies. Use Node.js 22 or newer if you can: 18 and 20 no longer get security fixes.

## Fetch a URL you do not trust

```ts
import { createNodeDnsResolver, createSafeClient, isSecurityError } from 'advanced-client-fetch';

const http = createSafeClient({
  timeout: 5000,
  maxResponseSize: 5 * 1024 * 1024,
  resolveHost: createNodeDnsResolver()
});

try {
  const { data, status } = await http.get('https://example.com/');
  console.log(status, data);
} catch (error) {
  if (isSecurityError(error)) console.error('Blocked:', error.message);
  else throw error;
}
```

Every method resolves to `{ data, status, headers, ... }` with the parsed body in `data`. Statuses other than 2xx throw a `ClientError` or `ServerError`.

`createSafeClient` rejects private, loopback and cloud metadata addresses, checks each redirect before following it, and removes credential headers when a redirect leaves the origin. With `resolveHost` it also checks the addresses a host name resolves to.

## Give an LLM a fetch tool

```ts
import { createSafeFetchTool, toAnthropicTool } from 'advanced-client-fetch';

const fetchUrl = createSafeFetchTool({ returnErrors: true });

const tools = [toAnthropicTool(fetchUrl)]; // or toOpenAITool, toAISDKTool
const result = await fetchUrl.execute({ url: 'https://example.com/' });
```

The tool returns plain text with a size limit and a deadline. With `returnErrors` a failure comes back as `{ url, error: { code, message } }`, which you can hand to the model. The [guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) shows how to register it with OpenAI, Anthropic, the Vercel AI SDK and MCP servers.

## Read a stream

```ts
import { createClient } from 'advanced-client-fetch';

const llm = createClient({ baseURL: 'https://api.openai.com' });

for await (const event of llm.sse('/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  body: {
    model: process.env.OPENAI_MODEL,
    stream: true,
    messages: [{ role: 'user', content: 'Hi' }]
  },
  maxEventBytes: 1024 * 1024
})) {
  process.stdout.write(event.data);
}
```

`client.ndjson()` does the same for newline-delimited JSON.

## What else is in the package

`advanced-client-fetch` has the client, the SSRF checks, the fetch tool, the stream parsers, a cookie jar, response validation with any Standard Schema library (Zod, Valibot, ArkType) and `createMockTransport` for tests.

`advanced-client-fetch/all` adds plugins and presets for each runtime:

```ts
import { cache, createClient, dedupe, retry } from 'advanced-client-fetch/all';

const api = createClient({
  baseURL: 'https://api.example.com',
  plugins: [retry({ retries: 2 }), cache({ ttl: 60_000 }), dedupe()]
});
```

The other plugins are `cacheWithSWR`, `timeout`, `rateLimit`, `circuitBreaker`, `idempotencyKey`, `metrics`, `progress` and `xsrf`.

A bundle with only `createClient` is about 14 KB gzipped, with `createSafeClient` about 17 KB.

Coming from axios? [`advanced-client-fetch-axios-adapter`](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md) keeps the axios API on top of this client.

## Limits

- `createClient` does no SSRF checks. Use `createSafeClient` or `createSafeFetchTool` for URLs from outside.
- `createSafeClient` without `resolveHost` only checks IP addresses written in the URL. `createSafeFetchTool` checks DNS by default on Node.js, Bun and Deno.
- `fetch` looks the name up again after the check, so a hostile DNS server can still change its answer in between. On Node.js, [`createSafeLookup`](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) closes that gap.
- Browsers hide redirect targets, so run the safe client on a server.
- Caches, rate limits and circuit breakers live in the memory of one process, unless you pass the cache your own storage.

If you only need a small `fetch` wrapper for your own API, [ky](https://github.com/sindresorhus/ky) is smaller.

## Links

- [Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) and [API reference](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/api.md)
- [Security model](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md)
- [Migration from axios and between versions](https://github.com/ytahirkose/advanced-client-fetch/blob/main/MIGRATION.md)
- [Demo](https://ytahirkose.github.io/advanced-client-fetch/)
- [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)
- For coding agents: [llms.txt](https://github.com/ytahirkose/advanced-client-fetch/blob/main/llms.txt)

MIT © [Yaşar Tahir Köse](https://github.com/ytahirkose)
