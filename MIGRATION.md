# Migration Guide: From Axios to Advanced Client Fetch

This guide helps you migrate from Axios to Advanced Client Fetch with minimal code changes and maximum benefits.

## 🚀 Quick Migration (5 minutes)

### 1. Install Advanced Client Fetch

```bash
# Remove Axios
npm uninstall axios

# Install Advanced Client Fetch with Axios compatibility
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

### 2. Update Imports

```typescript
// Before (Axios)
import axios from 'axios';

// After (Advanced Client Fetch with Axios compatibility)
import { createAxiosInstance } from 'advanced-client-fetch-axios-adapter';
const axios = createAxiosInstance();
```

### 3. That's it! 🎉

Your existing Axios code will work exactly the same, but now with Advanced Client Fetch's power under the hood.

## 🔄 Step-by-Step Migration

### Step 1: Basic Setup

```typescript
// Before
import axios from 'axios';

const api = axios.create({
  baseURL: 'https://api.example.com',
  timeout: 10000,
  headers: {
    'Authorization': 'Bearer token'
  }
});

// After
import { createAxiosInstance } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosInstance({
  baseURL: 'https://api.example.com',
  timeout: 10000,
  headers: {
    'Authorization': 'Bearer token'
  }
});
```

### Step 2: Interceptors

```typescript
// Before (Axios)
axios.interceptors.request.use(
  (config) => {
    config.headers['X-Custom'] = 'value';
    return config;
  },
  (error) => Promise.reject(error)
);

axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      // Handle unauthorized
    }
    return Promise.reject(error);
  }
);

// After (Advanced Client Fetch with Axios compatibility)
// Same code! Interceptors work exactly the same
api.interceptors.request.use(
  (config) => {
    config.headers['X-Custom'] = 'value';
    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      // Handle unauthorized
    }
    return Promise.reject(error);
  }
);
```

### Step 3: Request Methods

```typescript
// Before (Axios)
const users = await axios.get('/users');
const user = await axios.post('/users', { name: 'John' });
const updated = await axios.put('/users/1', { name: 'Jane' });
await axios.delete('/users/1');

// After (Advanced Client Fetch with Axios compatibility)
// Same code! All methods work exactly the same
const users = await api.get('/users');
const user = await api.post('/users', { name: 'John' });
const updated = await api.put('/users/1', { name: 'Jane' });
await api.delete('/users/1');
```

### Step 4: Error Handling

```typescript
// Before (Axios)
try {
  const response = await axios.get('/users');
} catch (error) {
  if (error.response) {
    console.error('Server Error:', error.response.status);
  } else if (error.request) {
    console.error('Network Error');
  } else {
    console.error('Error:', error.message);
  }
}

// After (Advanced Client Fetch with Axios compatibility)
// Same code! Error handling works exactly the same
try {
  const response = await api.get('/users');
} catch (error) {
  if (error.response) {
    console.error('Server Error:', error.response.status);
  } else if (error.request) {
    console.error('Network Error');
  } else {
    console.error('Error:', error.message);
  }
}
```

## 🌟 Advanced Migration (Get Advanced Client Fetch Benefits)

### Step 1: Use Native Advanced Client Fetch API

```typescript
// Before (Axios)
import axios from 'axios';

const api = axios.create({
  baseURL: 'https://api.example.com',
  timeout: 10000
});

// After (Advanced Client Fetch native)
import { createClient } from 'advanced-client-fetch';

const api = createClient({
  baseURL: 'https://api.example.com',
  timeout: 10000
});
```

### Step 2: Add Platform-Specific Features

```typescript
import { createNodeClient, createEdgeClient, createBrowserClient } from 'advanced-client-fetch/all';

// Node.js: retry, timeout, cache and dedupe are on by default
const nodeApi = createNodeClient({
  baseURL: 'https://api.example.com',
  retry: { retries: 3 },
  cookies: true // in-memory cookie jar
});
// Proxies / keep-alive agents: pass an undici dispatcher via `fetchOptions: { dispatcher }`.
// For user/LLM-controlled URLs use `createSafeClient` (from 'advanced-client-fetch').

// Edge runtime: retry, timeout, dedupe, metrics (no cache option)
const edgeApi = createEdgeClient({
  baseURL: 'https://api.example.com',
  retry: { retries: 3 }
});

// Browser: send cookies cross-site with withCredentials
const browserApi = createBrowserClient({
  baseURL: 'https://api.example.com',
  withCredentials: true
});
```

### Step 3: Add Resilience Features

Middleware goes into the `plugins` option (outermost first):

```typescript
import { createClient } from 'advanced-client-fetch';
import { retry, cache, circuitBreaker, rateLimit } from 'advanced-client-fetch/all';

const api = createClient({
  baseURL: 'https://api.example.com',
  plugins: [
    retry({ retries: 3, minDelay: 100, maxDelay: 2000 }),
    cache({ ttl: 300000 }), // Cache-Control / Vary are always respected
    circuitBreaker({ failureThreshold: 5, window: 60000, resetTimeout: 30000 }),
    rateLimit({ requests: 1000, window: 60000 })
  ]
});
```

### Step 4: Update Request Methods

```typescript
// Same shape as axios: the parsed body is on `.data`
const { data: users } = await api.get('/users', { query: { page: 1 } });
const { data: created } = await api.post('/users', { name: 'Ada' });
```

## 🔧 Common Migration Patterns

### 1. CORS + Cookie Authentication

```typescript
// Before (Axios)
axios.defaults.withCredentials = true;

// After
import { createBrowserClient } from 'advanced-client-fetch/all';

const api = createBrowserClient({
  baseURL: 'https://api.example.com',
  withCredentials: true // fetch credentials: 'include'
});
// The server must still answer with Access-Control-Allow-Credentials: true and an explicit origin.
```

### 2. Retry Logic

```typescript
// Before (Axios + axios-retry)
import axiosRetry from 'axios-retry';
axiosRetry(axios, { retries: 3, retryDelay: axiosRetry.exponentialDelay });

// After
import { createClient } from 'advanced-client-fetch';
import { retry } from 'advanced-client-fetch/all';

const api = createClient({
  plugins: [
    retry({
      retries: 3,
      minDelay: 100,
      maxDelay: 2000,
      respectRetryAfter: true,
      retryAfterExceedsCap: 'stop' // return a 429 that asks for a longer wait than maxDelay
    })
  ]
});
```

### 3. Caching

```typescript
import { createClient } from 'advanced-client-fetch';
import { cache, cacheWithSWR } from 'advanced-client-fetch/all';

const api = createClient({
  plugins: [
    cache({ ttl: 300000 }) // or cacheWithSWR({ ttl: 60000, staleTtl: 300000 })
  ]
});
```

### 4. Error Handling

```typescript
import { createClient, isHttpError, isTimeoutError, isNetworkError } from 'advanced-client-fetch';

const api = createClient({ baseURL: 'https://api.example.com' });

try {
  await api.get('/users/1');
} catch (error) {
  if (isHttpError(error)) console.error(error.status, error.data);
  else if (isTimeoutError(error)) console.error('timed out');
  else if (isNetworkError(error)) console.error('network down');
  else throw error;
}
```

## 🎯 Migration Benefits

### Immediate Benefits (Axios Compatibility)

- ✅ **Familiar API**: the adapter supports the common axios surface (instances, interceptors, defaults, `CancelToken`, `validateStatus`, transforms); check the compatibility notes in the adapter README for the rest
- ✅ **Fetch-based**: one code path for Node.js 18+, browsers, Deno, Bun and edge runtimes
- ✅ **Zero runtime dependencies**

### Advanced Benefits (Native Advanced Client Fetch)

- ✅ **SSRF-safe client and AI fetch tool** (`createSafeClient`, `createSafeFetchTool`)
- ✅ **Resilience plugins**: retry, timeout, cache/SWR, dedupe, rate limit, circuit breaker, idempotency keys
- ✅ **Streaming**: `client.sse()` / `client.ndjson()` with size limits
- ✅ **Standard Schema validation** (`schema` option)

## 🧪 Testing Your Migration

### 1. Unit Tests

```typescript
// Before (Axios tests)
import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';

const mock = new MockAdapter(axios);
mock.onGet('/users').reply(200, { users: [] });

// After: no global fetch mock needed
import { createClient, createMockTransport } from 'advanced-client-fetch';

const transport = createMockTransport([
  { method: 'GET', url: '/users', reply: { body: { users: [] } } }
]);
const client = createClient({ baseURL: 'https://api.example.com', transport });

const response = await client.get('/users');
expect(response.data).toEqual({ users: [] });
expect(transport.calls).toHaveLength(1);
```

The axios adapter accepts the same `transport` option:
`createAxiosInstance({ baseURL, transport })`.

### 2. Integration Tests

Run your existing integration tests against a real server; the adapter returns axios-shaped
responses and errors (`error.response.status`, `error.code`, `axios.isCancel`).

## ⬆️ Upgrading to 1.10.2 (from 1.10.1)

Documentation-only release; no API changes.

## ⬆️ Upgrading to 1.10.1 (from 1.10.0)

No breaking API changes.

- `parseHostPattern` trims whitespace and strips paths/queries/fragments before extracting host ports in `allowedHosts` / `blockedHosts`.
- Axios adapter 1.7.1: `responseType: "stream"` cleans up abort listeners on completion/cancel/errors, and `combineURL` preserves `baseURL` query strings.

## ⬆️ Upgrading to 1.10.0 (from 1.9.x)

No API changes.

- Check your `allowedHosts` / `blockedHosts` lists: entries such as `*.example.com` or `example.com:8443` had no effect and now do.
- `defaultDedupeKeyGenerator()` returns a SHA-256 key (64 hex characters instead of 16). In-memory stores need nothing; entries of a persistent custom store are simply not found any more.
- `timeout()` and `retry({ totalTimeout })` stop at the headers for a raw `Response` result, as they did for streams. Pass a `signal` to limit the download itself.
- `response.headers['set-cookie']` contains all cookies, joined with `, `. Use `getSetCookies(headers)` for a list.
- Axios adapter 1.7.0: `response.headers['set-cookie']` is an array. Size limits and unparsable URLs have the axios codes `ERR_BAD_RESPONSE`, `ERR_BAD_REQUEST` and `ERR_INVALID_URL` instead of `VALIDATION_ERROR`; rejected `3xx` responses are `ERR_BAD_RESPONSE`.

## ⬆️ Upgrading to 1.9.4 (from 1.9.3)

No API changes.

- `query` values that are dates are sent as ISO 8601 and plain objects as JSON, as documented. Pass strings, or your own `querySerializer`, if a server relied on the previous text (`Thu Jan 01 1970 …`, `[object Object]`).
- `circuitBreaker()` ignores requests that the caller aborted; timeouts still count as failures.
- Axios adapter 1.6.2: `null` / `false` / `undefined` header values remove the default header, options set to `undefined` keep the default, `params: null` drops the default `params`, and objects with `Content-Type: application/x-www-form-urlencoded` are sent as a form.

## ⬆️ Upgrading to 1.9.3 (from 1.9.2)

No API changes.

- `dedupe()` no longer merges requests whose `Range` or conditional headers (`If-None-Match`, …) differ, nor callers that sent other values for a header named in the response's `Vary`. Expect one network call per distinct value.
- A custom `DedupeStorage` must keep the new optional `variant` field of `DedupeEntry`; without it, stored responses with `Vary` are not reused.
- `cache()` treats an unreadable `max-age` as stale, and `requireCacheHeaders` accepts `s-maxage`.

## ⬆️ Upgrading to 1.9.2 (from 1.9.1)

No API changes.

- `dedupe({ maxAge })` no longer reuses completed responses with `Set-Cookie` or `Cache-Control: no-store | private | no-cache` or `Vary: *` (the same rule as `cache()`); later callers make their own request.
- Concurrent `GET`/`HEAD`/`OPTIONS` `dedupe()` callers (in flight, the preset default) no longer share a response with `Set-Cookie`: the first waiting caller gets it, the others send their own request. Expect one extra network call per extra concurrent caller for such responses (Node.js / Bun / Deno only; browsers hide `Set-Cookie`); a server that sets a cookie on every response effectively disables in-flight dedupe for those callers. These extra requests use `rateLimit()` tokens and count towards `circuitBreaker()`, run within each caller's original timeout (the time spent waiting for the shared response already counts), and an outer `retry()` multiplies them. Unsafe methods (`dedupeWithBody()`, custom `methods`) are never sent twice and keep sharing their response.
- Cache and `dedupe({ maxAge })` hits (and their clones) report the stored response's `url`, `redirected` and `type`.
- `advanced-client-fetch-axios-adapter` 1.6.1 has the peer range `^1.9.1`. If you pin an older core exactly, `npm install` fails with `ERESOLVE`: upgrade `advanced-client-fetch` to ≥ 1.9.1 (or keep adapter 1.6.0 until you can). pnpm and Yarn print a peer warning.

## ⬆️ Upgrading to 1.9.1 (from 1.9.0)

Patch release (security and correctness fixes, no API removed):

| Change | Opt-out / old behaviour |
|---|---|
| `dedupe()` keeps callers with different credential headers apart (every `DEFAULT_SENSITIVE_HEADERS` entry, plus the client's / plugin's `sensitiveHeaders`; `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `Private-Token`, `X-Amz-Security-Token` were missing), with an exact comparison, also with a custom `keyGenerator` | none (security fix). A custom `keyGenerator` still controls the rest of the key (e.g. dropping `Accept*`) |
| `cache()` / `cacheWithSWR()` treat `X-API-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token` and the other `DEFAULT_SENSITIVE_HEADERS` like `Authorization` (not cached) | `cacheAuthenticated: true` |
| `cache({ cacheAuthenticated: true })` keeps one entry per credential set (it shared one entry per URL between all callers) | none (security fix) |
| `sensitiveHeaders` is a client option for every client; `cache()` / `dedupe()` treat those headers as credentials too (also a plugin option). Names are trimmed and lower-cased; invalid names throw `ConfigurationError` when the client / plugin is created; a request's `meta.sensitiveHeaders` can only add names | fix the name (e.g. `'x-tenant:'` → `'x-tenant'`) |
| `hashKey(…, 'sha256' \| 'md5')` / `createKeyGenerator({ hashAlgorithm: 'sha256' \| 'md5' })` compute real SHA-256 / MD5 (they returned the FNV hash): such keys change once | `hashAlgorithm: 'fnv'` gives the old keys |
| `MemoryCacheStorage` / `MemoryDedupeStorage` keep at most 50 MiB of bodies (LRU), counted exactly; `get()` returns a new response each time; `set()` reads (consumes) a body it did not produce to measure it | `cache({ maxTotalBytes })`, `dedupe({ maxTotalBytes })` |
| `cache()` honours `Expires`, read as a strict HTTP-date (a past or invalid `Expires` such as `2030` is not cached; a future one sets the TTL) | `cacheWithCustomTTL()` / `validateResponse` |
| `dedupe({ maxAge })` stores a response only after its body completed, up to `maxEntryBytes` (default 5 MiB) | `dedupe({ maxAge, maxEntryBytes })` |
| `retry({ totalTimeout })`: what is left of the total budget also bounds reading a buffered body (a stalled body used to hang forever). `timeoutPerAttempt` is unchanged (until the headers). Streamed/raw responses stay open. Attempt timeouts reject with `TimeoutError` (`Request timed out after …ms`) | a larger `totalTimeout` |
| `MemoryCookieJar`: case-insensitive `__Secure-`/`__Host-` prefixes; `http:` responses cannot overwrite or shadow `Secure` cookies | — |
| `parseRetryAfter()` reads delay-seconds, HTTP-dates (case-insensitive, `GMT`/`UTC`) and ISO 8601 only (other values → 1 s) | — |

## ⬆️ Upgrading to 1.9.0 (from 1.8.x)

No API was removed. These defaults changed (security or correctness fixes); each has an opt-out:

| Change | Opt-out / old behaviour |
|---|---|
| `createSafeFetchTool()` resolves DNS and checks every address on Node.js / Bun / Deno | `createSafeFetchTool({ resolveHost: false })` |
| `createSafeClient()` strips credential headers (`DEFAULT_SENSITIVE_HEADERS`) on cross-origin redirects; `user:pass@` redirect targets are rejected | none (security fix); `sensitiveHeaders: [...]` adds your own names to the defaults |
| `allowAbsoluteUrls: false` also rejects paths that leave the `baseURL` path (`../`, encoded dot segments); `//host` stays a path below `baseURL`, as before | build the URL yourself and pass `allowAbsoluteUrls: true` |
| `MemoryCookieJar` rejects public-suffix / mismatched-IP `Domain` cookies and is bounded | `new MemoryCookieJar({ isPublicSuffix: () => false, maxCookies: Infinity, maxCookiesPerDomain: Infinity })` |
| `createNodeClient()` caches only responses with `Cache-Control: max-age` / `Expires` | `createNodeClient({ cache: { requireCacheHeaders: false } })` |
| `rateLimit()` counts per origin instead of per URL | `rateLimit({ ..., keyGenerator: (req) => req.url })` |
| `cache()` family never stores `Set-Cookie`, streaming/raw (`responseType` `stream`/`document`) or > 5 MiB responses; writes invalidate the URL | `cache({ maxEntryBytes: Infinity })` for big bodies; the other rules have no opt-out |
| Presets keep the `plugins` you pass (they used to be dropped) | remove the `plugins` option |
| SSE `retry:` in a block without data is reported on the next event | ignore `event.retry` |
| Error bodies of `stream` / `document` / `sse()` / `ndjson()` requests are not read (`error.data` is `undefined`) | read `error.response.body` yourself |

Axios adapter 1.6.0: with `allowAbsoluteUrls: false`, `//host/...` is treated as a path below `baseURL` (`//users` → `<baseURL>/users`) (unchanged) and `../` / encoded dot segments reject with `ERR_INVALID_URL`;
`create()` starts from the parent's *current* `defaults`; `CancelToken` also works as a constructor.
`CancelToken.source().token` is now an axios-style token, not a bare `AbortSignal`: use
`token.signal` where you passed the token to native `fetch`.

## ⬆️ Upgrading to 1.8.0 (from 1.7.x)

No API was removed, but a few defaults changed (see CHANGELOG):

- `circuitBreaker()` keeps one circuit per **origin** by default. For per-URL circuits:
  `circuitBreaker({ keyGenerator: (req) => req.url })`.
- `dedupe()` no longer merges requests whose `Authorization` / `Cookie` / `X-API-Key` / `Accept*`
  headers differ. Pass `keyGenerator: defaultKeyGenerator` to restore the old method+URL key.
  (Since 1.9.1 the plugin always keeps different credential headers apart, whatever the
  `keyGenerator`; a custom generator only changes the rest of the key, such as `Accept*`.)
- `allowLocalhost: true` alone now allows `127.0.0.1` / `::1`; `allowPrivateIPs: true` no longer
  implies loopback access — set both if you relied on that.
- Options passed to specialised presets (`createAPIServerClient`, ...) now override preset defaults.
- `MemoryCookieJar` sends cookie values back verbatim and honours `Domain`, paths, `Secure` and
  cookie prefixes per RFC 6265.
- Coming from axios ≥ 1.8: `allowAbsoluteUrls: false` is supported by both the core client and the
  adapter; replace `httpAgent` / `proxy` with `fetchOptions: { dispatcher }` (undici).

## 🚨 Common Issues and Solutions

### Issue 1: CORS Errors

CORS is enforced by the browser, not by the HTTP client. The server must send the right
`Access-Control-Allow-*` headers; with cookies use `withCredentials: true` and an explicit
`Access-Control-Allow-Origin` (not `*`).

### Issue 2: Cookie Not Sent

```typescript
import { createBrowserClient } from 'advanced-client-fetch/all';

const api = createBrowserClient({ baseURL: 'https://api.example.com', withCredentials: true });
```

In Node.js there is no browser cookie store: use `cookies: true` (in-memory jar) or pass a `CookieJar`.

### Issue 3: Edge Runtime Compatibility

```typescript
import { createEdgeClient } from 'advanced-client-fetch/all';

const client = createEdgeClient({
  baseURL: 'https://api.example.com',
  retry: { retries: 2 }
});
```

### Issue 4: Bundle Size

```typescript
// Core only (client, errors, SSRF-safe client, streaming, fetch tool)
import { createClient } from 'advanced-client-fetch';

// Plugins and presets come from /all, which shares core with the main entry
import { retry } from 'advanced-client-fetch/all';
```

## 📚 Additional Resources

- [README](./README.md) and [Guide](./docs/GUIDE.md)
- [API reference](./docs/api.md)
- [Examples](./examples/)
- [Interactive demo](https://ytahirkose.github.io/advanced-client-fetch/)
- [CHANGELOG](./CHANGELOG.md)

## 🤝 Need Help?

1. Read the [Guide](./docs/GUIDE.md) and [API reference](./docs/api.md)
2. Search or open [GitHub Issues](https://github.com/ytahirkose/advanced-client-fetch/issues)
