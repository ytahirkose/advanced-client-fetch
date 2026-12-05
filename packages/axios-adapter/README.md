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
| `.get / .post / .put / .patch / .delete / .head / .options / .request` | Supported | Full HTTP methods + `.create(defaults)` isolated child instances |
| `.interceptors.request` / `.interceptors.response` | Supported | Async `.use()`, `.eject()`, `.clear()` + URL/data mutations |
| `transformRequest` / `transformResponse` / `params` | Supported | Custom request/response transform pipelines |
| `CancelToken.source()` / `AbortSignal` / `.isCancel()` | Supported | Backed by native `AbortController` |
| `AxiosError` / `.isAxiosError()` | Supported | Preserves HTTP `status`, `response`, and error codes |
| `plugins` (`createSSRFProtection`, `retry`, `cache`) | Built-in | Compose any `advanced-client-fetch` plugin directly |

## Documentation & Links

- **[Full Guide & Migration Examples →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Compatibility Matrix & Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
