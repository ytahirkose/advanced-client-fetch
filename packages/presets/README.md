# @advanced-client-fetch/presets (internal workspace package)

This workspace package is an **internal build input** and is **not published to npm**.
Its code ships inside the public [`advanced-client-fetch`](../../README.md) package:

```bash
npm install advanced-client-fetch
```

```ts
import { /* createNodeClient, createEdgeClient, createBrowserClient, createDenoClient, createBunClient and variants */ } from 'advanced-client-fetch/all';
```

Contents: createNodeClient, createEdgeClient, createBrowserClient, createDenoClient, createBunClient and variants.

## Behaviour notes

- Default `dedupe` only shares in-flight `GET`/`HEAD`/`OPTIONS` requests; `POST`/`PUT` responses are
  never replayed.
- Presets accept `retry`, `timeout`, `cache` (Node), `rateLimit`, `circuitBreaker`, `dedupe`,
  `metrics`, `middleware` and any `ClientOptions` (including `cookies`). There are no `proxy` /
  agent options — use a custom `transport`.
- The browser preset sends no `User-Agent` header (non-safelisted headers force CORS preflights);
  server-side presets send `advanced-client-fetch-<runtime>/<version>`.

See the [Guide](../../docs/GUIDE.md) and [API reference](../../docs/api.md) for full documentation.
