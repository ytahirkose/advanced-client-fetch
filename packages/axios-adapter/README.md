# advanced-client-fetch-axios-adapter

The axios API on top of [`advanced-client-fetch`](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md). Use it to keep existing axios code while sending requests through `fetch`, or to add the SSRF checks and plugins of that client.

[![npm](https://img.shields.io/npm/v/advanced-client-fetch-axios-adapter.svg)](https://www.npmjs.com/package/advanced-client-fetch-axios-adapter)
[![CI](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/advanced-client-fetch/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

## Install

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

It needs `advanced-client-fetch` 1.9.1 or later. Both together are about 15 KB gzipped.

## Use

```ts
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  baseURL: 'https://api.example.com',
  timeout: 5000
});

api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: 'Bearer token' };
  return config;
});

const { data } = await api.get('/users', { params: { page: 2 } });
```

To request URLs you do not control, add the SSRF check:

```ts
import { createNodeDnsResolver, createSSRFProtection } from 'advanced-client-fetch';
import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';

const api = createAxiosAdapter({
  plugins: [createSSRFProtection({ resolveHost: createNodeDnsResolver() })]
});
```

If only the path comes from outside, `allowAbsoluteUrls: false` keeps every request below `baseURL`.

## What works

- `request`, `get`, `post`, `put`, `patch`, `delete`, `head`, `options`, `getUri`, calling the instance itself, and `create()`
- `defaults`, interceptors (same order as axios, `runWhen` included), `transformRequest`, `transformResponse`
- `params`, `paramsSerializer`, `auth`, `validateStatus`, `maxContentLength`, `maxBodyLength`
- `signal`, `CancelToken`, `isCancel`, `isAxiosError` and the axios error codes
- `responseType`: `json`, `text`, `blob`, `arraybuffer`, `stream`
- `onUploadProgress` and `onDownloadProgress` with the `progress()` plugin

The test suite runs the same calls with axios and with the adapter and compares the results.

## Differences from axios

- Arrays in `params` are sent as `ids=1&ids=2` (axios: `ids[]=1&ids[]=2`) and nested objects as JSON. Pass `paramsSerializer` if your server expects something else.
- `transformResponse` gets the parsed body, not the text.
- `responseType: 'stream'` gives a web `ReadableStream`, also on Node.js.
- A failed connection is always `ERR_NETWORK`. Follow `error.cause` to find the original error, such as `ECONNREFUSED`.
- `maxRedirects` only knows `0` (do not follow). Other limits come from `fetch`, or from `createSSRFProtection({ maxRedirects })`.
- A `GET` request cannot have a body, because `fetch` does not allow it.
- Not available: `postForm`, `putForm`, `patchForm`, `query`, `beforeRedirect`, `proxy`, `httpAgent`, `httpsAgent`, `socketPath`, `decompress` and the `xsrf*` options. For a proxy pass `fetchOptions: { dispatcher }`; for XSRF use the `xsrf()` plugin.

For tests, pass `transport: createMockTransport([...])` from `advanced-client-fetch`.

## Links

[Guide](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md) · [Security](https://github.com/ytahirkose/advanced-client-fetch/blob/main/packages/axios-adapter/SECURITY.md) · [Changelog](https://github.com/ytahirkose/advanced-client-fetch/blob/main/CHANGELOG.md)

MIT © [Yaşar Tahir Köse](https://github.com/ytahirkose)
