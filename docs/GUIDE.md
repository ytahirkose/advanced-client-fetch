# Guide

How to use `advanced-client-fetch` and its plugins. For every option see the
[API reference](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/api.md); for a first
look see the [README](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md).

## Installation

```bash
npm install advanced-client-fetch
# Optional Axios compatibility layer:
npm install advanced-client-fetch-axios-adapter
```

There are two entry points:

- `advanced-client-fetch`: the client, errors, cookie jar, SSRF checks, fetch tool and stream parsers.
- `advanced-client-fetch/all`: the same plus all plugins and the runtime presets.

Both run on Node.js 18+, Bun, Deno, edge runtimes and in browsers. Node.js 18 and 20 no longer get
security fixes, so prefer 22 or newer.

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

Options you can pass per request: `query`, `headers`, `timeout`, `signal`, `responseType`, `schema`,
`maxContentLength`, `maxBodyLength`, `maxRedirects: 0` (do not follow redirects), `fetchOptions`,
`allowAbsoluteUrls`, `onResponse`, `onError`, `cache: false` and `retry: false | {...}` for the plugins, and
`onUploadProgress` / `onDownloadProgress` with the `progress()` plugin. Some axios options (`proxy`, `httpAgent`,
`decompress`, `maxRate`) exist in the types but do nothing; they are marked `@deprecated`.

`cookies: true` keeps cookies between requests on a server (browsers do that themselves). The jar follows
RFC 6265: domain and path rules, `Secure`, expiry and the `__Host-` and `__Secure-` prefixes. It refuses cookies
for a public suffix such as `com` or `github.io`, but knows only a few of them. If you talk to hosts of different
owners under one suffix, pass a complete list:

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

**Timeouts and streams.** `timeout` covers the headers and the parsed body. For streams (`responseType: 'stream'`,
`sse()`, `ndjson()`) it ends when the headers arrive; your `signal` still stops the download at any time, and
`maxContentLength` is still enforced. If a stream request gets an error status, its body is not read:
`error.data` is `undefined` and you can read `error.response.body`.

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
import { ProxyAgent } from 'undici'; // undici@7 on Node.js 22 and 24
const api = createClient({
  baseURL: 'https://api.example.com',
  fetchOptions: { dispatcher: new ProxyAgent('http://proxy:8080') }
});
await api.get('/feed', { fetchOptions: { cache: 'no-store' } });
```

### Keep requests on `baseURL` (`allowAbsoluteUrls: false`)

An absolute URL passed to a method replaces `baseURL`, as in axios. If the path comes from a user or an LLM, your
default `Authorization` header could then go to another host. With `allowAbsoluteUrls: false` every URL stays below
`baseURL`, and paths that climb out of it (`../admin`, `%2e%2e/admin`) reject with a `ValidationError`.
`isWithinBaseURL(url, baseURL)` is the same check as a function.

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
import { z } from 'zod';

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

Retries network errors, attempts that time out, and the statuses `408`, `429`, `500`, `502`, `503` and
`504`. It waits longer after each attempt, with random jitter.

- Only `GET`, `HEAD` and `OPTIONS` are retried. `retryAll()` also replays `POST` and other bodies; add
  `idempotencyKey()` when you use it.
- `Retry-After` is respected up to `retryAfterCap` (default `maxDelay`). If the server asks for more,
  `retryAfterExceedsCap: 'cap'` (default) waits the cap and tries again, and `'stop'` returns the
  response at once.
- `timeoutPerAttempt` limits each attempt until its headers arrive. `totalTimeout` limits all attempts
  together, including the time to read a parsed body.
- A request that the caller aborted is never retried.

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
      onRetry: ({ attempt, delay, error, response }) => {
        // `error` for a failed connection, `response` for a status such as 503
        console.log(`Attempt ${attempt}: ${error?.message ?? response?.status}, next in ${delay} ms`);
      }
    })
  ]
});
```

### Request Deduplication (`dedupe`)

Identical requests that run at the same time share one network call. Only `GET`, `HEAD` and `OPTIONS` are
shared by default, and nothing is remembered once the call has finished.

- Every caller gets its own response and keeps its own abort and timeout. The network call is aborted only
  when all callers have aborted.
- Requests with different credential headers are never merged. That covers `DEFAULT_SENSITIVE_HEADERS`
  (`Authorization`, `Cookie`, `X-API-Key`, ...) and your own `sensitiveHeaders`, whatever `keyGenerator`
  you use.
- Requests also stay apart when `Accept`, `Accept-Language`, `Range`, conditional headers, the redirect
  mode or the credentials mode differ, or a header named in the response's `Vary`.
- A response with `Set-Cookie` goes to one caller. The others send their own request.
- Streams (SSE, NDJSON, `responseType: 'stream'`) are never shared.

`maxAge` keeps finished responses for that many milliseconds. It applies to 2xx responses that `cache()`
would also store.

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

`dedupeWithBody()` also shares `POST` and other methods when their bodies are equal. Streams and `FormData`
are never shared.

### In-Memory Caching (`cache`, `cacheWithSWR`, `MemoryCacheStorage`)

```typescript
import { createClient, cache, MemoryCacheStorage } from 'advanced-client-fetch/all';

const storage = new MemoryCacheStorage(500);
const client = createClient({
  baseURL: 'https://api.example.com',
  plugins: [cache({ ttl: 60000, storage })]
});

const r1 = await client.get('/feed'); // r1.meta.cacheHit === false
const r2 = await client.get('/feed'); // r2.meta.cacheHit === true
const r3 = await client.get('/feed', { cache: false }); // bypass for one request
```

What is stored:

- Complete `200` and `203` responses to `GET`. `cacheOnlyGET: false` adds other methods, with the body as
  part of the key.
- Never: responses with `Set-Cookie`, `Cache-Control: no-store`, `private` or `no-cache`, `Vary: *`,
  streams, `Range` requests, and bodies above `maxEntryBytes` (5 MiB).
- Requests with credentials (`Authorization`, `Cookie`, `X-API-Key` and the other
  `DEFAULT_SENSITIVE_HEADERS`, or your `sensitiveHeaders`) are not cached. With `cacheAuthenticated: true`
  they are, separately for each set of credentials.
- Other `Vary` headers get one entry per variant.

How long: `max-age`, then `s-maxage`, then `Expires`, less the `Age` the response already has. Without any of
them the plugin's `ttl` applies. `requireCacheHeaders: true` stores only responses that have such a header;
the Node.js presets set it.

A request with `Cache-Control: no-store` skips the cache, `no-cache` asks the server again. A successful
`POST`, `PUT`, `PATCH` or `DELETE` removes the entries of its URL.

`MemoryCacheStorage` holds at most 50 MiB (`maxTotalBytes`) and drops the least recently used entry first. Your
own `storage` may fail: a failed read counts as a miss, and a failed write or delete is ignored. An entry that
could not be deleted stays until its TTL ends.

`cacheWithSWR` answers with a stale entry and refreshes it in the background, through the plugins after it and
your `transport`. A response with `must-revalidate` is never served stale.

### Timeout (`timeout`, `timeoutWithMessage`, `timeoutByMethod`)

Ends a request that takes too long. The `timeout` client option does the same; the plugin lets you choose the
message or the time per method:

```typescript
import { createClient, timeout } from 'advanced-client-fetch/all';

const client = createClient({
  plugins: [timeout({ timeout: 300, message: 'Upstream timed out' })]
});
```

### Additional Built-in Plugins

- `rateLimit({ requests, window, algorithm })` rejects requests over the limit with a `RateLimitError`
  (`retryAfter` in ms); it does not queue them. `algorithm` is `'fixed-window'` (default) or
  `'sliding-window'`. The limit is per origin; use `keyGenerator: (req) => req.url` for one per URL.
- `idempotencyKey({ header?, methods?, generate? })` adds an `Idempotency-Key` to `POST` and `PATCH`. All
  retries of a call send the same key. A key you set yourself is kept.
- `circuitBreaker({ failureThreshold, window, resetTimeout })` stops calling an origin after repeated failures
  and rejects with `CircuitBreakerError` until a trial request succeeds.
- `metrics({ onMetrics, sampling })` reports duration, status, retries and sizes of each request.
- `progress()` enables the `onUploadProgress` and `onDownloadProgress` request options.
- `xsrf()` sends the XSRF cookie as `X-XSRF-TOKEN` on same-origin unsafe requests. Your server has to set the
  cookie.
- `proxy()` and `httpAgents()` are deprecated and change nothing. Use `fetchOptions: { dispatcher }`.

The core also exports helpers to combine middleware: `compose`, `conditional`, `once`, `parallel`,
`withErrorHandling`, `withTiming`, `withLogging`.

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

## Requesting untrusted URLs (`createSafeClient`)

If a URL comes from a user, a webhook setting or an LLM, it may point at your own network
(`http://localhost:6379`, `http://169.254.169.254/`). `createSafeClient` is `createClient` with checks against
that (server-side request forgery, SSRF):

- The URL and every redirect target are checked before a request is sent to them. At most `maxRedirects` (5)
  redirects are followed.
- Blocked are loopback, private, link-local, cloud metadata, documentation, multicast and reserved addresses,
  in every notation (`0x7f000001`, `::ffff:127.0.0.1`, NAT64, 6to4, ...).
- Only `http:` and `https:` are allowed (`allowedProtocols`).
- When a redirect leaves the origin, credential headers are removed: `DEFAULT_SENSITIVE_HEADERS` and the names
  in `sensitiveHeaders`.
- A redirect to a URL with `user:pass@` is rejected. `blockHttpsDowngrade: true` also rejects redirects from
  `https:` to `http:`.
- A streamed upload is not sent again after a `307` or `308`; the request fails instead.

A blocked request rejects with a `SecurityError` and calls `onSecurityViolation`.

**Host names.** Without `resolveHost` only IP addresses in the URL are checked. A public name that points to a
private address passes. With `resolveHost: createNodeDnsResolver()` every resolved address must be public.
`fetch` then looks the name up again, so add `createSafeLookup()` (below) if the DNS server itself may be
hostile.

**Allow and block lists.** In `allowedHosts` and `blockedHosts`, `example.com` covers the host and its
subdomains, `*.example.com` only the subdomains, and `example.com:8443` one port.

**Your own network.** `allowLocalhost: true` permits loopback addresses, `allowPrivateIPs: true` all other
private and reserved ranges. Neither implies the other.

**Other limits.** `maxResponseSize` counts the decompressed bytes. `maxRequestSize` needs a known size, so
streams and `FormData` are not measured. `blockedHeaders` are removed from requests. `customValidators` can
reject a request. `enableRateLimiting` with `rateLimitMax` and `rateLimitWindow` limits requests per host.

**Browsers** hide redirect targets, so redirects fail there. Run this on a server, or pass
`validateRedirects: false`.

```typescript
import {
  createClient,
  createNodeDnsResolver,
  createSafeClient,
  createSSRFProtection,
  isSafeUrl
} from 'advanced-client-fetch';
import { retry, timeout } from 'advanced-client-fetch/all';

const safeClient = createSafeClient({
  timeout: 5000,
  allowedProtocols: ['https:'],
  resolveHost: createNodeDnsResolver(),
  onSecurityViolation: (violation) => {
    console.warn(`[SSRF blocked] ${violation.type}: ${violation.url}`);
  },
  plugins: [retry({ retries: 2 })]
});

const res = await safeClient.get('https://api.example.com/article');

// Or add the check to any client:
const customClient = createClient({
  plugins: [
    createSSRFProtection({
      allowedHosts: ['api.example.com', 'cdn.example.com'],
      maxRedirects: 3
    }),
    timeout({ timeout: 4000 })
  ]
});

// Only check a URL (no DNS):
isSafeUrl('https://api.example.com/users');                 // true
isSafeUrl('https://127.0.0.1/admin');                       // false
isSafeUrl('http://[::ffff:7f00:1]/');                       // false
isSafeUrl('http://169.254.169.254/latest/meta-data/');      // false
```

### Connect-time guard against DNS rebinding (`createSafeLookup`, Node.js)

A DNS server can answer with a public address when the client checks a name and with a private one when `fetch`
connects. `createSafeLookup()` checks the address the socket really connects to. It has the signature of
`dns.lookup`, so it fits undici's `Agent` (used by Node's `fetch` through `dispatcher`) and
`http(s).Agent({ lookup })`. If any returned address is not allowed, the request fails with a `SecurityError`.

The `Agent` has to match the `fetch` of your Node.js version. On Node.js 22 and 24 install `undici@7`; with
undici 8 every request there fails with `invalid onRequestStart method`. Node.js 26 works with both.

```bash
npm install undici@7
```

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
  resolveHost: createNodeDnsResolver(), // optional: rejects before connecting
  fetchOptions: { dispatcher }
});
```

Keep `createSafeClient` in front: a URL with an IP address never calls `lookup`. Behind an HTTP proxy the socket
connects to the proxy, so only the proxy's address is checked.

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

On Node.js, Bun and Deno the tool resolves the host name before each request and redirect, and every address must
be public. It fails if DNS is not available. Pass your own `resolveHost`, or `false` to check only IP addresses
in the URL. Browsers and edge runtimes have no DNS API, so only those are checked there.

How to register it:

- **Anthropic:** `tools: [toAnthropicTool(fetchUrl)]`. For a `tool_use` block call
  `fetchUrl.execute(block.input)` and send the result back as `tool_result`.
- **OpenAI Chat Completions:** `tools: [toOpenAITool(fetchUrl, { strict: true })]`.
- **OpenAI Responses:** the same fields without nesting:
  `tools: [{ type: 'function', ...toOpenAITool(fetchUrl).function, strict: true }]`.
- **Vercel AI SDK:** `tools: { fetch_url: toAISDKTool(fetchUrl, jsonSchema) }`, with `jsonSchema` from `ai`.
- **MCP** (`@modelcontextprotocol/server` 2.x):

```typescript
import { fromJsonSchema, McpServer } from '@modelcontextprotocol/server';

const server = new McpServer({ name: 'web', version: '1.0.0' });
server.registerTool(
  fetchUrl.name,
  {
    description: fetchUrl.description,
    inputSchema: fromJsonSchema<{ url: string }>({ ...fetchUrl.inputSchema })
  },
  async (input) => ({
    content: [{ type: 'text', text: JSON.stringify(await fetchUrl.execute(input)) }]
  })
);
```

By default a failure rejects `execute()`. With `returnErrors: true` it resolves to
`{ url, error: { code, message } }`. The codes are `invalid_input`, `url_not_allowed`, `too_large`,
`unsupported_content_type`, `timeout`, `aborted` and `fetch_failed`. The messages never contain resolved IP
addresses. `isSafeFetchToolError(value)` tells the two results apart.

A 404 or 500 is not a failure: the result has its `status`, so the model can see the page.

The page text is written by someone else. The tool limits where requests go and how much comes back, but it does
not filter instructions hidden in a page. Treat its output as untrusted.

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

The loop ends at `data: [DONE]`, as OpenAI sends it, unless you pass `stopOnDone: false`. `client.ndjson()` does
the same for newline-delimited JSON (Ollama, for example). Leaving the loop, an abort or an error closes the
connection. A stream that has started is not retried.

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

A preset is a client with retry, timeout and dedupe already set up for one runtime. The Node.js preset also caches
responses that have freshness headers (`cache: { requireCacheHeaders: false }` caches every `200`). `POST` and `PUT`
are never retried or shared.

Your options win over the preset's defaults, and your `plugins` run after the preset's. Presets set up no proxy,
agent or cookie jar.

---

## Axios adapter

[`advanced-client-fetch-axios-adapter`](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md)
has the axios API. Its README lists what works and what differs.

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
  if (!api.isAxiosError(err)) throw err;
  console.log(err.code, err.response?.data); // 'ERR_BAD_REQUEST' and the parsed error body
}
```

Client options such as `plugins`, `fetchOptions`, `transport` and `allowAbsoluteUrls` can be passed too.

---

## Errors

| Class | When |
|-------|------|
| `ClientError`, `ServerError` | 4xx and 5xx, with `status`, `data` (parsed body) and `response` |
| `NetworkError` | the connection failed; the original error is in `cause` |
| `TimeoutError` | a timeout; `isTimeoutError(error)` covers all of them |
| `AdvancedClientFetchAbortError` | the caller aborted |
| `SecurityError` | an SSRF check, a redirect or a size limit; see `type` |
| `ValidationError` | an invalid URL, `maxContentLength`, `maxBodyLength` or a `schema` mismatch |
| `RateLimitError`, `CircuitBreakerError` | the plugin refused the request |

Each has a type guard (`isHttpError`, `isNetworkError`, `isSecurityError`, ...). Errors thrown by your own
middleware are passed on unchanged.

`hashKey` and `createKeyGenerator` use a fast hash by default (`'fnv'`). It is fine for cache keys, but anyone can
construct two inputs with the same hash. Pass `'sha256'` where that matters.

---

## License

MIT © [Yaşar Tahir Köse](https://github.com/ytahirkose)
