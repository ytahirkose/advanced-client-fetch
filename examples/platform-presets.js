/**
 * Runtime presets (all exported from `advanced-client-fetch/all`).
 *
 * Every preset accepts the usual client options plus `retry`, `timeout`, `dedupe`, `metrics`
 * (`true`, `false` or plugin options); the Node.js preset also accepts `cache`, `rateLimit` and
 * `circuitBreaker`. Your own `plugins` are kept and run after the preset middleware.
 *
 * Runs offline with `createMockTransport`.
 *
 *   node examples/platform-presets.js
 */
import { createMockTransport } from "advanced-client-fetch";
import {
  createBrowserClient,
  createBunClient,
  createDenoClient,
  createEdgeClient,
  createNodeClient,
  timeout
} from "advanced-client-fetch/all";

const transport = createMockTransport([
  { url: /\/ping$/, reply: { headers: { "cache-control": "max-age=30" }, body: { ok: true } } }
]);

// Node.js: retry, timeout, dedupe and (since 1.9.0) caching of responses with freshness headers only
const nodeClient = createNodeClient({
  baseURL: "https://api.example.com",
  transport,
  retry: { retries: 3 },
  cache: { ttl: 60_000 } // `requireCacheHeaders: false` caches every 200 GET for `ttl`
  // fetchOptions: { dispatcher: new ProxyAgent('http://proxy:8080') }  // undici proxy / pool
});

// Edge runtimes (Cloudflare Workers, Vercel Edge, Netlify Edge)
const edgeClient = createEdgeClient({
  baseURL: "https://api.example.com",
  transport,
  timeout: 5_000
});

// Browsers: no User-Agent header (it would force CORS preflights); cookies via withCredentials
const browserClient = createBrowserClient({
  baseURL: "https://api.example.com",
  transport,
  withCredentials: true
});

// Deno and Bun
const denoClient = createDenoClient({ baseURL: "https://api.example.com", transport });
const bunClient = createBunClient({
  baseURL: "https://api.example.com",
  transport,
  plugins: [timeout({ timeout: 1_000, message: "Bun upstream timed out" })] // custom plugins are kept
});

for (const [name, client] of Object.entries({
  nodeClient,
  edgeClient,
  browserClient,
  denoClient,
  bunClient
})) {
  const res = await client.get("/ping");
  console.log(name.padEnd(13), res.status, res.data);
}

const again = await nodeClient.get("/ping");
console.log("node cache hit (max-age=30):", again.meta.cacheHit);
