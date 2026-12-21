# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.8.x   | Yes       |
| 1.7.x   | Security fixes only |
| < 1.6.0 | No        |

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately via email to **ytahirkose@gmail.com** (or through GitHub Security Advisories if enabled on the repository). Do not open public GitHub issues for undisclosed vulnerabilities.

Include:
- Affected version (`advanced-client-fetch` or `advanced-client-fetch-axios-adapter`)
- Minimal reproduction snippet or URL/payload
- Expected vs actual behavior and impact

## Security Model & SSRF Threat Scope

`advanced-client-fetch` provides layered client-side guards via `createSafeClient`, `createSSRFProtection`, `createSecurityGuards`, `createNodeDnsResolver`, `createSafeLookup`, and `createSafeFetchTool`:

- **Protocol restriction:** only `http:` and `https:` are allowed by default (`allowedProtocols`).
- **IP literal blocking:** blocks RFC 1918 private, loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`), unspecified (`0.0.0.0/8`, `::`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), documentation/benchmark/discard/multicast/reserved ranges, trailing FQDN dots, exotic IPv4 forms (`0177.0.0.1`, `0x7f000001`, decimal integers), IPv4-mapped (`::ffff:0:0/96`), IPv4-compatible, IPv4-translated (`::ffff:0:0:0/96`), NAT64 (`64:ff9b::/96`), and 6to4 (`2002::/16`) addresses.
- **Per-hop redirect validation:** forces `redirect: 'manual'`, validates every `301/302/303/307/308` hop before issuing the next request, enforces `maxRedirects`, rejects opaque redirects in browsers, and strips `Authorization`, `Cookie`, and `Proxy-Authorization` across cross-origin redirects.
- **DNS rebinding guidance:** without `resolveHost`, only IP literals are validated — a public hostname pointing to a private IP is **not** blocked. Supply `resolveHost: createNodeDnsResolver({ ttlMs: 0 })` in Node.js to validate every returned A/AAAA address (fails closed on empty/error/non-IP results). A TOCTOU window remains because `fetch()` resolves DNS again; on Node.js close it with `createSafeLookup()` (`fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }`), which validates the addresses the socket actually connects to and fails with `ESSRF` (surfaced as `SecurityError`). IP-literal URLs bypass `lookup`, so keep `createSafeClient` in front; behind an HTTP proxy only the proxy address is checked.
- **Address policy:** loopback/unspecified addresses are controlled by `allowLocalhost`, all other private/reserved ranges by `allowPrivateIPs` (`isDisallowedAddress`).
- **Credential confinement:** `allowAbsoluteUrls: false` (core client and axios adapter) keeps user-supplied paths below `baseURL`, so default `Authorization` headers cannot be sent to another host. `dedupe()` keys include hashed credential headers, so concurrent requests of different users are never merged.
- **Bounded streaming & payload limits:** `parseSSEStream` and `parseNDJSONStream` enforce raw UTF-8 byte limits (`maxEventBytes` / `maxLineBytes`, default `1 MiB`) before decoding and optional `maxEvents` caps. `createSafeFetchTool` enforces `maxBytes` (default `2 MiB`), `timeoutMs` (default `15s`, a deadline covering headers and body), linear-time HTML stripping, and `maxChars` truncation (default `20,000`).
- **Prototype pollution & credential isolation:** `deepMerge` ignores `__proto__`, `constructor`, and `prototype`; `cache()` skips authenticated requests by default; `createDomainCookieMiddleware` enforces label-boundary domain matching; `MemoryCookieJar` validates `Domain` and path segment boundaries per RFC 6265, refuses `Secure` cookies from `http:` and enforces `__Secure-` / `__Host-` prefixes; `internHeaders()` never caches header values.

### Non-Goals

- `hashKey()` (`'fnv'`, legacy aliases `'md5'`/`'sha256'`) is a fast non-cryptographic cache-key hash and must not be used for security decisions.
- `createSafeClient` should be used server-side for untrusted URLs; browsers hide redirect targets (`opaqueredirect`).
- `xsrf()` does not generate CSRF tokens or modify responses; issuing the token cookie is the server's responsibility.
