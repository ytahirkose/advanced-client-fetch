# Changelog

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
