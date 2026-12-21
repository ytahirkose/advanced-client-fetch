# @advanced-client-fetch/plugins (internal workspace package)

This workspace package is an **internal build input** and is **not published to npm**.
Its code ships inside the public [`advanced-client-fetch`](../../README.md) package:

```bash
npm install advanced-client-fetch
```

```ts
import { /* retry, timeout, cache/cacheWithSWR, dedupe, rateLimit, circuitBreaker, metrics, progress, xsrf */ } from 'advanced-client-fetch/all';
```

Contents: retry, timeout, cache/cacheWithSWR, dedupe, rateLimit, circuitBreaker, metrics, progress, xsrf.

## Behaviour notes

- `dedupe()` shares only **in-flight** `GET`/`HEAD`/`OPTIONS` requests by default; completed
  responses are reused only with an explicit `maxAge` (safe methods, 2xx only). The default key
  includes hashed credential / `Accept*` headers (`DEDUPE_KEY_HEADERS`).
- `retry()` clones the request for every attempt (so `retryAll()` can replay bodies), uses full
  jitter, and supports `retryAfterCap`, `timeoutPerAttempt` and `totalTimeout`.
- `cache()` skips requests with `Authorization`/`Cookie` (unless `cacheAuthenticated`), never stores
  `Vary: *`, never stores `206` / `Range` responses, and honours `RequestOptions.cache === false`.
  `cacheWithSWR` revalidates through the middleware chain/transport and honours `no-cache`,
  `max-age` and `Vary`.
- `rateLimit()` supports `algorithm: 'fixed-window' | 'sliding-window'` and rejects with
  `RateLimitError`; `circuitBreaker()` rejects with `CircuitBreakerError` (one circuit per origin by
  default, bounded storage, only the half-open probe closes the circuit).
- `xsrf()` only reads the token cookie and sets the header; `proxy()` / `httpAgents()` are deprecated
  no-ops that do not affect how requests are sent.

See the [Guide](../../docs/GUIDE.md) and [API reference](../../docs/api.md) for full documentation.
