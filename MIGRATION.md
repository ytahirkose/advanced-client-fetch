# Migration

- [From axios, keeping the axios API](#from-axios-keeping-the-axios-api)
- [From axios to `createClient`](#from-axios-to-createclient)
- [Upgrading between versions](#upgrading-to-1102-from-1101)

## From axios, keeping the axios API

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

Replace the instance and leave the calls as they are:

```typescript
// before: import axios from 'axios'; const api = axios.create({ ... });
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 10000,
  headers: { Authorization: 'Bearer token' }
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) console.error('signed out');
    return Promise.reject(error);
  }
);

const { data } = await api.get('/users');
```

Before you switch, read the [differences](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/README.md#differences-from-axios):
arrays and objects in `params` are written differently, and Node.js options such as `proxy` and `httpAgent` do not
exist. There is no default export, so code that uses the global `axios` needs an instance.

## From axios to `createClient`

The parsed body is in `data` here too. `params` is called `query`, and errors have their own classes.

```typescript
import { createClient, isHttpError, isNetworkError, isTimeoutError } from 'advanced-client-fetch';

const api = createClient({ baseURL: 'https://api.example.com', timeout: 10000 });

const { data: users } = await api.get('/users', { query: { page: 1 } });

try {
  await api.post('/users', { name: 'Ada' });
} catch (error) {
  if (isHttpError(error)) console.error(error.status, error.data);
  else if (isTimeoutError(error)) console.error('timed out');
  else if (isNetworkError(error)) console.error('no connection');
  else throw error;
}
```

| axios | here |
|-------|------|
| `params` | `query` |
| `error.response.data`, `error.response.status` | `error.data`, `error.status` |
| `withCredentials` | the same |
| `httpAgent`, `proxy` | `fetchOptions: { dispatcher }` with an undici agent |
| `axios-retry` | `retry()` from `advanced-client-fetch/all` |
| `axios-mock-adapter` | `transport: createMockTransport([...])` |
| cookies on Node.js with a jar package | `cookies: true` |

Replacing `axios-retry`:

```typescript
import { createClient, retry } from 'advanced-client-fetch/all';

const api = createClient({
  baseURL: 'https://api.example.com',
  plugins: [retry({ retries: 3 })] // GET, HEAD and OPTIONS only; retryAll() includes POST
});
```

Replacing `axios-mock-adapter` (the adapter takes the same `transport` option):

```typescript
import { createClient, createMockTransport } from 'advanced-client-fetch';

const transport = createMockTransport([
  { method: 'GET', url: '/users', reply: { body: { users: [] } } }
]);
const client = createClient({ baseURL: 'https://api.example.com', transport });

const response = await client.get('/users');
console.log(response.data, transport.calls.length); // { users: [] } 1
```

## Upgrading to 1.11.0 (from 1.10.x)

No API changes.

- `cache({ key })` and `cacheWithSWR({ key })` now use `key`. It was ignored before, so requests that you wanted to keep apart shared entries. Clear a persistent cache that was filled this way.
- Responses with an `Age` header leave the cache earlier, and `must-revalidate` responses are not served stale.
- Axios adapter 1.8.0: string bodies without a `Content-Type` are sent as `application/x-www-form-urlencoded` instead of `text/plain`, and requests send the `Accept` header of axios. Set these headers yourself if a server relied on the old ones.

## Upgrading to 1.10.2 (from 1.10.1)

Documentation-only release; no API changes.

## Upgrading to 1.10.1 (from 1.10.0)

No breaking API changes.

- `parseHostPattern` trims whitespace and strips paths/queries/fragments before extracting host ports in `allowedHosts` / `blockedHosts`.
- Axios adapter 1.7.1: `responseType: "stream"` cleans up abort listeners on completion/cancel/errors, and `combineURL` preserves `baseURL` query strings.

## Upgrading to 1.10.0 (from 1.9.x)

No API changes.

- Check your `allowedHosts` / `blockedHosts` lists: entries such as `*.example.com` or `example.com:8443` had no effect and now do.
- `defaultDedupeKeyGenerator()` returns a SHA-256 key (64 hex characters instead of 16). In-memory stores need nothing; entries of a persistent custom store are simply not found any more.
- `timeout()` and `retry({ totalTimeout })` stop at the headers for a raw `Response` result, as they did for streams. Pass a `signal` to limit the download itself.
- `response.headers['set-cookie']` contains all cookies, joined with `, `. Use `getSetCookies(headers)` for a list.
- Axios adapter 1.7.0: `response.headers['set-cookie']` is an array. Size limits and unparsable URLs have the axios codes `ERR_BAD_RESPONSE`, `ERR_BAD_REQUEST` and `ERR_INVALID_URL` instead of `VALIDATION_ERROR`; rejected `3xx` responses are `ERR_BAD_RESPONSE`.

## Upgrading to 1.9.4 (from 1.9.3)

No API changes.

- `query` values that are dates are sent as ISO 8601 and plain objects as JSON, as documented. Pass strings, or your own `paramsSerializer`, if a server relied on the previous text (`Thu Jan 01 1970 …`, `[object Object]`).
- `circuitBreaker()` ignores requests that the caller aborted; timeouts still count as failures.
- Axios adapter 1.6.2: `null` / `false` / `undefined` header values remove the default header, options set to `undefined` keep the default, `params: null` drops the default `params`, and objects with `Content-Type: application/x-www-form-urlencoded` are sent as a form.

## Upgrading to 1.9.3 (from 1.9.2)

No API changes.

- `dedupe()` no longer merges requests whose `Range` or conditional headers (`If-None-Match`, …) differ, nor callers that sent other values for a header named in the response's `Vary`. Expect one network call per distinct value.
- A custom `DedupeStorage` must keep the new optional `variant` field of `DedupeEntry`; without it, stored responses with `Vary` are not reused.
- `cache()` treats an unreadable `max-age` as stale, and `requireCacheHeaders` accepts `s-maxage`.

## Upgrading to 1.9.2 (from 1.9.1)

No API changes.

- `dedupe({ maxAge })` no longer reuses completed responses with `Set-Cookie` or `Cache-Control: no-store | private | no-cache` or `Vary: *` (the same rule as `cache()`); later callers make their own request.
- Concurrent `GET`/`HEAD`/`OPTIONS` `dedupe()` callers (in flight, the preset default) no longer share a response with `Set-Cookie`: the first waiting caller gets it, the others send their own request. Expect one extra network call per extra concurrent caller for such responses (Node.js / Bun / Deno only; browsers hide `Set-Cookie`); a server that sets a cookie on every response effectively disables in-flight dedupe for those callers. These extra requests use `rateLimit()` tokens and count towards `circuitBreaker()`, run within each caller's original timeout (the time spent waiting for the shared response already counts), and an outer `retry()` multiplies them. Unsafe methods (`dedupeWithBody()`, custom `methods`) are never sent twice and keep sharing their response.
- Cache and `dedupe({ maxAge })` hits (and their clones) report the stored response's `url`, `redirected` and `type`.
- `advanced-client-fetch-axios-adapter` 1.6.1 has the peer range `^1.9.1`. If you pin an older core exactly, `npm install` fails with `ERESOLVE`: upgrade `advanced-client-fetch` to ≥ 1.9.1 (or keep adapter 1.6.0 until you can). pnpm and Yarn print a peer warning.

## Upgrading to 1.9.1 (from 1.9.0)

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

## Upgrading to 1.9.0 (from 1.8.x)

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

## Upgrading to 1.8.0 (from 1.7.x)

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
