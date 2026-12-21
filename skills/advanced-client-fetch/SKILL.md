---
name: advanced-client-fetch
description: Build SSRF-hardened HTTP clients, AI agent fetch_url tools, Node DNS-rebinding guards, and bounded SSE/NDJSON streams using advanced-client-fetch.
---

# Using `advanced-client-fetch`

Use this skill when making outbound HTTP requests to untrusted URLs (AI agents, webhooks, scrapers), streaming LLM SSE/NDJSON responses, or replacing Axios/fetch boilerplate with zero runtime dependencies.

## Package Choice

- `advanced-client-fetch`: Core client, SSRF helpers, `createSafeLookup`, `createNodeDnsResolver`, `createSafeFetchTool`, `toAnthropicTool`, `toOpenAITool`, `client.sse`, `client.ndjson`, `parseSSEStream`, `parseNDJSONStream`, cookies, errors.
- `advanced-client-fetch/all`: Core + plugins (`retry`, `timeout`, `cache`, `cacheWithSWR`, `dedupe`, `rateLimit`, `circuitBreaker`, `metrics`, `progress`, `xsrf`) + runtime presets.

Remember: every standard client method resolves to `{ data, status, statusText, headers, config, request, meta }`.

## 1. SSRF-Hardened Server Client (`createSafeClient` + `createNodeDnsResolver`)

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
import { createSafeFetchTool, createNodeDnsResolver } from 'advanced-client-fetch';

export const fetchUrlTool = createSafeFetchTool({
  name: 'fetch_url',
  resolveHost: createNodeDnsResolver({ ttlMs: 0 }),
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000,
  maxChars: 20_000,
  stripHtml: true
});

// MCP: { name, description, inputSchema } as-is. Anthropic: toAnthropicTool(fetchUrlTool).
// OpenAI: toOpenAITool(fetchUrlTool, { strict: true }). Vercel AI SDK: pass { abortSignal } as 2nd arg.
const output = await fetchUrlTool.execute({ url: 'https://example.com' }, { abortSignal });
// output = { url, status, contentType, text, truncated, bytesRead }
```

## 2b. Connect-time DNS-rebinding guard (`createSafeLookup`, Node.js)

```ts
import { Agent } from 'undici';
import { createSafeClient, createSafeLookup } from 'advanced-client-fetch';

const safe = createSafeClient({
  fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }
});
// a hostname resolving to a private/loopback address -> SecurityError (type 'ssrf')
```

## 2c. Validate responses / keep requests on baseURL

```ts
const api = createClient({ baseURL: 'https://api.example.com', allowAbsoluteUrls: false });
const { data } = await api.get<z.infer<typeof User>>(userPath, { schema: User }); // Standard Schema
```

## 3. Bounded SSE Streaming (`client.sse`)

Use for OpenAI/Anthropic/LLM token streams. Stops cleanly on `data: [DONE]` by default and enforces raw UTF-8 byte limits before decoding.

```ts
import { createClient } from 'advanced-client-fetch';

const client = createClient({ baseURL: 'https://api.openai.com' });
const ac = new AbortController();

for await (const evt of client.sse('/v1/chat/completions', {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  body: {
    model: 'gpt-4o-mini',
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

- Always pass `resolveHost: createNodeDnsResolver()` on Node.js servers fetching user/LLM-provided URLs (leave `ttlMs: 0` to avoid stale DNS rebinding windows).
- Do NOT put `cache()` or `dedupe()` inside `createSafeClient({ plugins })` — plugins run per redirect hop.
- For DNS-rebinding immunity on Node.js, add `fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }`.
- When a path can come from user/LLM input and the client has `baseURL` + credentials, set `allowAbsoluteUrls: false`.
- Always set `maxEventBytes` / `maxLineBytes` and `maxEvents` on untrusted SSE/NDJSON streams.
- Handle `createSafeClient` server-side only; browsers hide redirect targets (`opaqueredirect`).
