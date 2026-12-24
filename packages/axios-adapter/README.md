# advanced-client-fetch-axios-adapter

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch-axios-adapter.svg)](https://www.npmjs.com/package/advanced-client-fetch-axios-adapter)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

Axios-compatible adapter powered by `advanced-client-fetch` (~5 KB gzipped) with interceptors, transforms, `CancelToken` (constructor and `source()`), `AxiosError` metadata, and optional SSRF/retry plugins across Node.js, Browsers, Edge, Deno, and Bun.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Core Package →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md)**

## Install

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

The adapter needs `advanced-client-fetch` ≥ 1.9.1 (peer range `^1.9.1` since adapter 1.6.1). It
calls no 1.9-only API, but its documented limits rely on the core: before core 1.9.0,
`maxContentLength` was not enforced for `responseType: 'stream'` responses and `data:` URLs (the
axios CVE-2025-58754 class), and 1.9.1 has the latest security fixes.

## Quick Start

```ts
import { createSSRFProtection } from 'advanced-client-fetch';
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  plugins: [createSSRFProtection({ validateRedirects: true })]
});

api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: 'Bearer token' };
  return config;
});

const { data } = await api.get('/users');
const created = await api.post('/users', { name: 'Ada Lovelace' });

// axios-style cancellation (constructor form or CancelToken.source())
let cancel!: (message?: string) => void;
const pending = api.get('/slow', { cancelToken: new api.CancelToken((c: typeof cancel) => (cancel = c)) });
cancel('user navigated away'); // pending rejects; api.isCancel(error) === true
```

Testing without a network: pass `transport: createMockTransport([...])` from `advanced-client-fetch`.

## Compatibility Matrix

| Feature | Support | Notes |
|---------|---------|-------|
| `.get / .post / .put / .patch / .delete / .head / .options / .request` | Supported | Plus callable instance `api(config)` / `api(url, config)` and `.create(defaults)`; a child starts from the parent's *current* `defaults`, including changes made after the parent was created (axios behaviour) |
| `defaults` | Supported | Mutable; applied on every request. `defaults.headers.common` and per-method groups (`get`, `post`, ...) exist up front, so `api.defaults.headers.common['X-App'] = 'web'` works |
| `.interceptors.request` / `.interceptors.response` | Supported | Axios ordering: request interceptors run in **reverse** insertion order, response interceptors in insertion order; `onRejected` handlers are called and can recover by returning a value; `runWhen` is honoured |
| `baseURL`, `params`, `paramsSerializer`, `validateStatus`, `auth` (basic), `timeout` | Supported | Per request and via `defaults` |
| `allowAbsoluteUrls` (axios ≥ 1.8) | Supported | `false` keeps every `url` below `baseURL` (use it when `url` can come from user input); protocol-relative `//evil.example/x` becomes a path below `baseURL`, and `../` / encoded dot segments that would escape it reject with `ERR_INVALID_URL` (1.6.0) |
| `fetchOptions` / `transport` (core options) | Supported | e.g. `fetchOptions: { dispatcher: new ProxyAgent(...) }` for proxies or `createSafeLookup()` DNS pinning |
| `transformRequest` / `transformResponse` | Supported | One function or a list, called with `(data, headers)` / `(data, headers, status)` and the config as `this`. Unlike axios, `transformResponse` receives the parsed body and `defaults.transformRequest` / `transformResponse` start empty |
| `responseType` | Supported | `json` (lenient: non-JSON bodies stay strings), `text`, `blob`, `arraybuffer`, `stream` |
| `new CancelToken(executor)` / `CancelToken.source()` / `AbortSignal` / `.isCancel()` | Supported | Backed by native `AbortController`; tokens expose `reason`, `promise`, `throwIfRequested()` and `signal`; `signal` and `cancelToken` can be combined, and tokens of axios itself work too (since 1.6.0 `source().token` is a token, not a bare `AbortSignal`: pass `token.signal` to native fetch) |
| Response `headers` | Supported | Plain lower-cased object, `set-cookie` as an array (1.7.0), plus case-insensitive `get()` / `has()` / `set()` / `delete()` / `getSetCookie()` (non-enumerable, so keys and JSON are unchanged). The config headers in interceptors and `transformRequest` have the same methods |
| `AxiosError` / `.isAxiosError()` | Supported | Axios codes `ERR_BAD_REQUEST`, `ERR_BAD_RESPONSE`, `ERR_NETWORK`, `ECONNABORTED`, `ERR_CANCELED`, `ERR_INVALID_URL`; `error.response.data` / `headers` / `error.request` populated. Differences from axios: network failures are `ERR_NETWORK` (axios on Node: `ECONNREFUSED`, ...; the original error is `error.cause`), and the error classes have their own names (`AxiosHttpError`, ...) |
| `maxContentLength` / `maxBodyLength` / `maxRedirects: 0` / `withCredentials` / `timeoutErrorMessage` | Supported | Other `maxRedirects` values have no effect (fetch follows up to 20 redirects); use `createSSRFProtection({ maxRedirects })` in `plugins` for a limit |
| `onUploadProgress` / `onDownloadProgress` | With plugin | Add `progress()` from `advanced-client-fetch/all` to `plugins`; events have `loaded`, `total`, `progress` and `bytes` |
| Request `data` | Supported | Objects are sent as JSON, or as a form with `Content-Type: application/x-www-form-urlencoded` (1.6.2) or `multipart/form-data` (1.7.0). Differences from axios: `params` arrays are sent as `ids=1&ids=2` (axios: `ids[]=1`) and `params` objects as JSON (axios: `f[a]=1`), see `paramsSerializer`; a string body without `Content-Type` is sent as `text/plain`; `GET` / `HEAD` with `data` rejects (fetch does not allow it); a `204` has `data: undefined` |
| `proxy`, `httpAgent`, `httpsAgent`, `socketPath`, `decompress`, `maxRate`, `xsrf*`, `adapter` | Not supported | Accepted for typing only (`@deprecated`); use `fetchOptions.dispatcher`, a custom `transport` or plugins |
| `plugins` (`createSSRFProtection`, `retry`, `cache`) | Built-in | Compose any `advanced-client-fetch` plugin directly |

`VERSION` is taken from this package's `package.json` at build time.

## Documentation & Links

- **[Full Guide & Migration Examples →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Compatibility Matrix & Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
