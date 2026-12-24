# advanced-client-fetch-axios-adapter

Axios-compatible adapter built on `advanced-client-fetch` (~5 KB gzipped) with interceptors, transforms, `CancelToken`, `AxiosError` codes, and access to core SSRF/retry plugins.

[![npm](https://img.shields.io/npm/v/advanced-client-fetch-axios-adapter.svg)](https://www.npmjs.com/package/advanced-client-fetch-axios-adapter)
[![CI](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml)
[![Demo](https://img.shields.io/badge/demo-live-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

[Demo](https://ytahirkose.github.io/advanced-client-fetch/) · [Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) · [Core Package](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md) · [Security](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/SECURITY.md)

## Install

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

Requires `advanced-client-fetch` `^1.9.1` (for stream `maxContentLength` enforcement and security fixes).

## Quick Start

```ts
import { createSSRFProtection } from 'advanced-client-fetch';
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  allowAbsoluteUrls: false,
  plugins: [createSSRFProtection({ validateRedirects: true })],
});

api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: 'Bearer token' };
  return config;
});

const { data } = await api.get('/users');
```

Use `transport: createMockTransport([...])` from `advanced-client-fetch` for offline tests.

## Compatibility Summary

| Area | Status | Notes |
| --- | --- | --- |
| Methods & instances | Supported | `.get`/`.post`/`.put`/`.patch`/`.delete`/`.head`/`.options`/`.request`, callable `api(config)`, `.create(defaults)` |
| Interceptors & defaults | Supported | Reverse request / forward response order, mutable `defaults.headers`, `runWhen` |
| Cancellation & errors | Supported | `CancelToken`, `AbortSignal`, `.isCancel()`, `AxiosError` codes |
| Response types & limits | Supported | `json`, `text`, `blob`, `arraybuffer`, `stream`, `maxContentLength`, `maxBodyLength` |
| URL & body handling | Supported | `baseURL`, `allowAbsoluteUrls`, `paramsSerializer`, `transformRequest`/`transformResponse` |
| Node-only Axios options | Not supported | `proxy`, `httpAgent`, `httpsAgent`, `socketPath`, `decompress`, `xsrf*` (use `fetchOptions.dispatcher` or plugins) |

Key differences from Axios: `transformResponse` receives the already-parsed body, `params` arrays serialize as `ids=1&ids=2`, and network failures report `ERR_NETWORK` with the original error in `error.cause`. See the [Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) for the full matrix.

## Docs

- [Full Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) · [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md) · [SECURITY.md](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/SECURITY.md)

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
