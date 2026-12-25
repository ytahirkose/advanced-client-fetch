# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.8.x   | Yes       |
| 1.7.x   | Security fixes only |
| < 1.7.0 | No        |

The adapter runs on `advanced-client-fetch` (1.11.x supported, 1.10.x security fixes only).

## Reporting a Vulnerability

Please report vulnerabilities privately, through [GitHub](https://github.com/ytahirkose/advanced-client-fetch/security/advisories/new) or by email to ytahirkose@gmail.com. Do not open a public issue.

Tell us which version is affected, how to reproduce it and what an attacker could do. You should get an answer within 5 working days.

## Security model

The adapter sends every request through `advanced-client-fetch`. Its [security policy](https://github.com/ytahirkose/advanced-client-fetch/blob/main/SECURITY.md) describes what the SSRF checks, size limits and plugins protect against and what they do not. For the adapter:

- There are no SSRF checks by default. Add `createSSRFProtection()` to `plugins` before you request URLs you do not control, with `resolveHost: createNodeDnsResolver()` so that host names are checked too.
- `allowAbsoluteUrls: false` keeps every URL below `baseURL`. `//host/path` becomes a path, and `../` or its encoded forms reject with `ERR_INVALID_URL`.
- Without `createSSRFProtection()`, `fetch` follows redirects. It removes `Authorization` and `Cookie` when a redirect leaves the origin, but not custom headers such as `X-API-Key`.
- Errors contain the request config, headers included, as in axios. Do not log them unfiltered.

Releases are published from GitHub Actions with npm provenance.
