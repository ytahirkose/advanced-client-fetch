# @advanced-client-fetch/core (internal workspace package)

This workspace package is an **internal build input** and is **not published to npm**.
Its code ships inside the public [`advanced-client-fetch`](../../README.md) package:

```bash
npm install advanced-client-fetch
```

```ts
import { /* createClient, createSafeClient, SSRF/security helpers, errors, cookies, utilities */ } from 'advanced-client-fetch';
```

Contents: createClient, createSafeClient, SSRF/security helpers, errors, cookies, utilities.

## Behaviour notes

- Every client method resolves to a `ClientResponse<T>` envelope (`{ data, status, statusText,
  headers, request, config, meta }`).
- Library errors are typed (`ClientError`, `ServerError`, `NetworkError`, `SecurityError`,
  `ValidationError`, `RateLimitError`, `CircuitBreakerError`, abort/timeout errors) and are passed
  through unchanged. HTTP errors carry the parsed error body in `error.data`.
- SSRF checks cover IP literals only unless `resolveHost` is supplied (no DNS-rebinding protection
  without it).
- `CookieJar` methods are async: `await jar.get(url)`.

See the [Guide](../../docs/GUIDE.md) and [API reference](../../docs/api.md) for full documentation.
