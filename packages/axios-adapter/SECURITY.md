# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.7.x   | Yes       |
| 1.6.x   | Security fixes only |
| < 1.6.0 | No        |

The adapter runs on `advanced-client-fetch` (peer dependency); its policy (1.10.x supported, 1.9.x security fixes only; the adapter's peer range requires 1.9.1 or later since 1.6.1) applies to everything below. Adapter-specific: with `allowAbsoluteUrls: false`, `//host/...` is treated as a path below `baseURL` (`//users` → `<baseURL>/users`) and `../` / encoded dot segments reject with `ERR_INVALID_URL`.

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately through GitHub: **[Report a vulnerability](https://github.com/ytahirkose/advanced-client-fetch/security/advisories/new)** (private vulnerability reporting), or by email to **ytahirkose@gmail.com**. Do not open public GitHub issues for undisclosed vulnerabilities. We aim to acknowledge reports within 5 working days.

Include:
- Affected version (`advanced-client-fetch` or `advanced-client-fetch-axios-adapter`)
- Minimal reproduction snippet or URL/payload
- Expected vs actual behavior and impact

## Security Model & SSRF Threat Scope

`advanced-client-fetch` provides layered client-side guards via `createSafeClient`, `createSSRFProtection`, `createSecurityGuards`, `createNodeDnsResolver`, `createSafeLookup`, and `createSafeFetchTool`:

- **Protocol restriction:** only `http:` and `https:` are allowed by default (`allowedProtocols`).
- **IP literal blocking:** blocks RFC 1918 private, loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`), unspecified (`0.0.0.0/8`, `::`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), documentation/benchmark/discard/multicast/reserved ranges, trailing FQDN dots, exotic IPv4 forms (`0177.0.0.1`, `0x7f000001`, decimal integers), IPv4-mapped (`::ffff:0:0/96`), IPv4-compatible, IPv4-translated (`::ffff:0:0:0/96`), NAT64 (`64:ff9b::/96`), and 6to4 (`2002::/16`) addresses.
- **Per-hop redirect validation:** forces `redirect: 'manual'`, validates every `301/302/303/307/308` hop before issuing the next request, enforces `maxRedirects`, rejects opaque redirects in browsers, strips credential headers (`DEFAULT_SENSITIVE_HEADERS`: `Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `X-CSRF-Token`, `X-XSRF-Token`, `Private-Token`, `X-Amz-Security-Token`; `sensitiveHeaders` adds names, the defaults are always stripped) across cross-origin redirects, rejects redirect targets with `user:pass@` credentials, optionally blocks `https:` → `http:` downgrades (`blockHttpsDowngrade`), and never buffers a streamed upload for a 307/308 replay.
- **DNS checks:** `createSafeFetchTool` resolves hostnames and checks every address by default on Node.js / Bun / Deno (since 1.9.0; `resolveHost: false` opts out). For `createSafeClient`, without `resolveHost`, only IP literals are validated — a public hostname pointing to a private IP is **not** blocked. Supply `resolveHost: createNodeDnsResolver({ ttlMs: 0 })` in Node.js to validate every returned A/AAAA address (fails closed on empty/error/non-IP results). A TOCTOU window remains because `fetch()` resolves DNS again; on Node.js close it with `createSafeLookup()` (`fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }`), which validates the addresses the socket actually connects to and fails with `ESSRF` (surfaced as `SecurityError`). IP-literal URLs bypass `lookup`, so keep `createSafeClient` in front; behind an HTTP proxy only the proxy address is checked.
- **Address policy:** loopback/unspecified addresses are controlled by `allowLocalhost`, all other private/reserved ranges by `allowPrivateIPs` (`isDisallowedAddress`).
- **Credential confinement:** `allowAbsoluteUrls: false` (core client and axios adapter) keeps user-supplied URLs below `baseURL` — host and path (`//host` becomes a path below `baseURL`; `../` and encoded dot segments are rejected) — so default `Authorization` headers cannot be sent to another host or another part of the API. `dedupe()` keys include hashed credential headers, so concurrent requests of different users are never merged.
- **Bounded streaming & payload limits:** `parseSSEStream` and `parseNDJSONStream` enforce raw UTF-8 byte limits (`maxEventBytes` / `maxLineBytes`, default `1 MiB`) before decoding and optional `maxEvents` caps. `createSafeFetchTool` enforces `maxBytes` (default `2 MiB`), `timeoutMs` (default `15s`, a deadline covering headers and body), optional `allowedContentTypes`, linear-time HTML stripping, and `maxChars` truncation (default `20,000`); with `returnErrors: true` error messages never contain resolved IP addresses. `maxContentLength` is enforced while streamed responses are read.
- **Prototype pollution & credential isolation:** `deepMerge` ignores `__proto__`, `constructor`, and `prototype`; `cache()` / `cacheWithSWR()` skip requests carrying credentials (`Authorization`, `Cookie`, `X-API-Key` and the other `DEFAULT_SENSITIVE_HEADERS`, plus the client's `sensitiveHeaders`) by default and keep at most 50 MiB in memory; `dedupe()` keys hash every credential header; `createDomainCookieMiddleware` enforces label-boundary domain matching; `MemoryCookieJar` validates `Domain` and path segment boundaries per RFC 6265, rejects `Domain` attributes on public suffixes (small built-in list; plug in a full Public Suffix List with `isPublicSuffix`) and mismatched IP hosts, rejects control characters, is bounded (50 per domain, 3000 total, 4 KiB per cookie), refuses `Secure` cookies from `http:`, never lets an `http:` response overwrite or shadow a `Secure` cookie, and enforces `__Secure-` / `__Host-` prefixes case-insensitively (RFC 6265bis); caches (and `dedupe({ maxAge })`) never store `Set-Cookie` responses, and concurrent `GET`/`HEAD`/`OPTIONS` `dedupe()` callers never share one (since 1.9.2; unsafe methods deduplicated with `dedupeWithBody()` are never sent twice, so they still share); since 1.9.3 a response with `Vary` never goes to a `GET`/`HEAD`/`OPTIONS` caller with other values of the named headers, and `Range` / conditional requests are kept apart; `internHeaders()` never caches header values.

## Runtime & release integrity

- **Node.js:** `engines` is `>=18`. CI tests Node 22, 24 and 26 and smoke-tests the built package on Node 18 and 20. Node 18 and 20 are end-of-life (their bundled `undici` misses 2026 `fetch` security fixes such as CVE-2026-6733, keep-alive response queue poisoning, fixed in undici 6.26.0+ per the advisory / 6.27.0 per OSV); run a supported Node line (22, 24 or 26) or pass a patched `undici` `dispatcher` via `fetchOptions`.
- **Releases:** releases published via `release.yml` (GitHub Actions) use npm trusted publishing (OIDC) and carry provenance (`npm audit signatures` verifies them); versions published by hand with `scripts/publish.sh` have no provenance. Workflow actions are pinned to commit SHAs; dependencies are updated by Dependabot with a 7-day cooldown and pnpm `minimumReleaseAge`.

### Non-Goals

- The built-in public-suffix list is intentionally small; multi-tenant cookie handling should pass a full list via `new MemoryCookieJar({ isPublicSuffix })`.
- A `fetchOptions.dispatcher` that follows redirects itself (undici redirect interceptor) bypasses per-hop validation; do not combine it with `createSafeClient`.
- `hashKey()`: `'fnv'` (the default) is a fast, unkeyed, non-cryptographic cache-key hash and `'md5'` is broken; neither may be used for security decisions (`'sha256'` is real SHA-256 since 1.9.1, but unkeyed). The cache and dedupe plugins separate users by comparing credential headers exactly, with a keyed digest in the key.
- `createSafeClient` should be used server-side for untrusted URLs; browsers hide redirect targets (`opaqueredirect`).
- `xsrf()` does not generate CSRF tokens or modify responses; issuing the token cookie is the server's responsibility.
