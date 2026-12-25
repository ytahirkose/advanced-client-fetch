# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.11.x (latest 1.11.0) | Yes |
| 1.10.x  | Security fixes only |
| < 1.10.0 | No       |

`advanced-client-fetch-axios-adapter`: 1.8.x supported, 1.7.x security fixes only.

## Reporting a Vulnerability

Please report vulnerabilities privately, through [GitHub](https://github.com/ytahirkose/advanced-client-fetch/security/advisories/new) or by email to ytahirkose@gmail.com. Do not open a public issue.

Tell us which version is affected, how to reproduce it and what an attacker could do. This project has one maintainer. Expect a first answer within a week.

## What the package protects against

`createSafeClient`, `createSSRFProtection` and `createSafeFetchTool` keep a URL chosen by someone else from reaching your internal network:

- Only `http:` and `https:` URLs are requested (`allowedProtocols`).
- Loopback, private, link-local and cloud metadata addresses are blocked, as are carrier-grade NAT, documentation, multicast and reserved ranges and the Azure platform address `168.63.129.16`. This covers other notations of an IPv4 address (`0177.0.0.1`, `0x7f000001`, `2130706433`) and IPv4 addresses inside IPv6 (IPv4-mapped, IPv4-compatible, IPv4-translated, NAT64 `64:ff9b::/96`, 6to4).
- Every redirect is checked before it is followed, up to `maxRedirects`. If it leaves the origin, credential headers are removed: `Authorization`, `Cookie`, `Proxy-Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Goog-Api-Key`, `X-CSRF-Token`, `X-XSRF-Token`, `Private-Token`, `X-Amz-Security-Token` and the names in `sensitiveHeaders`.
- With `resolveHost`, every address a host name resolves to is checked, and a DNS error blocks the request. `createSafeFetchTool` does this by default on Node.js, Bun and Deno.
- `createSafeLookup()` checks the address the socket connects to (Node.js).

Other protections:

- `allowAbsoluteUrls: false` keeps every request below `baseURL`, so default credentials cannot be sent to another host or another part of the API.
- `maxResponseSize`, `maxContentLength` and the fetch tool's `maxBytes` count decompressed bytes while they arrive. SSE and NDJSON have a limit per event or line (1 MiB by default).
- `cache()` skips requests with credentials unless you set `cacheAuthenticated`, and never stores responses with `Set-Cookie`. `dedupe()` never merges requests with different credentials.
- The cookie jar follows RFC 6265 and the cookie prefix rules, and has a size limit.
- Header, HTML and stream parsing take linear time.

## What it does not protect against

- `createClient` has no SSRF checks.
- `createSafeClient` without `resolveHost` only checks IP addresses in the URL. A public name that points to a private address is **not** blocked.
- With `resolveHost` alone, a hostile DNS server can still give `fetch` another answer after the check (DNS rebinding). Use `createSafeLookup()` as well. It does not run for URLs with an IP address, so keep `createSafeClient` in front.
- Behind an HTTP proxy only the proxy's address is checked when connecting.
- A plugin inside `createSafeClient` that builds a new request must keep `redirect: 'manual'` (`new Request(ctx.req, ...)` does), and a `dispatcher` must not follow redirects itself. Otherwise redirects are not checked.
- An address in your network that is public, or that is reached through a NAT64 prefix of your own, looks like any other public address. Use `allowedHosts` if you can list the hosts.
- `maxRequestSize` and `maxBodyLength` cannot measure streams and `FormData`.
- Text returned by the fetch tool is untrusted. It may contain prompt injection.
- Browsers hide redirect targets, so use the safe client on a server.
- The built-in public suffix list is small. Pass `isPublicSuffix` if you store cookies for hosts of different owners.
- The default hash of `hashKey()` is not cryptographic. Do not use it for security decisions.
- `xsrf()` only sends a token. Your server has to issue and check it.

## Node.js versions

CI tests Node.js 22, 24 and 26 and runs a smoke test on 18 and 20. Node.js 18 and 20 no longer get fixes, and the `fetch` they contain has known vulnerabilities (CVE-2026-6733, for example). Use 22 or newer.

## Releases

Releases are built by [`release.yml`](https://github.com/ytahirkose/advanced-client-fetch/blob/main/.github/workflows/release.yml) and published with npm trusted publishing. They carry provenance, which `npm audit signatures` checks. A version published by hand with `scripts/publish.sh` has none. The workflow actions are pinned to commit SHAs, and new dependency versions are taken only after seven days. The packages have no runtime dependencies, no install scripts and no telemetry.
