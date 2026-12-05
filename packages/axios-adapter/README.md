# advanced-client-fetch-axios-adapter

[![npm version](https://img.shields.io/npm/v/advanced-client-fetch-axios-adapter.svg)](https://www.npmjs.com/package/advanced-client-fetch-axios-adapter)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://ytahirkose.github.io/advanced-client-fetch/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/ytahirkose/advanced-client-fetch/blob/main/LICENSE)

Drop-in Axios-compatible adapter powered by `advanced-client-fetch` (~3 KB gzipped), supporting interceptors, transforms, `CancelToken`, and `AxiosError` metadata across Node.js, Browsers, Edge, Deno, and Bun.

**[Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)** · **[Full Guide →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)** · **[Core Package →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/README.md)**

## Install

```bash
npm install advanced-client-fetch advanced-client-fetch-axios-adapter
```

## Quick Start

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

const { data } = await api.get('/users');
const created = await api.post('/users', { name: 'Ada Lovelace' });
```

## API Summary

| Member | Description |
|--------|-------------|
| `createAxiosAdapter(opts?)` | Creates an Axios-compatible client (`createAdapter`, `createAxiosInstance`) |
| `.get / .post / .put / .patch / .delete / .head / .options / .request` | Standard Axios HTTP methods |
| `.interceptors.request` / `.interceptors.response` | Async `.use()`, `.eject()`, and `.clear()` interceptor managers |
| `.create(config?)` | Creates an isolated child instance inheriting defaults |
| `.CancelToken.source()` / `.isCancel` / `.isAxiosError` | Real `AbortController`-backed cancellation & Axios error guards |

## Documentation & Links

- **[Full Guide & Migration Examples →](https://github.com/ytahirkose/advanced-client-fetch/blob/main/docs/GUIDE.md)**
- **[Interactive Live Demo →](https://ytahirkose.github.io/advanced-client-fetch/)**
- **[Report Issues →](https://github.com/ytahirkose/advanced-client-fetch/issues)**

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
