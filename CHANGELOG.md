# Changelog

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
