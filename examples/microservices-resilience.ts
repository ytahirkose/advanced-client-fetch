/**
 * Microservice resilience on Node.js with the `createNodeClient` preset.
 *
 * - preset options (`retry`, `timeout`, `cache`, `circuitBreaker`, `rateLimit`, `dedupe`, `metrics`)
 *   take `true` or plugin options; your own `plugins` are kept and run after the preset middleware
 * - the Node.js preset caches only responses with explicit freshness headers since 1.9.0
 *   (`cache: { requireCacheHeaders: false }` restores "cache every 200 GET")
 * - `idempotencyKey()` makes retried POSTs safe for APIs that support the header (every retry of
 *   a call reuses its key, see the payment client)
 * - connection pooling / proxies: pass an undici dispatcher through `fetchOptions`
 *
 * Runs offline with `createMockTransport`.
 */
import type { Metrics } from "advanced-client-fetch";
import { createMockTransport, isCircuitBreakerError, isHttpError } from "advanced-client-fetch";
import { createNodeClient, idempotencyKey } from "advanced-client-fetch/all";

const transport = createMockTransport([
  // Cacheable: explicit max-age
  {
    url: "https://users.internal/users/1",
    reply: { headers: { "cache-control": "max-age=60" }, body: { id: 1, name: "Ada" } }
  },
  // Not cached by the Node preset: no freshness headers
  { url: "https://users.internal/users/me", reply: { body: { id: 1, name: "Ada (live)" } } },
  // Flaky payment service: two 503s, then success
  { method: "POST", url: "https://payments.internal/charges", reply: { status: 503 }, times: 2 },
  {
    method: "POST",
    url: "https://payments.internal/charges",
    reply: (req) =>
      Response.json(
        { id: "ch_1", idempotencyKey: req.headers.get("idempotency-key") },
        { status: 201 }
      )
  },
  // Broken inventory service
  { url: /^https:\/\/inventory\.internal\//, reply: { status: 500, body: { error: "db down" } } }
]);

const telemetry: Metrics[] = [];

const userService = createNodeClient({
  baseURL: "https://users.internal",
  transport,
  retry: { retries: 2, minDelay: 20 },
  timeout: 2_000,
  cache: { ttl: 30_000 }, // requireCacheHeaders: true is the Node preset default
  dedupe: true,
  metrics: { onMetrics: (m) => telemetry.push(m) }
  // fetchOptions: { dispatcher: new Agent({ connections: 100 }) }  // undici pool / ProxyAgent
});

const paymentService = createNodeClient({
  baseURL: "https://payments.internal",
  transport,
  cache: false,
  // Caller plugins run inside the preset's retry; idempotencyKey() still reuses one key per call.
  retry: { retries: 3, minDelay: 20, methods: ["POST"] },
  plugins: [idempotencyKey()]
});

const inventoryService = createNodeClient({
  baseURL: "https://inventory.internal",
  transport,
  retry: false,
  circuitBreaker: { failureThreshold: 2, window: 10_000, resetTimeout: 5_000 }
});

// 1. Cache: max-age response is reused, the uncacheable one is fetched every time
await userService.get("/users/1");
const cached = await userService.get("/users/1");
await userService.get("/users/me");
const live = await userService.get("/users/me");
console.log(
  "users/1 cache hit:",
  cached.meta.cacheHit,
  "| users/me cache hit:",
  live.meta.cacheHit ?? false
);

// 2. Retried POST keeps one Idempotency-Key
const charge = await paymentService.post<{ id: string; idempotencyKey: string }>("/charges", {
  amount: 1000
});
const keys = new Set(
  transport.calls
    .filter((r) => r.url.endsWith("/charges"))
    .map((r) => r.headers.get("idempotency-key"))
);
console.log(
  "charge:",
  charge.data.id,
  "| attempts:",
  keys.size === 1 ? "all with the same key" : "different keys!"
);

// 3. Circuit breaker: after 2 failures the inventory service fails fast
for (let i = 0; i < 4; i++) {
  try {
    await inventoryService.get("/stock/42");
  } catch (error) {
    if (isCircuitBreakerError(error)) console.log(`call ${i + 1}: circuit open (fail fast)`);
    else if (isHttpError(error)) console.log(`call ${i + 1}: upstream ${error.status}`, error.data);
    else throw error;
  }
}

console.log(
  "user-service metrics:",
  telemetry.map((m) => `${m.method} ${m.url} ${m.status} ${m.duration?.toFixed(1)}ms`)
);
