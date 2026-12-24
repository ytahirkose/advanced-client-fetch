/**
 * Edge runtime API gateway (Cloudflare Workers, Vercel Edge Functions, Deno Deploy, Bun).
 *
 * - `createEdgeClient` preset: retry + in-flight dedupe + timeout tuned for edge runtimes
 * - incoming paths are untrusted: `allowAbsoluteUrls: false` keeps them below the upstream
 *   `baseURL` (`https://evil.test`, `//evil.test` and `../admin` cannot escape it)
 * - client-side rate limit per upstream origin, typed errors mapped to gateway responses
 *
 * The same `handle()` function works as a Workers `fetch` handler, a Vercel Edge route or a
 * `Deno.serve` / `Bun.serve` handler. The demo at the bottom runs it offline.
 */
import type { Transport } from "advanced-client-fetch";
import {
  createMockTransport,
  isCircuitBreakerError,
  isHttpError,
  isRateLimitError,
  isTimeoutError,
  isValidationError
} from "advanced-client-fetch";
import { circuitBreaker, createEdgeClient, rateLimit } from "advanced-client-fetch/all";

interface Env {
  UPSTREAM_URL: string;
  UPSTREAM_TOKEN: string;
}

export function createGateway(env: Env, transport?: Transport) {
  const upstream = createEdgeClient({
    baseURL: env.UPSTREAM_URL,
    headers: { authorization: `Bearer ${env.UPSTREAM_TOKEN}` },
    allowAbsoluteUrls: false, // the request path comes from the internet
    timeout: 3_000,
    retry: { retries: 2, minDelay: 50 },
    dedupe: true,
    plugins: [
      circuitBreaker({ failureThreshold: 5, window: 30_000, resetTimeout: 10_000 }),
      rateLimit({ requests: 100, window: 1_000 }) // one budget per upstream origin (default key)
    ],
    transport // only for tests / the offline demo
  });

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    const path = url.pathname.slice("/api/".length) + url.search;

    try {
      const res = await upstream.request({
        url: path,
        method: request.method as "GET",
        body:
          request.method === "GET" || request.method === "HEAD" ? undefined : await request.text(),
        headers: { "content-type": request.headers.get("content-type") ?? "application/json" },
        responseType: "text"
      });
      return new Response(res.data, {
        status: res.status,
        headers: {
          "content-type": res.headers["content-type"] ?? "application/json",
          "x-gateway": "acf"
        }
      });
    } catch (error) {
      if (isValidationError(error))
        return Response.json({ error: "invalid path" }, { status: 400 });
      if (isHttpError(error))
        return new Response(JSON.stringify(error.data), { status: error.status });
      if (isRateLimitError(error)) return Response.json({ error: "rate limited" }, { status: 429 });
      if (isCircuitBreakerError(error))
        return Response.json({ error: "upstream unavailable" }, { status: 503 });
      if (isTimeoutError(error))
        return Response.json({ error: "upstream timeout" }, { status: 504 });
      return Response.json({ error: "bad gateway" }, { status: 502 });
    }
  };
}

// Cloudflare Workers module syntax: `export default worker;`
export const worker = {
  fetch: (request: Request, env: Env) => createGateway(env)(request)
};

// Offline demo ---------------------------------------------------------------------------
async function demo() {
  const transport = createMockTransport([
    {
      method: "GET",
      url: "https://internal.example.com/v1/users/1",
      reply: { body: { id: 1, name: "Ada" } }
    },
    {
      method: "POST",
      url: "https://internal.example.com/v1/users",
      reply: { status: 201, body: { id: 2 } }
    },
    {
      url: "https://internal.example.com/v1/missing",
      reply: { status: 404, body: { error: "not found" } }
    }
  ]);
  const handle = createGateway(
    { UPSTREAM_URL: "https://internal.example.com/v1", UPSTREAM_TOKEN: "demo" },
    transport
  );

  for (const [method, path] of [
    ["GET", "/api/users/1"],
    ["POST", "/api/users"],
    ["GET", "/api/missing"],
    ["GET", "/api//evil.example/steal-token"] // stays on internal.example.com/v1 (no token leak)
  ] as const) {
    const res = await handle(
      new Request(`https://gateway.example.com${path}`, {
        method,
        body: method === "POST" ? '{"name":"Grace"}' : undefined
      })
    );
    console.log(method, path, "->", res.status, await res.text());
  }
  console.log(
    "upstream calls:",
    transport.calls.map((r) => `${r.method} ${r.url}`)
  );
}

// Run the demo only when executed directly with Node.js / Bun (no Node imports, so edge bundles stay clean)
const entry: string | undefined = (globalThis as { process?: { argv?: string[] } }).process
  ?.argv?.[1];
if (entry?.endsWith("edge-runtime-api-gateway.ts")) await demo();
