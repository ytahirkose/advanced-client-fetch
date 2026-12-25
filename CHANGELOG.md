# Changelog

## [1.11.0] - 2026-12-25

Released together with `advanced-client-fetch-axios-adapter` 1.8.0.

### Security
- `createSafeClient` with `maxRedirects: 0`: if an interceptor built a new `Request` from the URL, `fetch` followed redirects without checking them.
- `cache({ key })` and `cacheWithSWR({ key })` ignored the `key` option, so callers that a custom key should keep apart shared entries. `key` now works like `keyGenerator`.
- `168.63.129.16` (the Azure platform endpoint) is blocked as a private address.

### Fixed
- `timeout` and `signal` had no effect while `resolveHost` was running. A DNS server that did not answer could hold a request, or a `createSafeFetchTool` call, open past its deadline.
- `toAnthropicTool()`, `toOpenAITool()` and `toAISDKTool()` return types that the current Anthropic, OpenAI and AI SDK packages accept without a cast.
- `dedupe()` could give a caller the `3xx` response of a concurrent `maxRedirects: 0` request, and `cache()` could answer such a request with the page behind the redirect.
- A cache or `dedupe({ maxAge })` storage that throws no longer fails the request. Before, a successful `POST` could be reported as failed.
- `cache()` and `cacheWithSWR()` subtract the `Age` header, so a response that was already old in a CDN is not kept for its full `max-age` again.
- `cacheWithSWR()` does not serve responses with `must-revalidate` stale.
- `createSafeClient` could hang on a redirect if another reader held the body, for example with `dedupe()` in `plugins`.
- `stripHtmlToText()` lost the text after `<!-->` and `<!--x--!>`, and kept the script after `<script/>`.

### Axios adapter
- String bodies of `POST`, `PUT` and `PATCH` without a `Content-Type` are sent as `application/x-www-form-urlencoded`, as in axios. They were `text/plain`; set the header if you rely on that.
- Requests send `Accept: application/json, text/plain, */*`, as in axios.
- With `Content-Type: application/json`, a string that is not JSON is sent as a JSON string. `Date` bodies are sent as JSON.
- Arrays below the first level of a form get an index (`b[c][0]`), as in axios.

### Documentation
- The guide, READMEs and security policy are shorter. New: which undici version `createSafeLookup()` needs, and how to register the fetch tool with the OpenAI Responses API and MCP servers.

## [1.10.2] - 2026-12-25

Released together with `advanced-client-fetch-axios-adapter` 1.7.2.

### Documentation
- Streamlined root `README.md` and `packages/axios-adapter/README.md` for concise scannability.

## [1.10.1] - 2026-12-25

Released together with `advanced-client-fetch-axios-adapter` 1.7.1.

### Security
- `parseHostPattern` now parses ports from the trimmed, scheme-stripped authority segment before `/`, `?`, or `#`, preventing trailing-whitespace port-restriction bypasses and false port matches in paths.

### Axios adapter 1.7.1
- Wrap `responseType: "stream"` bodies so abort signal listeners are always cleaned up on stream end, error, cancel, or `settle()` failure (e.g. `validateStatus` rejection).
- Preserve `baseURL` query strings in `combineURL`, matching core `joinBaseAndPath`.
- Synced `SECURITY.md` notes and simplified package metadata and README docs.

## [1.10.0] - 2026-12-25

Released together with `advanced-client-fetch-axios-adapter` 1.7.0. The public API is unchanged; both packages are now built, linted and checked with one toolchain.

### Security
- **`blockedHosts` entries that could never match let the host through.** `*.example.com`, `.example.com`, `bücher.de` and `example.com:8080` were compared literally with the host name. They now work, in `allowedHosts` too: `*.example.com` and `.example.com` cover the subdomains (not the domain itself), a port limits the entry to that port. A plain `example.com` still covers the host and its subdomains.
- **`dedupe()` could give a caller the response for another URL.** The default key was a 64-bit FNV hash, for which two colliding URLs can be found in under a second. Keys now use SHA-256, also for request bodies in `dedupeWithBody()` and `cache({ cacheOnlyGET: false })`.
- **A very long host name or `baseURL` could block the process.** 60,000 dots took 1.5 to 5 seconds; the time is now linear.
- `createComprehensiveSecurity({ maxResponseSize })` also limits responses without `Content-Length`.
- Cache keys no longer contain the values of headers named in `Vary` in clear.
- A redirect that turns into a `GET` drops `Content-Encoding`, `Content-Language` and `Content-Location` with the body. `cleanHopByHopHeaders()` also removes `Trailer` and the headers listed in `Connection`.

### Fixed
- **Timeouts above 24.8 days fired at once**, because `setTimeout` overflows. This affected `timeout`, `retry({ totalTimeout, timeoutPerAttempt })`, long `Retry-After` waits with `retryAfterCap: Infinity` (which retried immediately), `sleep()`, `createSafeFetchTool({ timeoutMs })` and others.
- **A timeout or abort could get lost** while the body of a custom `transport` was read: garbage collection could drop the link between the signal and the request, and the call then never ended.
- `timeout()` and `retry({ totalTimeout })` cut a raw `Response` download (e.g. of a binary file) in the middle. As for streams, they now end with the headers.
- `cache()` kept outdated variants after a write when a URL had more than 100 of them.
- A Node.js `Readable` as request body was sent as JSON text; it is now streamed.
- `response.headers['set-cookie']` contains every cookie instead of only the last one.
- `createEnhancedSecurity()` scanned all known clients on every request (2.2 s for 20,000 clients, now 0.15 s).
- `createLazyLoader().getAsync()` tries again after a failed load.
- `internObjectKeys()` no longer sets the prototype from a `__proto__` key.

### Axios adapter 1.7.0
Compared call by call with axios 1.22:
- `headers['set-cookie']` of a response is an array, as in axios.
- Request headers in interceptors and `transformRequest` have `get`, `set`, `has` and `delete`.
- `transformRequest` / `transformResponse` accept a single function and get `(data, headers, status)`; `transformRequest` also runs without a body.
- `params` accepts `URLSearchParams`; objects with `Content-Type: multipart/form-data` are sent as a form; `FormData` with that header set by hand gets its boundary; `https://user:pass@host` is sent as basic auth.
- `signal` and `cancelToken` can be combined (one of them was ignored), and tokens of axios itself are accepted.
- `timeoutErrorMessage` and the interceptor option `runWhen` work; progress events have `progress` and `bytes`.
- Errors: `error.request` is set for timeouts and cancellations; other codes than 4xx are `ERR_BAD_RESPONSE`; size limits are `ERR_BAD_RESPONSE` / `ERR_BAD_REQUEST` and unparsable URLs `ERR_INVALID_URL` (all three were `VALIDATION_ERROR` or `ERR_BAD_REQUEST`); an abort without a reason has the message `canceled`.

### Tooling
- tsdown, Biome, TypeScript 7 and Vitest 5 replace tsup, ESLint and Prettier. The tarballs contain no source maps.
- `pnpm verify` runs every check, including publint and attw on both tarballs; the adapter is tested against the real axios.
- The build is tested on Node.js 18 and 20, everything else on 22, 24 and 26.

## [1.9.4] - 2026-12-24

Released together with `advanced-client-fetch-axios-adapter` 1.6.2. All fixes concern behaviour older than 1.9.3.

### Axios adapter 1.6.2: Security & Bug Fixes
- **A default header could not be removed for one request.** `api.get(url, { headers: { Authorization: null } })` (also `false` / `undefined`) still sent the default `Authorization`. The header is now left out, as in axios; `create({ headers })` too.
- **Options that are explicitly `undefined` replaced the defaults.** `allowAbsoluteUrls: undefined` switched off `allowAbsoluteUrls: false` and sent the credentials to the absolute URL; `timeout`, `maxContentLength`, `auth` and `baseURL` were lost the same way. They now keep the default (`validateStatus: undefined` still means "accept every status").
- An object sent with `Content-Type: application/x-www-form-urlencoded` is encoded as a form (`a=1&list[]=2&b[c]=3`) instead of JSON text.
- `params: null` drops the default `params`.

### Bug Fixes
- **`parseSSEStream()` / `parseNDJSONStream()` with a `signal` kept every chunk in memory until the stream ended.**
- **`circuitBreaker()` counted requests cancelled by the caller as failures**, so a search-as-you-type field could open the circuit of a healthy service. Timeouts still count. A cancelled half-open probe no longer reopens the circuit.
- `query` values: dates are sent as ISO 8601 and plain objects as JSON, as documented, instead of `Thu Jan 01 1970 …` / `[object Object]`.
- `HEAD` requests no longer fail with `maxContentLength` / `maxResponseSize` because of the size the server declares for the `GET` body.
- `createSafeClient()` and `createSSRFProtection()` honour `maxRedirects: 0` of the request (or of `createClient()`): the 3xx is not followed. It is an error as usual, unless `validateStatus` accepts it.
- `timeout: Infinity` and timeouts above about 24.8 days no longer abort at once.
- `retry({ retries: undefined })` uses the default instead of sending no request.
- `dedupe()` outside `cache()`: a `cache: false` request no longer joins a request that the cache answers.
- `Response.url` / `redirected` survive `progress()`, `maxResponseSize` and `maxContentLength`. `xsrf()` keeps the request body known to `dedupeWithBody()`.

### Performance
- `rateLimit()` no longer scans all keys on every request when more than `maxEntries` keys are active.

## [1.9.3] - 2026-12-24

Fixes from a last independent review. All of these are older than 1.9.2 unless noted. Upgrade if you use `dedupe()`, which the presets (`createNodeClient()`, …) enable by default.

### Security & Bug Fixes
- **`dedupe()` gave concurrent `Range` and conditional requests each other's response.** Its key ignored `Range`, `If-Range`, `If-None-Match`, `If-Modified-Since`, `If-Match` and `If-Unmodified-Since`: parallel chunk downloads of one URL all received the first chunk (silent corruption), and a plain `GET` could receive another caller's `206` part or empty `304`. The values are now part of every key, also with a custom `keyGenerator`; identical range requests still share one call. With `maxAge`, such requests neither store nor reuse completed responses, and a `206` is never stored.
- **`dedupe()` ignored `Vary`** (except `Vary: *` with `maxAge`). With `Vary: X-Tenant`, a caller with `X-Tenant: b` received the response for `X-Tenant: a`, in flight and within `maxAge`, unless the header was listed in `sensitiveHeaders`. The 1.9.2 notes said `dedupe({ maxAge })` reuses only what `cache()` would, which was not true here. A response now only goes to requests with equal values of the headers it names; other concurrent `GET`/`HEAD`/`OPTIONS` callers send their own request (as for `Set-Cookie`). Unsafe methods (`dedupeWithBody()`, custom `methods`) are still never sent twice: list tenant headers in `sensitiveHeaders`.
- **`dedupe()` callers could hang** when handing out the response failed: a body already consumed by middleware further in (two or more callers), or, new in 1.9.2, a custom transport whose `headers` object has no `has()`. The first now rejects every caller; the second works again.
- `dedupe({ maxAge })` skips the stored response for requests with `Cache-Control: no-cache` / `no-store`, like `cache()`. Such requests no longer join a concurrent request without the directive either, which an inner `cache()` could answer.
- `cache()` / `cacheWithSWR()` kept responses with an unreadable `max-age` (`public max-age=0`, `max-age=-1`, `Max-Age = 0`) for the default `ttl`; they are now stale at once. Quoted values (`max-age="60"`) are read.
- `requireCacheHeaders` (the Node.js preset default) recognises `s-maxage`, as documented; only the misspelling `s-max-age` matched.
- `cache()` variant keys are unambiguous: crafted header values could make two `Vary` variants share one entry. An unreadable name in `Vary` counts as `Vary: *` (it made the next request to that URL throw).

### Notes
- `DedupeEntry` has an optional `variant` field. A custom `DedupeStorage` that does not keep it never reuses responses with `Vary`.
- `dedupe({ maxAge })` keeps a response for `maxAge`, whatever its own `max-age` / `Expires`; use `cache()` for HTTP freshness.

## [1.9.2] - 2026-12-23

Fixes from a fourth review pass. `advanced-client-fetch-axios-adapter` 1.6.1 raises its peer range.

### Behaviour changes (please read)
- **`dedupe({ maxAge })` reuses only what `cache()` would reuse.** Within `maxAge`, later callers received the first caller's response even with `Set-Cookie` (for example a fresh anonymous session), `Cache-Control: no-store`, `private` (a per-user response), `no-cache` or `Vary: *`. Such responses are no longer kept. `cache()`, `cacheWithSWR()` (with their default `validateResponse` / TTL) and `dedupe({ maxAge })` now use one predicate for this, so they cannot drift apart. The directives are matched case-insensitively anywhere in `Cache-Control`, as in 1.9.1 (fail closed: malformed lists such as `private; max-age=60` are not reused either).
- **Concurrent `GET`/`HEAD`/`OPTIONS` `dedupe()` callers no longer share a response that sets cookies** (the in-flight sharing the presets enable by default). When the shared response carries `Set-Cookie`, only the first waiting caller (normally the one that started the request) receives it; every other caller sends its own request, which is not deduplicated again and runs with that caller's own timeout and abort. Responses without `Set-Cookie` are still shared from one network call. Unsafe methods deduplicated with `dedupeWithBody()` or a custom `methods` list (`POST`, `PUT`, `PATCH`, `DELETE`) are never sent more than once, so their response is still shared, `Set-Cookie` included. Browsers are unaffected (they never expose `Set-Cookie`).

### Bug Fixes
- **Cache and `dedupe({ maxAge })` hits keep `url`, `redirected` and `type`, also on their clones.** Responses rebuilt from stored bytes (`cache()`, `cacheWithSWR()`, `dedupe({ maxAge })`, `MemoryCacheStorage.get()`, `MemoryDedupeStorage.get()`) had `url: ''`, `redirected: false` and `type: 'default'`; middleware that read `ctx.res.url` after a redirect saw an empty URL, and so did concurrent `dedupe()` callers that joined a cache hit. For `dedupe({ maxAge })` this was a regression in 1.9.1.

### `advanced-client-fetch-axios-adapter` 1.6.1
- **Peer range `^1.9.1`** (was `^1.6.0`). With core 1.6–1.8, which the old range allowed, `maxContentLength` was not enforced for `responseType: 'stream'` responses and `data:` URLs, so the protection the adapter documents for the axios CVE-2025-58754 class did not apply. No code change. If your project pins an older core exactly (for example `"advanced-client-fetch": "1.8.1"`), `npm install` now fails with `ERESOLVE`; upgrade `advanced-client-fetch` to 1.9.1 or later (or stay on adapter 1.6.0 until you can). pnpm and Yarn only warn; with a range such as `^1.8.0` npm upgrades core.

### Tooling, CI & supply chain
- pnpm settings (`autoInstallPeers`, `linkWorkspacePackages`) moved from `.npmrc` to `pnpm-workspace.yaml`. pnpm 11 and later, which Dependabot runs, ignore them in `.npmrc`, so Dependabot's lockfile had `autoInstallPeers: true` and its PR failed at `pnpm install --frozen-lockfile`.
- CI and release workflows install exactly pnpm 10.34.9 (not the newest 10.x at run time); the GitHub Pages build no longer restores the pnpm store from the Actions cache.
- `@types/node` 22.20.8 (dev).

### Docs
- SECURITY.md: provenance is claimed only for releases published via `release.yml`, not for versions published by hand; `hashKey('md5' | 'sha256')` are no longer called legacy aliases.

## [1.9.1] - 2026-12-23

Security and correctness fixes from a third review pass. `advanced-client-fetch-axios-adapter` is unchanged (1.6.0).

### Behaviour changes (please read)
- **`dedupe()` no longer merges requests of different users for most credential headers.** Its default key (`DEDUPE_KEY_HEADERS`) hashed only `Authorization`, `Cookie`, `Proxy-Authorization` and `X-API-Key`, so concurrent identical GETs (and, with `maxAge`, later ones) carrying different `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `Private-Token` or `X-Amz-Security-Token` values got the first caller's response. This affects the presets, which enable `dedupe()` by default. The key now hashes every `DEFAULT_SENSITIVE_HEADERS` entry plus `Accept` / `Accept-Language`.
- **New `sensitiveHeaders` client option (and `cache()` / `cacheWithSWR()` / `dedupe()` plugin option).** It was only a `createSafeClient` redirect option. It now reaches plugins as `ctx.meta.sensitiveHeaders`: `cache()` / `cacheWithSWR()` do not cache requests carrying those headers, and `dedupe()` keeps their callers apart. Names are trimmed and lower-cased; a name that is not a valid header name (`'x tenant'`, `'x-tenant:'`) throws a `ConfigurationError` when the client or plugin is created (`createClient`, `createSafeClient`, `createSSRFProtection`, `cache()`, `dedupe()`), never per request. A request's `meta.sensitiveHeaders` (array or string) can add names but never remove the client's.
- **`dedupe()` and `cache()` keep credential sets apart with an exact comparison, whatever the key generator.** The credential headers (`DEFAULT_SENSITIVE_HEADERS`, the client's and the plugin's `sensitiveHeaders`) go into the key as a keyed digest (HMAC-SHA-256 construction, random per-process key, 128 bits), and a request only joins an in-flight call or reuses a stored response when its credential headers are exactly equal. Before, the separation rested on an unkeyed 64-bit FNV hash, for which colliding values can be computed in seconds, and a custom `dedupe({ keyGenerator })` dropped the default credential headers. Keys, `onDedupe` and events never contain clear credential values (`dedupeWithHeaders()` used to put the raw header values in its key; it now uses the same digest and exact comparison).
- **`cache({ cacheAuthenticated: true })` / `cacheWithSWR({ cacheAuthenticated: true })` keep one entry per credential set** instead of one entry per URL shared by every caller. Responses are no longer served to a caller with other credentials.
- **`hashKey(key, 'sha256')` and `hashKey(key, 'md5')` compute real SHA-256 / MD5** (UTF-8, synchronous, no dependencies). They silently returned the FNV hash. Keys built with `createKeyGenerator({ hashAlgorithm: 'sha256' | 'md5' })` change once (one cache miss in external stores). `'fnv'` (the default) is unchanged.
- **`cache()` / `cacheWithSWR()` no longer share responses of requests that carry API keys.** Only `Authorization` and `Cookie` counted as credentials, so two tenants calling with different `X-API-Key` headers got each other's cached responses. Every `DEFAULT_SENSITIVE_HEADERS` name (`X-API-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `Private-Token`, `X-Amz-Security-Token`, …) now makes a request "authenticated" (not cached unless `cacheAuthenticated: true`).
- **`cache()` honours `Expires`.** It was ignored when computing the TTL, so with `requireCacheHeaders` (the `createNodeClient()` default) a response with `Expires` in the past — a common "do not cache" signal — was cached for the default 5 minutes. A future `Expires` now sets the TTL (relative to the response `Date`); a past or invalid one means not cacheable (RFC 9111 §4.2.1, §5.3). `Expires` is parsed as a strict HTTP-date (`parseHttpDate()`, exported), so values such as `2030` or `x 2030` are expired instead of lasting for years. `Cache-Control: max-age` still wins.
- **`dedupe({ maxAge })` stores a completed response only after its whole body arrived**, up to the new `maxEntryBytes` (default 5 MiB, as `cache()`). It stored an unread copy at once: a first caller whose body read timed out or was aborted made every later caller within `maxAge` fail with `ABORT_ERROR` without a request, and each entry buffered the full body without limit.
- **`retry({ totalTimeout })` also bounds reading a buffered body** (json/text/blob/arrayBuffer) with what is left of the total budget, as `timeout()` and the client `timeout` do since 1.9.0. Before, a server that sent headers and then stalled hung the call forever. `timeoutPerAttempt` still ends with the headers: the body is read after `retry()` returned and can no longer be retried, so a slow but healthy download is not cut off. Streamed/raw responses (`stream`, `document`, SSE/NDJSON) stay open. Attempt timeouts now abort with a typed `TimeoutError` (message `Request timed out after …ms`).
- **`MemoryCacheStorage` and `MemoryDedupeStorage` have a total byte budget** (default 50 MiB, least recently used entries evicted first). It is set with `cache({ maxTotalBytes })`, `dedupe({ maxTotalBytes })` or the storage constructors. Before, only entries were counted, so up to 1000 × 5 MiB could be kept. The budget counts the bytes really held: stored entries keep their body bytes and every hit (and every `get()`) gets a new `Response` built from them instead of `clone()`, which kept a second, tee-buffered copy per entry after the first hit. `set()` with a response that did not come from the plugins reads (consumes) its body to measure it; a body larger than the budget is not stored.

### Security & Bug Fixes
- **`MemoryCookieJar` (RFC 6265bis):** `__Secure-` / `__Host-` prefixes are matched case-insensitively (an `http:` response could store `__host-sid` with a `Domain`); a non-`Secure` cookie set from an `http:` URL can no longer overwrite or shadow (narrower `Path`, parent `Domain`) a `Secure` cookie of the same name ("leave Secure cookies alone").
- **Cancelling the body of a cache or `dedupe({ maxAge })` hit** (`await res.body.cancel()` on a `raw`/`stream` result) never settled, because the hit was a tee branch of the stored response.
- **`parseHttpDate()`** checks every date component: impossible dates (`31 Feb`, `24:00:00`, year 0) are invalid instead of rolling over, and RFC 850 two-digit years follow RFC 9110 §5.6.7 (more than 50 years ahead means the previous century).
- **`parseRetryAfter()`** used V8's lenient date parser, so garbage such as `+5` or `abc 1` became a 0 ms delay (no backoff) and `x 2030` years. Only delay-seconds, RFC 9110 HTTP-dates (case-insensitive, `GMT` or `UTC`, weekday optional; asctime read as GMT) and ISO 8601 timestamps are parsed now; anything else is 1 s.

### Tooling, CI & supply chain
- GitHub Actions upgraded to node24 majors (checkout v7, setup-node v7, pnpm/action-setup v6, configure-pages v6, upload-pages-artifact v5, deploy-pages v5; the node20 versions no longer run on GitHub-hosted runners) and pinned to full commit SHAs; least-privilege `permissions`, `persist-credentials: false`, timeouts; test matrix Node 20/22/24/26 plus the Node 18 runtime smoke test; checked with actionlint and zizmor.
- New `release.yml`: publishes on `v*` tags with npm trusted publishing (OIDC) and provenance (build and pack without `id-token`, publish from a separate `npm` environment job, core before adapter, already-published versions skipped). `scripts/publish.sh` remains the manual fallback.
- Dependabot (npm + GitHub Actions, grouped, 7-day cooldown); pnpm `minimumReleaseAge: 10080` (7 days). Every version in the lockfile was checked to be at least 7 days old.
- esbuild 0.28.2 via a pnpm override (GHSA-g7r4-m6w7-qqqr in 0.27.x, dev-only); prettier 3.10.3; typescript-eslint stays on 8.76.x (8.77.0 is newer than the 7-day policy).
- SECURITY.md: GitHub private vulnerability reporting link, Node.js support policy and the unpatched `undici` of end-of-life Node lines; CONTRIBUTING.md: release process and supported Node versions.

## [1.9.0] - 2026-12-22

### Behaviour changes (please read)
- **`createSafeFetchTool()` checks DNS by default on Node.js / Bun / Deno.** Hostnames are resolved (`createNodeDnsResolver()`) before every request and redirect hop, and every address must be public, so names such as `localtest.me` that resolve to `127.0.0.1` are blocked. Enabled only where `node:dns/promises` can be imported (not in browsers, Edge or Cloudflare Workers, which keep the IP-literal check); adds one uncached DNS lookup per request and redirect hop; if DNS is importable but cannot resolve (e.g. names resolve only through an HTTP proxy), requests fail closed. Opt out with `resolveHost: false`, or pass your own `resolveHost`.
- **Credential headers are stripped on cross-origin redirects** in `createSafeClient()` / the fetch tool: `Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `X-CSRF-Token`, `X-XSRF-Token`, `Private-Token`, `X-Amz-Security-Token` (`DEFAULT_SENSITIVE_HEADERS`). Add your own with `sensitiveHeaders: ['x-my-token']` (names are added to the defaults, which are always stripped). A redirect `Location` with `user:pass@` is rejected.
- **`allowAbsoluteUrls: false` also keeps the path below `baseURL`** (`'../admin'`, `%2e%2e/`, and dot segments built from encoded separators such as `..%2f`, `%2E%2E%5C` or multiply-encoded `%252e%252e%252f`, `..;` path parameters (Tomcat/Spring), overlong UTF-8 (`%c0%ae`), IIS `%u002e`/`%u002f`/`%u005c` and fullwidth separators throw `ValidationError`; encoded slashes that do not form a dot segment, e.g. `group%2Fproject`, are kept; `//host` stays a path below `baseURL` as before); previously only the host was pinned. `isWithinBaseURL()` is exported.
- **`MemoryCookieJar` rejects "supercookies"**: `Domain=` set to a public suffix (`com`, `co.uk`, `github.io`, … a small built-in list; plug in a full list with `new MemoryCookieJar({ isPublicSuffix })`) is rejected unless it equals the host (then the cookie is host-only); `Domain=` on IP hosts must match exactly; cookies with control characters are rejected. The jar is bounded (`maxCookiesPerDomain` 50, `maxCookies` 3000, `maxCookieSize` 4096, oldest evicted). Cookies are stored for the final URL after redirects.
- **`createNodeClient()` caches only responses with explicit freshness** (`Cache-Control: max-age`/`s-maxage` or `Expires`) — it used to cache every 200 GET for 5 minutes. Opt out: `createNodeClient({ cache: { requireCacheHeaders: false } })`.
- **`rateLimit()` default key is the request origin** (one budget per upstream host, as APIs enforce limits) instead of the full URL, where every query string got its own budget. Restore with `keyGenerator: (req) => req.url`. `defaultRateLimitKey` is exported.
- **`cache()` / `cacheWithSWR()` / `cacheWithCustomTTL()`** never store responses with `Set-Cookie`, streaming or raw responses (SSE / NDJSON / `responseType: 'stream'` / `'document'`) or bodies larger than `maxEntryBytes` (default 5 MiB); the copy is buffered in the background (dropped after 30 s), so the response is not delayed until its body ends, and a later request for the same key waits for that copy at most 250 ms and never past its own timeout/abort, and a response whose request started before a successful write to the same URL is never stored; honour request `Cache-Control: no-store` / `no-cache`; a successful `POST`/`PUT`/`PATCH`/`DELETE` invalidates cached entries of the same URL (also with `cacheOnlyGET: false`); `cacheOnlyGET: false` keys bodies. `MemoryCacheStorage` evicts least-recently-used entries.
- **Presets keep your `plugins`.** `createNodeClient({ plugins: [...] })` (and browser/edge/deno/bun) used to drop them silently; they now run after the preset middleware.
- **SSE `retry:`** in a block without `data:` is reported on the next event (EventSource behaviour) instead of being dropped.
- **Error bodies of `responseType: 'stream'` / `'document'` requests (and `sse()` / `ndjson()`) are not read** when the status is an error; `error.data` is `undefined` and `error.response.body` is still readable. (An endless error stream used to hang the call.)

### Security & Bug Fixes (`advanced-client-fetch`)
- **Node 18:** the client crashed with `crypto is not defined` on Node 18 without `--experimental-global-webcrypto` (every request id). Node 18 is now smoke-tested in CI on the built package.
- **`stripHtmlToText` / fetch tool:** quadratic-time search for `</script>`/`</style>` let a crafted page burn seconds of CPU per call; now linear. Quote handling and numeric entities (`&#0;`, surrogates, out-of-range → U+FFFD) fixed.
- **`dedupe()`:** with `retry()` before it (the order used by every preset) a retryable 503 hung the request forever; one caller's abort or timeout rejected every waiting caller; single callers got a needlessly buffered clone; streaming (SSE/NDJSON) requests were shared. Each caller now gets its own response and abort; the shared request is aborted only when every caller aborted, and a new request never joins a call that is being aborted; an already-aborted caller sends nothing. `MemoryDedupeStorage` honours `maxAge` and is bounded (`maxEntries`, default 1000).
- **Redirect replay (`createSafeClient`):** 307/308 replays used a tee of every request body (doubling memory for uploads); registered bodies are replayed directly (FormData gets a fresh multipart `Content-Type`) and a streamed upload that would need replay fails with `SecurityError('redirect')` instead of being buffered.
- **Downloads stayed linked/abortable incorrectly** with `timeout()` or `retry({ timeoutPerAttempt | totalTimeout })`: the timeout aborted a body that was already being read, or abort listeners leaked for raw `Response` results. Signals stay linked until the body ends, then are released.
- **`circuitBreaker()`:** concurrent failures each wrote a stale copy of the circuit, so a burst of 503s never opened it.
- **`cacheWithSWR()`:** background revalidation reused the caller's context (an outer middleware could see the revalidation response or a closed signal); it now runs on its own forked context and signal.
- **SSE / NDJSON parsers:** tiny network chunks kept their whole backing buffers alive (up to ~250× memory for a long line); a line that spans chunks is now copied into a reusable buffer, while lines inside one chunk stay zero-copy.
- **`createSafeLookup`:** a throwing `isAllowed` crashed the process from inside a DNS callback; it now blocks the address. The callback runs exactly once.
- **`createSecurityGuards` rate limiter:** pruning ran on every request once more than 1000 hosts were tracked (O(n) per request); it is amortised and LRU-capped.
- **`timeout()` plugin (and the presets that use it) now also bounds reading a buffered body** (`json`/`text`/`blob`/`arrayBuffer`); a server that sent headers and then stalled hung forever. Streamed/raw responses (`stream`, `document`, SSE/NDJSON) are still bounded until the headers only.
- **A user abort or timeout while the response body is read** surfaced as `AdvancedClientFetchError` (`HTTP_ERROR`, "Failed to parse response"); it is now an abort error (`ABORT_ERROR`) or `TimeoutError`, as during the headers phase.
- **`maxContentLength`** is now enforced for `responseType: 'stream'` / `'document'` while the body is read, not only via `Content-Length`.
- **Query params:** `Date` values are serialised as ISO 8601 and objects as JSON (were local date strings / `[object Object]`); params are inserted before a `#fragment`; a query string in `baseURL` is kept.
- **`CancelToken.subscribe()`** on an already-cancelled token no longer retains the listener.
- **`isLocalhost()`** matched hostnames such as `127.0.0.1.nip.io`; the `127.0.0.0/8` rule now applies to IP literals only. `isPrivateIP()` also covers `2001:2::/48`, `2001:10::/28`, `2001:20::/28`, `3fff::/20`, `5f00::/16`.
- **`metrics()`:** a throwing `onMetrics` sink no longer turns a successful request into a failure.
- **`createProductionNodeClient()`** passed an unsupported `staleWhileRevalidate` flag to `cache()`; removed (use `cacheWithSWR()` for SWR).
- **`createAttemptSignal()`** no longer mutates the caller's signal when no timeout is set.
- **Lazy loaders** use `node:` specifiers and `globalThis.crypto` (browser bundles no longer reference bare `crypto` / `zlib`).

### Features (`advanced-client-fetch`)
- **`createSafeFetchTool({ returnErrors: true })`** (typed: `SafeFetchTool<true>`; without the option `execute()` keeps its 1.8 return type) — failures resolve to `{ url, error: { code, message } }` (`invalid_input`, `url_not_allowed`, `too_large`, `unsupported_content_type`, `timeout`, `aborted`, `fetch_failed`) that agents can hand straight back to the model; messages never contain resolved IP addresses. Helpers `isSafeFetchToolError()`, `toSafeFetchToolError()`.
- **`allowedContentTypes`** (fetch tool) — reject other content types before reading the body; **`allowedDomains` / `blockedDomains`** aliases.
- **`toAISDKTool(tool, jsonSchema)`** — Vercel AI SDK adapter without a dependency (pass the SDK's `jsonSchema`).
- **`createMockTransport(routes)`** — in-memory transport for tests and demos (method/URL/RegExp/predicate routes, `times`, JSON bodies, delays that respect aborts, recorded `calls`).
- **`idempotencyKey()`** plugin — one `Idempotency-Key` per logical POST/PATCH, reused across retries in any plugin order (kept on `ctx.meta.idempotencyKey`), also as a caller plugin of a preset.
- **`retry({ retryAfterExceedsCap: 'stop' })`** — return the 429/503 instead of retrying early when `Retry-After` is longer than the cap.
- **`blockHttpsDowngrade`** security option — reject `https:` → `http:` redirects.
- **`cacheWithSWR({ revalidateTimeout })`** (default 30 s) — a hanging background revalidation is abandoned so the key is revalidated again later.
- **`cache({ requireCacheHeaders, maxEntryBytes })`**, **`createCookieJar(options)`**, **`MemoryCookieJarOptions`**, **`createDomainCookieMiddleware`** (now exported, as documented in SECURITY.md), **`attachResponseCleanup()`**.

### Deprecated
- `lazyLoaders` / `lazyLoad*` helpers (use dynamic `import('node:…')`).
- `CacheOptions.respectHeaders` (never had an effect; headers are always respected).

### Features & Fixes (`advanced-client-fetch-axios-adapter@1.6.0`)
- **Security:** instances created from one config object shared its header objects, so `defaults.headers.common.Authorization` set on one instance was sent by the other (and the source config was mutated); headers are now deep-copied per instance.
- **Security:** with `allowAbsoluteUrls: false`, `../` and encoded dot segments (`..%2f`, `%2E%2E%5C`, `..;`) climbed out of the `baseURL` path (sending default headers to another part of the API); they now reject with `ERR_INVALID_URL`. Protocol-relative `//host/...` is unchanged: a path below `baseURL` (`//users` → `<baseURL>/users`), as in the core client.
- `CancelToken` works as a constructor (`new CancelToken(executor)`) as well as `CancelToken.source()`, with `reason` / `promise` / `throwIfRequested()`. **Note:** `source().token` used to be a bare `AbortSignal`; it is now an axios-style token that exposes the signal as `token.signal` (the adapter accepts either in `cancelToken` or `signal`). Pass `token.signal` if you handed the token to native `fetch`.
- `instance.create()` inherits `instance.defaults` changed after creation (axios behaviour).
- `defaults.headers.common` / per-method groups exist up front (`axios.defaults.headers.common['X'] = …` works).
- Response headers have case-insensitive `get()` / `has()` (non-enumerable; keys and JSON unchanged).

### Tooling & docs
- Unit tests run on Node 20+ (vitest 4 does not support Node 18). Node 18 is checked by a runtime smoke job instead. Known Node 18 difference: cancelling `error.response.body` of an error response may not cancel the underlying connection (older undici tee behaviour).
- Wrapped responses (timeouts, dedupe, size limits) keep `url` / `redirected` on `clone()`.
- Node 18 runtime smoke job in CI (built package, ESM + CJS, plugins, safe client, SSE, fetch tool, adapter); `test:dist` runs it.
- Bundle check that the browser build has no bare Node built-in imports.
- Internal `@advanced-client-fetch/*` workspace packages are marked `private`.
- `examples/` rewritten against the published entry points (they run offline with `createMockTransport`) and type-checked in CI (`examples/tsconfig.json`); `examples/basic-usage.js` is now `examples/basic-crud.js`.
- MIGRATION.md samples fixed (`plugins`, `window`/`requests`, `withCredentials`, mock-transport tests) and an "Upgrading to 1.9.0" table added; SECURITY.md, AGENTS.md, CONTRIBUTING.md, README, GUIDE, API reference, llms.txt, SKILL.md and the demo updated. RELEASE_NOTES.md now points to this changelog (the 1.0 notes are kept as a marked historical document).

## [1.8.1] - 2026-12-21

### Fixes
- **Timeouts and aborts could fail to reach a custom `transport` on Node 20.** Node 20's undici links `Request.signal` to the init signal through a `WeakRef`; when nothing else held the `Request` (for example a transport that only settles on abort), garbage collection could drop that link and the request never settled. The client now pins the `Request` to its source signal while the transport runs. Real `fetch` calls were not affected in practice. Found by the Node 20 CI job (`maps timeouts to ECONNABORTED`).

## [1.8.0] - 2026-12-21

### Behaviour changes (please read)
- **`circuitBreaker()` default key is now the request origin** (one circuit per upstream service) instead of the full URL. Pass `keyGenerator: (req) => req.url` for the old per-URL circuits. Healthy circuits are removed from storage and storage is bounded by the new `maxEntries` option (default `1000`).
- **`dedupe()` default key now includes hashed `Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Accept` and `Accept-Language` headers** (`defaultDedupeKeyGenerator`, `DEDUPE_KEY_HEADERS`). Requests that differ only in these headers are no longer merged.
- **`allowLocalhost` and `allowPrivateIPs` are independent**: `allowLocalhost: true` now also allows `127.0.0.0/8` / `::1` literals (previously they also required `allowPrivateIPs`); `allowPrivateIPs: true` alone does not allow loopback. Shared rule: `isDisallowedAddress()`.
- **Specialised presets** (`createAPIServerClient`, `createDatabaseClient`, `createMobileBrowserClient`, …) now let the options you pass override their defaults (previously e.g. `cache: false` was silently overwritten).
- **`MemoryCookieJar`** follows RFC 6265 more closely (see Fixes); cookie values are sent back exactly as received instead of being re-encoded with `encodeURIComponent`.
- **`parallel()`** now runs the given middleware with a no-op `next` and then continues the chain once (it previously always rejected with `next() called multiple times`).

### Security & Bug Fixes (`advanced-client-fetch`)
- **Duplicate core in `advanced-client-fetch/all`:** `dist/all.*` bundled its own copy of core, so error classes (`instanceof RateLimitError`, `SecurityError`, …), `isXxxError()` guards and the request-body registry differed between `advanced-client-fetch` and `advanced-client-fetch/all` (e.g. `progress()` from `/all` reported upload `total: 0` with a client from the main entry). `/all` now imports core from `./index.js` / `./index.cjs` (also ~58 % smaller: `all.js` 92 KB → 38 KB minified).
- **Streamed responses stayed un-abortable:** with a `timeout` set, the caller's `signal` was detached as soon as the headers arrived, so aborting `client.stream()` / `responseType: 'stream'` / raw `Response` downloads had no effect. The signal now stays linked until the body is read or cancelled (`client.sse()` / `ndjson()` included).
- **`createSafeFetchTool` deadline:** `timeoutMs` only covered the response headers; a server that stalled mid-body could hang an agent forever. It is now a deadline for the whole call (body included) and the stalled stream is cancelled. `execute(input, { signal | abortSignal })` accepts a per-call signal (Vercel AI SDK style).
- **`dedupe()` cross-user response sharing:** concurrent GETs with different credentials were merged into one response (data leak in server-side proxies/BFFs).
- **`cache()` / `cacheWithSWR()`:** `206 Partial Content` responses to `Range` requests were stored under the plain GET key and served to full requests; `Range` requests now bypass the cache and only `200`/`203` are stored. `cacheWithSWR()` stored `no-cache` / `max-age=0` responses and ignored `Vary`; it now follows the same rules as `cache()` and shortens freshness to `max-age`.
- **`circuitBreaker()`:** a request admitted before the circuit opened could close a half-open circuit while the probe was still in flight; only the probe can close it now. Storage no longer grows with every distinct failing URL.
- **`MemoryCookieJar`:** `Domain` cookies are sent to the domain and its subdomains (they were only sent to the exact host that set them); same-name cookies on different paths no longer overwrite each other; RFC default-path; `Max-Age` wins over `Expires`; `Secure` cookies are not accepted from `http:`; `__Secure-` / `__Host-` prefix rules; longest path first.
- **`once()`** keyed on `middleware.name`, so two anonymous middleware wrapped with `once()` shared one key and the second never ran.
- **`CancelToken.race()` / `raceCancelTokens()`** leaked subscriptions on later tokens when an earlier one was already cancelled; cancelled tokens release their listeners.
- **`internHeaders()`** stored header values (Authorization, Cookie) in a process-wide cache; only names are interned now.
- **Presets:** `headers` passed as a `Headers` instance were dropped; `createEdgeClient` forced a 30 s client timeout (ignoring `timeout`, including `timeout: false`) and turned `maxRedirects: 0` into `3`.
- **Packaging:** `node:` specifiers are preserved in the bundles (tsup stripped them to `dns` / `dns/promises`); `typesVersions` makes `advanced-client-fetch/all` resolve for `moduleResolution: node10`; `engines.pnpm` removed from the published manifest.
- **Connect-time SSRF errors** from `createSafeLookup` (`code: 'ESSRF'` in the `cause` chain) surface as `SecurityError` (`type: 'ssrf'`) instead of a generic `NetworkError`.

### Features (`advanced-client-fetch`)
- **`createSafeLookup(options?)`** — DNS-rebinding-safe, connect-time SSRF guard for Node.js: a `dns.lookup`-compatible function for undici `Agent({ connect: { lookup } })` (Node's built-in `fetch` via `dispatcher`) and `http(s).Agent({ lookup })`. Options: `allowPrivateIPs`, `allowLocalhost`, `isAllowed`, `onBlocked`, `lookup`. `node:dns` is loaded lazily (browser/Edge-safe).
- **`fetchOptions`** (client and per request) — extra `fetch()` init such as an undici `dispatcher` (proxy, pool, DNS pinning), `cache`, `keepalive`, `priority` or Next.js `next`. `method`, `headers`, `body`, `signal` and `redirect` are ignored so timeouts and SSRF redirect validation cannot be bypassed. Custom transports receive them as a second argument.
- **`allowAbsoluteUrls`** (client and per request, default `true`) — `false` keeps every request URL below `baseURL`, so user/LLM-controlled paths can never send default credentials to another host (same option as axios ≥ 1.8). Also on `buildURL(…, allowAbsoluteUrls)`.
- **`schema`** request option — validate the parsed body with any Standard Schema v1 validator (Zod 3.24+, Valibot, ArkType, Effect Schema); failures reject with `ValidationError` (`field: 'schema'`, `value: issues`). Types `StandardSchemaV1`, `StandardSchemaV1Result`, `FetchOptions` exported.
- **`toAnthropicTool(tool)` / `toOpenAITool(tool, { strict? })`** — convert `createSafeFetchTool()` (or any MCP-shaped tool) to provider tool definitions.
- **`isIPAddress(value)`**, **`isDisallowedAddress(host, options)`**; plugins export **`defaultDedupeKeyGenerator`** and **`DEDUPE_KEY_HEADERS`**; `circuitBreaker({ maxEntries })`.
- **`llms-full.txt`** (generated at build time: llms.txt + guide + API reference + security policy), exported as `advanced-client-fetch/llms-full.txt`.

### Features & Fixes (`advanced-client-fetch-axios-adapter@1.5.0`)
- **`allowAbsoluteUrls`** (instance option, `defaults` or per request) keeps `url` below `baseURL`, as in axios ≥ 1.8.
- Core options such as `fetchOptions` (e.g. an undici `dispatcher` for proxies) are forwarded to the underlying client.

### Tooling & docs
- `pnpm test:dist` (`scripts/smoke-dist.mjs`) checks the built ESM/CJS entries, the shared core and browser safety; it runs in CI and `prepublishOnly`.
- CI matrix adds Node 24; README, GUIDE (new "AI Agents & LLM Apps" section), API reference, llms.txt, SKILL.md, SECURITY.md, AGENTS.md, demo (new scenario 6) and `examples/ai-agent-safe-fetch.ts` updated.

## [1.7.1] - 2026-12-21

### Fixes (`advanced-client-fetch`)
- **Entity decoder prototype guard (`agent-tool.ts`):** Checked own properties via `Object.prototype.hasOwnProperty.call` in `decodeHtmlEntities()` so `&toString;`, `&constructor;`, `&valueOf;`, and `&__proto__;` never leak `Object.prototype` functions into extracted text.
- **DNS resolver resilience (`agent-tool.ts`):** Cleared rejected `dnsPromise` on transient `node:dns/promises` import failure and stripped optional IPv6 `[...]` brackets before lookup/cache key normalization.
- **Bounded `maxBytes` / `maxChars` (`agent-tool.ts`):** Normalized negative or non-finite `maxBytes`/`maxChars` to safe defaults in `createSafeFetchTool()` so `truncateText()` cannot slice with negative bounds.

## [1.4.2] - 2026-12-21 (`advanced-client-fetch-axios-adapter`)

### Fixes (`advanced-client-fetch-axios-adapter@1.4.2`)
- **Case-insensitive header merging & prototype guard:** Added `setHeaderCaseInsensitive()` so `config.headers` overrides `defaults.headers` regardless of casing (e.g. `Content-Type` overrides `content-type`), `config.auth` replaces lowercase `authorization` instead of producing duplicate header keys, and `__proto__`/`constructor`/`prototype` keys are ignored.
- **`instance.create()` merging:** Fixed `api.create(config)` so `headers` (including `Headers` instances and method groups) and `params` merge cleanly with parent options instead of overwriting them.
- **Packaging:** Included `SECURITY.md` in published `advanced-client-fetch-axios-adapter` tarball `files`.

## [1.7.0] - 2026-12-21

### Features (`advanced-client-fetch`)
- **Bounded SSE & NDJSON streaming (`streaming.ts`):**
  - Added `parseSSEStream(stream, options?)` with `data:`, `event:`, `id:` (ignoring NUL), `retry:`, comment lines (`:`), multi-line `data:` joining, `\r\n`/`\r`/`\n` (including chunk-split `\r\n`), UTF-8 BOM stripping, `maxEventBytes` (default `1 MiB` enforced on raw UTF-8 bytes before decoding), `maxEvents`, `signal`, and `stopOnDone` (default `true` for `data: [DONE]`). Always cancels the reader and detaches abort listeners on abort, early `break`, or error.
  - Added `parseNDJSONStream<T>(stream, options?)` with `maxLineBytes` (default `1 MiB`), `maxEvents`, `signal`, `ignoreInvalidLines` (default `false`), and trailing-line flushing at EOF.
  - Added `client.sse(url, options?)` and `client.ndjson<T>(url, options?)` on `Client` (setting `Accept: text/event-stream` / `application/x-ndjson`, `responseType: 'stream'`, validating `2xx` status, and forwarding `signal`).
- **AI Agent Safe Fetch Tool & Node DNS Resolver (`agent-tool.ts`):**
  - Added `createNodeDnsResolver({ ttlMs?, maxEntries? })` using dynamic `await import('node:dns/promises')` (`lookup(hostname, { all: true, verbatim: true })`) with optional bounded LRU TTL cache (disabled by default, `ttlMs: 0`). Externalized `node:dns` and `node:dns/promises` in `tsup.config.ts` so browser/Edge bundles stay clean.
  - Added `createSafeFetchTool(options?)` returning an agent-ready `fetch_url` tool (`{ name, description, inputSchema, execute }`) powered by `createSafeClient` with SSRF protection, `maxBytes` (default `2 MiB`), `timeoutMs` (default `15000`), linear-time HTML-to-text conversion (`stripHtmlToText`), `maxChars` truncation (default `20000`, surrogate-safe), and JSON-serializable `{ url, status, contentType, text, truncated, bytesRead }` output.
- **AI discoverability & trust files:** added `llms.txt` (exported as `./llms.txt`), `AGENTS.md`, `SECURITY.md`, and `skills/advanced-client-fetch/SKILL.md`.

### Security & Bug Fixes (`advanced-client-fetch`)
- **SSRF (`security.ts`):** decoded RFC 2765 SIIT IPv4-translated IPv6 (`::ffff:0:0:0/96`); failed closed when `resolveHost` returns non-IP strings; released `replaySource` request stream tees in `finally` (and on non-body redirects); cancelled response bodies on rejected redirects (`opaqueredirect`, `maxRedirects`, invalid `location`, failed hop SSRF check) and oversized `Content-Length` responses; copied `cachedBodyBuffer` via `.slice(0)` and re-registered hop request bodies on `307`/`308` redirects.
- **Security guards (`security.ts`):** fixed `createComprehensiveSecurity` to ignore falsy `maxRequestSize: 0` / `maxResponseSize: 0`, check `getRequestSize(ctx.req)` instead of `Content-Length` only, and cancel oversized response bodies; bounded `createEnhancedSecurity` per-request map pruning to `size > 1000`.
- **Core client (`client.ts`):** changed `requestOptions.timeout || timeout` to `requestOptions.timeout ?? timeout` so `timeout: 0` disables a client default timeout; cancelled response bodies when `maxContentLength` is exceeded; bounded `readErrorBody` streaming reads when `Content-Length` is missing/spoofed; lowercased `Content-Type` before auto-detection.
- **Utilities (`utils.ts`):** blocked prototype-pollution keys (`__proto__`, `constructor`, `prototype`) and inherited keys in `deepMerge`; prevented `parseRetryAfter` from misparsing ISO dates or negative values as delay-seconds; hardened `getRequestSize` / `getResponseSize` against negative/spoofed `Content-Length`; recognized non-http(s) URI schemes in `buildURL` so `baseURL` cannot mask `file://`/`gopher://`/`javascript:` URLs.
- **Cookies (`cookie-manager.ts`):** fixed `createDomainCookieMiddleware` substring domain matching vulnerability to require exact/label-boundary matching; enforced RFC 6265 path segment boundary matching in `MemoryCookieJar`; rejected `Set-Cookie` headers whose `Domain` does not domain-match the request host.
- **Timers & cancellation (`signal.ts`, `cancel-token.ts`):** `.unref()`'d `createDelayedSignal` and `timeoutCancelToken` timers; cleaned up loser subscriptions in `CancelToken.race` and `raceCancelTokens`.
- **Plugins (`cache.ts`, `retry.ts`, `timeout.ts`, `proxy.ts`, `metrics.ts`, `progress.ts`):** anchored `Cache-Control` `max-age`/`s-maxage` regexes and checked comma-separated `Vary: *` tokens; released unused `retry()` `template` body tees and matched `methods` case-insensitively; prevented unhandled rejections on losing `next()` promises in `timeout()`; fixed `*.example.com` dot-boundary matching in `proxy()` `bypass`; guarded `new URL()` and bounded map size in `metrics()` aggregation/histogram; clamped negative `Content-Length` in `progress()`.

## [1.6.1] - 2026-12-14

### Fixes (`advanced-client-fetch`)
- **Browser / Edge `.d.ts` compatibility:** replaced Node-only `BufferEncoding` in `StreamOptions` (`string`) and `Buffer` in `createHTTPSAgent` (`Uint8Array`, which `Buffer` extends) so consumers compiling without `@types/node` and `skipLibCheck: false` succeed cleanly.
- **Security middleware body registry:** `createSecurityGuards` (`blockedHeaders`), `createSSRFProtection` (`redirect: 'manual'`), `createRedirectSecurity`, `createSecurityMiddleware`, and `createComprehensiveSecurity` now use `cloneRequest()` when rewriting `Request` objects so `getRegisteredRequestBody()` / `getRequestSize()` and `maxRequestSize` guards continue working when `Content-Length` is absent.
- **Timeout classification:** `createAttemptSignal()` now aborts with an `Error` whose `name === 'TimeoutError'`, and `isRetryableError()` recognizes `AdvancedClientFetchAbortError` instances with `reason === 'timeout'` or `code === 'TIMEOUT_ERROR'`.
- **Package `exports`:** updated `.` and `./all` export maps to pair ESM with `.d.ts` and CommonJS `require` with `.d.cts`, and exported `./package.json`.

### Fixes (`advanced-client-fetch-axios-adapter@1.4.1`)
- Shipped `LICENSE` alongside `dist/` and `README.md` (as declared in `files`).
- Updated `exports` to pair `import` with `.d.ts`, `require` with `.d.cts`, and expose `./package.json`.

## [1.6.0] - 2026-12-13

### Breaking / behaviour changes (please read)
- **`dedupe()` no longer caches completed responses by default** and only deduplicates `GET`/`HEAD`/`OPTIONS`. Previously every method (including `POST`/`PUT`) was keyed by method+URL without the body and completed responses were replayed for 30 s, so repeated writes never reached the server. New defaults: `maxAge: 0` (in-flight sharing only), `methods: ['GET','HEAD','OPTIONS']`, `maxPending: 100`. `maxAge > 0` is opt-in and only applies to safe methods and 2xx responses. All presets now use these defaults (the Node production preset no longer sets `maxAge: 60000`).
- **`Client` typing:** every method is now typed as `Promise<ClientResponse<T>>` (`{ data, status, statusText, headers, request, config, meta }`), matching what was always returned at runtime. Code that used `(res as any).data` can use `res.data`; code that (incorrectly) typed `T` as the envelope must move the type to `data`.
- **Errors:** library errors (any `BaseError`) are passed through unchanged; other errors thrown by middleware are rethrown as-is instead of becoming `Error('Request failed: …')`; anything thrown by the *transport* becomes a `NetworkError` (original in `cause`). Errors are no longer re-classified by message text. SSRF/redirect/size/header/validator violations throw the new `SecurityError` (`type`, `url`); `rateLimit()` and the security rate limit throw `RateLimitError` (`retryAfter`, `limit`); `circuitBreaker()` throws `CircuitBreakerError`; invalid URLs/requests throw `ValidationError` instead of a raw `TypeError`. Messages are unchanged except the redirect limit (`SSRF protection: Maximum redirects (N) exceeded`).
- **Timeouts:** client timeouts abort with a `TimeoutError` reason and still surface as `AdvancedClientFetchAbortError` with `reason: 'timeout'`; `isTimeoutError()` now returns `true` for them. The message is now `Request timed out after Nms`.
- **`retry()`:** uses the core `calculateBackoffDelay` (full jitter instead of +10 %), and the default `retryOn` also retries timeout errors.
- **`cache()` / `cacheWithSWR()`:** requests with `Authorization` or `Cookie` headers are no longer cached unless `cacheAuthenticated: true`; `Vary: *` responses and `Cache-Control: no-cache` responses (even with `max-age`) are not stored.
- **`xsrf()`** no longer generates tokens or appends `Set-Cookie` to responses; it reads the token cookie (`document.cookie` in browsers, the request `Cookie` header elsewhere) and sets the header on same-origin unsafe requests. `domain`/`path`/`secure`/`sameSite`/`tokenGenerator`/`tokenValidator` are deprecated no-ops.
- **Axios adapter:** axios error codes (`ERR_BAD_REQUEST`, `ERR_BAD_RESPONSE`, `ERR_NETWORK`, `ECONNABORTED`, `ERR_CANCELED`; cancellations are named `CanceledError`); request interceptors run in reverse insertion order and response `onRejected` handlers can recover by returning a value (as in axios — return `Promise.reject(err)` to keep rejecting); `responseType: 'json'` (default) parses leniently and keeps non-JSON bodies as strings.
- **Browser preset** no longer sends a `User-Agent` header (it forced a CORS preflight on every cross-origin request).

### Fixes (`advanced-client-fetch`)
- `bodyAwareKeyGenerator` / `createKeyGenerator({ includeBody })` now really include the body (string, URLSearchParams and binary bodies registered by the client); stream/FormData/Blob or unregistered bodies get a unique key so they are never shared. `dedupeWithBody` uses it instead of `JSON.stringify(stream)`.
- `normalizeBody` passes `Uint8Array`/`Buffer`/`DataView`/`ArrayBuffer` through as binary (was `String(body)`); `ReadableStream` bodies set `duplex: 'half'`. `getRequestSize` uses `Content-Length` or the registered body instead of `JSON.stringify(stream)`.
- `Request` construction moved inside error handling (bad URLs reject with `ValidationError`).
- HTTP errors (`ClientError`/`ServerError`) now carry the parsed error body in `data` and keep `error.response` readable. `+json` content types are parsed as JSON.
- Previously ignored options are now wired: `onResponse`, `onError`, `maxContentLength`, `maxBodyLength`, `maxRedirects: 0`, `cookies` (client option), per-request `retry` / `cache` / `onUploadProgress` / `onDownloadProgress` / `xsrfCookieName` / `xsrfHeaderName` (exposed on `ctx.meta` for the plugins). Options with no possible effect on fetch (`proxy`, `httpAgent(s)`, `socketPath`, `family`, `lookup`, `beforeRedirect`, `decompress`, `transitional`, `env`, `formSerializer`, `maxRate`, `onRateLimit`) are marked `@deprecated` and documented as no-ops.
- **SSRF:** added `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `255.255.255.255`, `fec0::/10`, Teredo `2001::/32`, `2001:db8::/32`, `64:ff9b:1::/48`, `100::/64`; NAT64 `64:ff9b::/96` and 6to4 `2002::/16` addresses are decoded and their embedded IPv4 checked; exotic IPv4 notations passed directly to `isPrivateIP` are canonicalised.
- **SSRF:** new optional `resolveHost(hostname) => Promise<string[]>` in `SecurityOptions`; when set, every resolved address of the initial URL and each redirect hop must pass. Docs now state clearly that without it there is no DNS-rebinding protection.
- **SSRF:** browser `opaqueredirect` responses are rejected with a `SecurityError` explaining redirects cannot be validated in browsers; redirect response bodies are released before following.
- `createSafeClient` now implements the previously ignored `blockedHeaders` (stripped, reported), `maxRequestSize`/`maxBodySize`, `maxResponseSize` (Content-Length and streamed byte count), `customValidators` and `enableRateLimiting`/`rateLimitWindow`/`rateLimitMax` (per-host sliding window) via the new exported `createSecurityGuards`.
- `createRedirectSecurity` documented as what it is (strips spoofable headers; does not validate redirects). `createEnhancedSecurity` now forwards `onSecurityViolation` to its inner checks.
- Cookies: `Set-Cookie` is read with `headers.getSetCookie()` when available, with an `Expires`-aware fallback splitter (`splitSetCookieHeader`, `getSetCookies`); cookie values containing `=` are no longer truncated; `Domain` matching respects label boundaries (`evil-example.com` no longer receives `example.com` cookies); `Secure` cookies are not sent over `http:`; `Max-Age<=0`/past `Expires` delete cookies; malformed `%` escapes no longer throw; the middleware keeps `ctx.request` in sync.
- `hashKey`: `'md5'`/`'sha256'` are documented as legacy aliases of the non-cryptographic FNV-1a hash; new honest `'fnv'` value is the default (same output).
- Leaks: `sleep`/`waitForRetry` remove their abort listener; `combineSignals` uses `AbortSignal.any` when available and the new `combineSignalsWithCleanup` lets callers detach listeners (used by `timeout()`); `createAttemptSignal` returns a signal with `cleanup()`.
- Removed duplicate type declarations (`ProxyConfig`, `KeyGeneratorOptions`); `VERSION`/`DEFAULT_USER_AGENT` are injected from `package.json` at build time and used for all User-Agent strings.
- Removed ~3.5k lines of unreachable code (`storage.ts`, `stream-utils.ts`, `plugin-factory.ts`, `preset-factory.ts`, `performance.ts`, `build-utils.ts`, `signal-utils.ts`, `node-agent.ts`, `presets/edge.ts`, `presets/node.ts`); none of it was exported from any entry point.

### Fixes (plugins / presets, shipped in `advanced-client-fetch/all`)
- `retry()`: sends a fresh clone of the request on every attempt (so `retryAll()` can replay `POST` bodies); implements `retryAfterCap` (default `maxDelay`), `timeoutPerAttempt` and `totalTimeout`; honours per-request `retry: false | {...}`; cancels the bodies of discarded responses.
- `cacheWithSWR()`: background revalidation goes through the remaining middleware chain and the client transport (SSRF guards, auth, custom transports) instead of the global `fetch`. Removed the no-op `addCacheHeaders`. Per-request `cache: false` bypasses the caches; `Vary` headers produce per-variant entries.
- `rateLimit()`: new `algorithm: 'sliding-window'` option (default stays `'fixed-window'`); docs no longer claim a token bucket.
- `metrics()`: reports the real retry count and request/response sizes.
- `progress()`: wired to `RequestOptions.onUploadProgress`/`onDownloadProgress`, debounce state is per request, a final event is always emitted, and download progress works without `Content-Length`.
- `getDedupeStats()` is implemented (`MemoryDedupeStorage` tracks entries, pending requests and hits; pass the storage via `dedupe({ storage })`).
- `proxy()` / `httpAgents()` are documented and `@deprecated` as informational no-ops.

### Fixes (`advanced-client-fetch-axios-adapter`)
- `error.response.data` and `headers` are populated from the parsed error body.
- Request interceptor `onRejected` handlers are called; response `onRejected` handlers can recover.
- Per-request `baseURL`, `validateStatus` (including `null`), basic `auth`, `paramsSerializer` (function or `{ serialize }`), `maxContentLength`, `maxBodyLength`, `maxRedirects` are honoured; `defaults` are mutable and applied to every request (`headers.common` / per-method groups supported).
- The instance is callable (`api(config)`, `api(url, config)`); added `getUri`, `all`, `spread`.
- `VERSION` is read from the package version at build time.
- Removed unused modules (`transformers.ts`, `interceptors.ts`, `performance.ts`, `validation.ts`, `base-errors.ts`).

### Tooling & docs
- `lint` scripts now quote their glob: previously `eslint src/**/*.ts` was expanded by `sh` to `src/*/*.ts`, so only test files (which are ignored) were linted and no source file was ever checked. Fixed the `prefer-const` errors this uncovered; added a lint script to the axios adapter.
- `build:prod` scripts no longer depend on the missing `cross-env`.
- `scripts/publish.sh` publishes only the two real packages (`advanced-client-fetch` from the root and `advanced-client-fetch-axios-adapter`), with typecheck/lint/test/build and a `--dry-run` flag.
- README / GUIDE / API reference / MIGRATION / package READMEs: install instructions use `advanced-client-fetch` + `advanced-client-fetch/all` (the `@advanced-client-fetch/*` and `advanced-client-fetch-core` packages were never published); "SSRF-safe" wording made honest about DNS; rate-limit algorithm, dedupe semantics, presets options (no proxy/agent options) and `await cookieJar.get()` documented correctly; root README no longer puts `dedupe()`/`cache()` inside `createSafeClient`.

## 1.5.0 / @advanced-client-fetch/core 1.5.0 / @advanced-client-fetch/plugins 1.1.0 - 2026-12-07

### Security Fixes (`@advanced-client-fetch/core`)
- **FQDN & IPv6 Normalization (`normalizeHostname`):** Stripped trailing FQDN dots after unbracketing so `http://localhost./`, `http://127.0.0.1./`, and `http://evil.com./` cannot bypass `isLocalhost`, `isPrivateIP`, `blockedHosts`, or `allowedHosts`. Added normalization for full-form IPv4-mapped IPv6 (`0:0:0:0:0:ffff:...`) and IPv4-compatible IPv6 (`::127.0.0.1`, `::10.0.0.1`).
- **Expanded `isLocalhost` & `isPrivateIP`:** `isLocalhost` now matches all of `127.0.0.0/8`, `::1`, `::`, `0.0.0.0`, `localhost`, and `*.localhost`. `isPrivateIP` now also blocks IPv4 multicast (`224.0.0.0/4`), IPv4 reserved (`240.0.0.0/4`), and IPv6 multicast (`ff00::/8`).
- **`createEnhancedSecurity` Ordering & Isolation:** Fixed inverted middleware ordering so rate-limiting is enforced *before* executing `createComprehensiveSecurity` and network transport. Replaced `globalThis.__rateLimitStore` with an isolated per-middleware `Map` that prunes expired keys.
- **Default User-Agent:** Updated `createDefaultClient()` header to `advanced-client-fetch/1.5.0`.

### Plugin Fixes & Enhancements (`@advanced-client-fetch/plugins`)
- **`circuitBreaker`:** Moved storage to a per-middleware `Map` (with optional `storage` override), fixed failure persistence below `failureThreshold`, implemented real `window` sliding-window failure tracking (`failureTimestamps`), added `isFailure` (default `res.status >= 500`) and `halfOpenMaxAttempts` (default `1`), and fixed `'half-open'` transition behavior on success and failure.
- **`cacheWithSWR`:** Added `staleTtl` (default `ttl`) and `revalidate` options, stored entries for `ttl + staleTtl` so stale entries are actually retained for SWR, deduplicated concurrent background revalidations per `cacheKey`, and stamped refreshed entries with `'x-cache-timestamp'`.
- **`rateLimit`:** Moved storage to a per-middleware `Map` and added opportunistic pruning of expired entries above `maxEntries` (default `1000`).

## 1.4.0 / axios-adapter 1.3.0 - 2026-12-05

### Security & Features (`advanced-client-fetch`)
- **Redirect-Hop SSRF Protection (`createSSRFProtection`):** Enhanced `SecurityOptions` with `validateRedirects?: boolean` (default `true`) and `maxRedirects?: number` (default `5`). `createSSRFProtection` now forces `redirect: 'manual'`, resolves and validates every `301/302/303/307/308` redirect hop via `validateUrlForSSRF()` before issuing the hop request, strips `authorization`, `cookie`, and `proxy-authorization` headers on cross-origin redirects, enforces `maxRedirects` with `type: 'redirect'` violation events, and preserves HTTP method semantics (`303` → `GET`, `301`/`302` `POST` → `GET`, `307`/`308` preserve method & body).
- **SSRF-Safe Client Preset (`createSafeClient`):** Added `createSafeClient(options?: SafeClientOptions)` wrapping `createClient` with `createSSRFProtection({ validateRedirects: true, maxRedirects: 5, ...options })` enabled out of the box for AI Agent `fetch_url` tools, webhook dispatchers, and server-side fetchers.
- **Full Security Exports:** Exported `createSSRFProtection`, `createRedirectSecurity`, `createComprehensiveSecurity`, `createEnhancedSecurity`, `createSafeClient`, `SafeClientOptions`, and unified `SecurityOptions` across `@advanced-client-fetch/core`, `advanced-client-fetch`, and `advanced-client-fetch/all`.
- **Interactive Demo & Docs:** Added the Redirect-Chain SSRF Attack Simulator and Axios Adapter Compatibility Matrix to `demo/index.html`, repositioned root `README.md` for AI Agents & Webhooks, and expanded `docs/GUIDE.md`.
- **Default User-Agent:** Updated `createDefaultClient()` header to `advanced-client-fetch/1.4.0`.

### Updates (`advanced-client-fetch-axios-adapter`)
- Bumped package and adapter `VERSION` constant to `1.3.0` and added compatibility matrix documentation in `packages/axios-adapter/README.md`.

## 1.3.0 / axios-adapter 1.2.0 - 2026-12-05

### Security & Features (`advanced-client-fetch`)
- **SSRF IPv4-Mapped IPv6 Normalization Fix:** Fixed `normalizeHostname()` in `@advanced-client-fetch/core` so WHATWG URL hex-normalized IPv4-mapped IPv6 addresses (e.g. `http://[::ffff:127.0.0.1]/` → `[::ffff:7f00:1]` and `http://[::ffff:169.254.169.254]/` → `[::ffff:a9fe:a9fe]`) are decoded back to dotted IPv4 and blocked reliably.
- **Exported `isSafeUrl`:** Added `isSafeUrl` as a first-class exported SSRF validation guard alongside `validateUrlForSSRF`.
- **Default User-Agent:** Updated `createDefaultClient()` header to `advanced-client-fetch/1.3.0`.
- **Interactive Demo & Docs:** Added 5-scenario browser playground (`demo/index.html`) deployed to GitHub Pages, slimmed root & `axios-adapter` `README.md`s, and published unified `docs/GUIDE.md`.

### Updates (`advanced-client-fetch-axios-adapter`)
- Bumped package and adapter `VERSION` constant to `1.2.0` and updated homepage/repository links.

## 1.2.0 / axios-adapter 1.1.0 - 2026-12-05

### Fixes (`advanced-client-fetch`)
- **Build & Type Definitions:** Root `pnpm build` now builds both workspace packages and root `dist/` (`index.{js,cjs,d.ts}`, `all.{js,cjs,d.ts}`) with safe minification flags and `platform: 'neutral'`.
- **Core Client (`@advanced-client-fetch/core`):**
  - Forwarded `withCredentials` as `credentials: 'include'` on Fetch `Request`.
  - Awaited async request and response interceptors.
  - Preserved `AbortError` / `TimeoutError` in `defaultTransport` instead of wrapping as `NetworkError`, and passed real `Request` to `transformError` (eliminating `new Request('')` failures).
  - Synced `ctx.req`/`ctx.request` and `ctx.res`/`ctx.response` across middleware.
  - Handled `204`/`205`/`304` and empty JSON bodies gracefully.
- **SSRF & Security:** Fixed IPv6 bracket normalization, `::ffff:127.0.0.1` IPv4-mapped loopback, CGNAT/ULA checks, strict exact/subdomain `allowedHosts`/`blockedHosts` matching, and `allowPrivateIPs` / `allowedProtocols` enforcement.
- **Plugins (`@advanced-client-fetch/plugins`):**
  - `retry`: Retries retryable HTTP status responses (`408, 429, 500, 502, 503, 504`) in addition to network errors, honors `Retry-After`, updates `ctx.retryCount`, aborts retry sleep on `AbortSignal`, and never retries `AbortError`.
  - `cache`: Clones cached `Response` on hits (`Response.clone()`), uses Unicode-safe cache keys (no `btoa()` crash), and uses lazy `.unref()` cleanup intervals.
  - `dedupe`: Clones `Response` for every concurrent/cached caller and uses lazy `.unref()` cleanup intervals.
  - `timeout`: Clears timer in `finally`, honors custom `message`, and aborts underlying request signal on timeout.

### Fixes (`advanced-client-fetch-axios-adapter`)
- Fixed external dependency import to target published `advanced-client-fetch` instead of internal `@advanced-client-fetch/core`.
- Fixed `CancelToken.source()` to abort via real `AbortController`.
- Applied interceptor-modified `url` / `data`, `transformRequest` / `transformResponse`, and preserved HTTP status/response in `AxiosError`.
- Added real Vitest test suites across `core`, `plugins`, `presets`, and `axios-adapter`.
