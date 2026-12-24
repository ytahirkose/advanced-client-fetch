/**
 * Advanced plugins: retry (Retry-After aware), idempotency keys, circuit breaker, rate limit,
 * in-flight dedupe, SWR cache and metrics — all from `advanced-client-fetch/all`.
 *
 * Runs offline with `createMockTransport`.
 *
 *   node examples/advanced-plugins.js
 */
import {
  cacheWithSWR,
  circuitBreaker,
  createClient,
  createMockTransport,
  dedupe,
  idempotencyKey,
  isCircuitBreakerError,
  isHttpError,
  isRateLimitError,
  metrics,
  rateLimit,
  retry
} from "advanced-client-fetch/all";

let orderAttempts = 0;
const seenIdempotencyKeys = new Set();

const transport = createMockTransport([
  // Two 503s, then success: retry() replays the POST with the same Idempotency-Key
  {
    method: "POST",
    url: "/orders",
    reply: (req) => {
      seenIdempotencyKeys.add(req.headers.get("idempotency-key"));
      orderAttempts++;
      return orderAttempts < 3
        ? new Response(null, { status: 503, headers: { "retry-after": "0" } })
        : Response.json({ id: "ord_1" }, { status: 201 });
    }
  },
  { url: "/catalog", reply: { body: { items: ["a", "b"] }, delayMs: 50 } },
  { url: "/down", reply: { status: 500 } },
  { url: "/rate-limited", reply: { status: 429, headers: { "retry-after": "3600" } } }
]);

const client = createClient({
  baseURL: "https://shop.example.com",
  transport,
  plugins: [
    // Outermost first. Every retry attempt reuses the same Idempotency-Key.
    metrics({
      onMetrics: (m) =>
        console.log(
          `[metrics] ${m.method} ${m.url} -> ${m.status ?? m.error} (${m.retries} retries)`
        )
    }),
    idempotencyKey(), // POST / PATCH get one Idempotency-Key per logical request
    retry({
      retries: 3,
      minDelay: 10,
      methods: ["GET", "HEAD", "OPTIONS", "POST"], // POST is safe to retry thanks to the idempotency key
      retryAfterExceedsCap: "stop", // Retry-After longer than the cap: return the 429 instead of retrying early
      onRetry: ({ attempt, delay, response }) =>
        console.log(`  retry #${attempt} in ${delay}ms (status ${response?.status})`)
    }),
    circuitBreaker({
      failureThreshold: 3,
      window: 10_000,
      resetTimeout: 5_000,
      onStateChange: (key, state) => console.log(`  circuit ${key} -> ${state}`)
    }),
    // Default key since 1.9.0: the request origin (one budget per upstream host)
    rateLimit({ requests: 50, window: 1_000, algorithm: "sliding-window" }),
    dedupe(), // concurrent identical GETs share one transport call
    cacheWithSWR({ ttl: 30_000, staleTtl: 60_000 })
  ]
});

// 1. Retried POST with a stable idempotency key
const order = await client.post("/orders", { sku: "a", qty: 1 });
console.log(
  "order:",
  order.data,
  "| attempts:",
  orderAttempts,
  "| distinct keys:",
  seenIdempotencyKeys.size
);

// 2. Three concurrent GETs -> one transport call (dedupe), then served from cache
await Promise.all([client.get("/catalog"), client.get("/catalog"), client.get("/catalog")]);
const cached = await client.get("/catalog");
console.log("catalog cache hit:", cached.meta.cacheHit);

// 3. Retry-After: 3600 exceeds the cap -> the 429 comes back immediately
try {
  await client.get("/rate-limited");
} catch (error) {
  if (isHttpError(error)) console.log("429 returned without waiting an hour:", error.status);
  else throw error;
}

// 4. Failures open the circuit (one circuit per origin: the two 503s above count too);
//    later calls fail fast with CircuitBreakerError
for (let i = 0; i < 3; i++) {
  try {
    await client.get("/down", { retry: false });
  } catch (error) {
    if (isCircuitBreakerError(error)) console.log("circuit open, failing fast");
    else if (isRateLimitError(error)) console.log("client-side rate limit hit");
    else if (isHttpError(error)) console.log("upstream error", error.status);
    else throw error;
  }
}

console.log("transport calls:", transport.calls.length);
