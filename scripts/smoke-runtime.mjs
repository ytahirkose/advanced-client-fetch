#!/usr/bin/env node
/**
 * Runtime smoke test of the BUILT package with no test runner, so it can run on every Node.js
 * version in `engines` (CI runs it on Node 18, where the unit-test runner is not supported).
 * Exercises the core client, the safe client, SSE/NDJSON streaming, plugins and the axios adapter
 * through in-process transports (no network).
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const root = new URL("../", import.meta.url);
const all = await import(new URL("dist/all.js", root));
const cjs = require("../dist/index.cjs");
const adapter = await import(new URL("packages/axios-adapter/dist/index.js", root));

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers || {}) }
  });

// Core client (ESM + CJS), request IDs work without a global `crypto`
for (const mod of [all, cjs]) {
  const client = mod.createClient({
    baseURL: "https://api.test",
    transport: async () => json({ ok: 1 })
  });
  const res = await client.get("/x", { timeout: 1000 });
  assert.deepEqual(res.data, { ok: 1 });
}

// Plugins
let calls = 0;
const retrying = all.createClient({
  plugins: [all.retry({ retries: 2, minDelay: 1, maxDelay: 2 }), all.cache(), all.dedupe()],
  transport: async () => (++calls < 2 ? new Response("busy", { status: 503 }) : json({ v: 1 }))
});
assert.deepEqual((await retrying.get("https://api.test/r")).data, { v: 1 });

// Safe client blocks metadata IP
const safe = all.createSafeClient({ transport: async () => new Response("no") });
await assert.rejects(safe.get("http://169.254.169.254/"), (e) => e instanceof all.SecurityError);

// SSE
const sseClient = all.createClient({
  transport: async () =>
    new Response("data: a\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" }
    })
});
const events = [];
for await (const ev of sseClient.sse("https://api.test/sse")) events.push(ev.data);
assert.deepEqual(events, ["a"]);

// Fetch tool with an injected resolver
const tool = all.createSafeFetchTool({
  resolveHost: async () => ["93.184.216.34"],
  transport: async () => new Response("<p>Hello</p>", { headers: { "content-type": "text/html" } })
});
assert.equal((await tool.execute({ url: "https://example.com/" })).text, "Hello");

// Axios adapter
const api = adapter.createAxiosAdapter({
  baseURL: "https://api.test",
  transport: async () => json({ a: 1 })
});
assert.deepEqual((await api.get("/a")).data, { a: 1 });

// A timeout arrives after a garbage collection too. Checked here as well as in the unit tests,
// because a minifier may drop the reference that keeps the request alive.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");
const stalled = all.createClient({
  transport: async (request) => {
    let controller;
    const body = new ReadableStream({
      start(c) {
        controller = c;
        c.enqueue(new TextEncoder().encode('{"a":'));
      }
    });
    request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
    return new Response(body, { headers: { "content-type": "application/json" } });
  }
});
setTimeout(gc, 10);
setTimeout(gc, 20);
const outcome = await Promise.race([
  stalled.get("https://api.test/", { timeout: 40 }).catch((error) => error.name),
  new Promise((resolve) => setTimeout(resolve, 1000, "hangs"))
]);
assert.equal(outcome, "TimeoutError");

console.log(`runtime smoke test passed on Node ${process.versions.node}`);
