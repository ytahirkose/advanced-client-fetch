# advanced-client-fetch-axios-adapter

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch-axios-adapter.svg)](https://www.npmjs.com/package/advanced-client-fetch-axios-adapter)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://www.npmjs.com/package/advanced-client-fetch)
[![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

Drop-in Axios-compatible adapter powered by `advanced-client-fetch` (~3 KB gzipped) with interceptors, transforms, `CancelToken`, `AxiosError` metadata, and optional SSRF/retry plugins across Node.js, Browsers, Edge, Deno, and Bun.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Core Package →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md)**

## Install

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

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
```

## Compatibility Matrix

| Feature | Support | Notes |
|---------|---------|-------|
| `.get / .post / .put / .patch / .delete / .head / .options / .request` | Supported | Plus callable instance `api(config)` / `api(url, config)` and `.create(defaults)` |
| `defaults` | Supported | Mutable; applied on every request (`headers.common`, per-method header groups) |
| `.interceptors.request` / `.interceptors.response` | Supported | Axios ordering: request interceptors run in **reverse** insertion order, response interceptors in insertion order; `onRejected` handlers are called and can recover by returning a value |
| `baseURL`, `params`, `paramsSerializer`, `validateStatus`, `auth` (basic), `timeout` | Supported | Per request and via `defaults` |
| `allowAbsoluteUrls` (axios ≥ 1.8) | Supported | `false` keeps every `url` below `baseURL` (use it when `url` can come from user input) |
| `fetchOptions` / `transport` (core options) | Supported | e.g. `fetchOptions: { dispatcher: new ProxyAgent(...) }` for proxies or `createSafeLookup()` DNS pinning |
| `transformRequest` / `transformResponse` | Supported | `transformResponse` receives the parsed body |
| `responseType` | Supported | `json` (lenient: non-JSON bodies stay strings), `text`, `blob`, `arraybuffer`, `stream` |
| `CancelToken.source()` / `AbortSignal` / `.isCancel()` | Supported | Backed by native `AbortController` |
| `AxiosError` / `.isAxiosError()` | Supported | Axios codes `ERR_BAD_REQUEST`, `ERR_BAD_RESPONSE`, `ERR_NETWORK`, `ECONNABORTED`, `ERR_CANCELED`; `error.response.data` / `headers` populated |
| `maxContentLength` / `maxBodyLength` / `maxRedirects: 0` / `withCredentials` | Supported | Enforced by the core client |
| `onUploadProgress` / `onDownloadProgress` | With plugin | Add `progress()` from `advanced-client-fetch/all` to `plugins` |
| `proxy`, `httpAgent`, `httpsAgent`, `socketPath`, `decompress`, `maxRate`, `xsrf*`, `adapter` | Not supported | Accepted for typing only (`@deprecated`); use `fetchOptions.dispatcher`, a custom `transport` or plugins |
| `plugins` (`createSSRFProtection`, `retry`, `cache`) | Built-in | Compose any `advanced-client-fetch` plugin directly |

`VERSION` is taken from this package's `package.json` at build time.

## Documentation & Links

- **[Full Guide & Migration Examples →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Compatibility Matrix & Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
