---
name: advanced-client-fetch
description: Use when code must request URLs it does not control (from users, webhooks or an LLM), when adding a fetch_url tool to an agent, when reading SSE or NDJSON streams, or when a project already imports advanced-client-fetch.
---

# Using `advanced-client-fetch`

## Entry points

- `advanced-client-fetch`: Core client, SSRF helpers, `createSafeLookup`, `createNodeDnsResolver`, `createSafeFetchTool`, `toAnthropicTool`, `toOpenAITool`, `toAISDKTool`, `isSafeFetchToolError`, `createMockTransport`, `client.sse`, `client.ndjson`, `parseSSEStream`, `parseNDJSONStream`, cookies, errors.
- `advanced-client-fetch/all`: Core + plugins (`retry`, `timeout`, `cache`, `cacheWithSWR`, `dedupe`, `rateLimit`, `circuitBreaker`, `metrics`, `progress`, `xsrf`, `idempotencyKey`) + runtime presets.

Remember: every standard client method resolves to `{ data, status, statusText, headers, config, request, meta }`.

## 1. Client for untrusted URLs (`createSafeClient` + `createNodeDnsResolver`)

```ts
import { createSafeClient, createNodeDnsResolver, SecurityError } from 'advanced-client-fetch';

const http = createSafeClient({
  timeout: 5000,
  maxRedirects: 5,
  maxResponseSize: 2 * 1024 * 1024,
  allowedHosts: ['api.example.com'], // optional allowlist
  resolveHost: createNodeDnsResolver({ ttlMs: 0 }), // dynamic import('node:dns/promises')
  onSecurityViolation: (v) => console.warn('Blocked', v.type, v.url)
});

try {
  const { data, status } = await http.get('https://api.example.com/webhook-target');
  console.log(status, data);
} catch (err) {
  if (err instanceof SecurityError) {
    console.error(err.type, err.url, err.message);
  }
  throw err;
}
```

## 2. AI Agent `fetch_url` Tool (`createSafeFetchTool`)

```ts
import { createSafeFetchTool, isSafeFetchToolError } from 'advanced-client-fetch';

export const fetchUrlTool = createSafeFetchTool({
  name: 'fetch_url',
  // DNS check is on by default on Node.js / Bun / Deno (createNodeDnsResolver); `resolveHost: false` disables it
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000,
  maxChars: 20_000,
  stripHtml: true,
  allowedContentTypes: ['text/', 'application/json'],
  returnErrors: true // failures -> { url, error: { code, message } } instead of exceptions
});

// MCP: { name, description, inputSchema } as-is. Anthropic: toAnthropicTool(fetchUrlTool).
// OpenAI Chat Completions: toOpenAITool(fetchUrlTool, { strict: true }).
// OpenAI Responses: { type: 'function', ...toOpenAITool(fetchUrlTool).function, strict: true }.
// Vercel AI SDK: tools: { fetch_url: toAISDKTool(fetchUrlTool, jsonSchema) } (jsonSchema from 'ai').
const output = await fetchUrlTool.execute({ url: 'https://example.com' }, { abortSignal });
if (isSafeFetchToolError(output)) {
  // output.error.code: 'url_not_allowed' | 'timeout' | 'too_large' | 'unsupported_content_type' | ...
} else {
  // output = { url, status, contentType, text, truncated, bytesRead }
}
```

## 2b. Connect-time DNS-rebinding guard (`createSafeLookup`, Node.js)

```ts
import { Agent } from 'undici'; // npm install undici@7 (undici 8 only works with fetch of Node.js 26)
import { createSafeClient, createSafeLookup } from 'advanced-client-fetch';

const safe = createSafeClient({
  fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }
});
// a hostname resolving to a private/loopback address -> SecurityError (type 'ssrf')
```

## 2c. Validate responses / keep requests on baseURL

```ts
import { createClient } from 'advanced-client-fetch';
import { z } from 'zod';

const User = z.object({ id: z.number() });
const api = createClient({ baseURL: 'https://api.example.com/v1', allowAbsoluteUrls: false });
const { data } = await api.get<z.infer<typeof User>>(userPath, { schema: User }); // Standard Schema
// 'https://evil.test' and '//evil.test' stay below /v1; '../admin' -> ValidationError
```

## 2d. Tests without network (`createMockTransport`)

```ts
import { createClient, createMockTransport } from 'advanced-client-fetch';

const transport = createMockTransport([
  { method: 'GET', url: '/users/1', reply: { body: { id: 1 } } },
  { url: /\/flaky$/, reply: { status: 503 }, times: 2 },
  { url: /\/flaky$/, reply: { body: 'ok' } }
]);
const api = createClient({ baseURL: 'https://api.test', transport });
// transport.calls -> recorded Request clones
```

## 3. Bounded SSE Streaming (`client.sse`)

For token streams of OpenAI, Anthropic and others. Stops at `data: [DONE]` by default.

```ts
import { createClient } from 'advanced-client-fetch';

const client = createClient({ baseURL: 'https://api.openai.com' });
const ac = new AbortController();

for await (const evt of client.sse('/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  body: {
    model: process.env.OPENAI_MODEL,
    stream: true,
    messages: [{ role: 'user', content: 'Hello' }]
  },
  signal: ac.signal,
  maxEventBytes: 1024 * 1024,
  maxEvents: 2000,
  stopOnDone: true
})) {
  process.stdout.write(evt.data);
}
```

## 4. Bounded NDJSON Streaming (`client.ndjson`)

```ts
import { createClient } from 'advanced-client-fetch';

const client = createClient();

for await (const record of client.ndjson<{ id: number; text: string }>(
  'https://api.example.com/stream.ndjson',
  {
    maxLineBytes: 256 * 1024,
    maxEvents: 1000,
    ignoreInvalidLines: false
  }
)) {
  console.log(record.id, record.text);
}
```

## Safety Checklist

- Pass `resolveHost: createNodeDnsResolver()` to `createSafeClient` on Node.js servers fetching user/LLM-provided URLs (leave `ttlMs: 0` to avoid stale DNS rebinding windows). `createSafeFetchTool` already does this by default on Node.js / Bun / Deno; do not pass `resolveHost: false` for untrusted URLs.
- Use `returnErrors: true` on the fetch tool in agent loops; check results with `isSafeFetchToolError()`.
- Custom credential headers (e.g. `x-my-token`) must be added with `sensitiveHeaders: ['x-my-token']` (extends the defaults) to be stripped on cross-origin redirects.
- Add `idempotencyKey()` when retrying `POST`/`PATCH` (`retryAll()`); retries reuse the key.
- Do NOT put `cache()` or `dedupe()` inside `createSafeClient({ plugins })` — plugins run per redirect hop.
- Against DNS rebinding on Node.js, add `fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }`.
- When a path can come from user/LLM input and the client has `baseURL` + credentials, set `allowAbsoluteUrls: false`.
- Always set `maxEventBytes` / `maxLineBytes` and `maxEvents` on untrusted SSE/NDJSON streams.
- Treat the text a fetch tool returns as untrusted input (possible prompt injection).
- Use `createSafeClient` server-side only; browsers hide redirect targets (`opaqueredirect`).
