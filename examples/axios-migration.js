/**
 * Migrating from axios (JavaScript / ESM).
 *
 * Step 1 — swap the import, keep your code:
 *     - import axios from 'axios';
 *     + import { createAxiosAdapter } from 'advanced-client-fetch-axios-adapter';
 *     + const axios = createAxiosAdapter();
 *
 * Step 2 — add what axios does not have: plugins (retry, cache, rate limit), SSRF protection,
 *          `allowAbsoluteUrls: false` for user-controlled paths.
 *
 * Step 3 (optional) — move hot paths to the native client (`res.data` envelope, `query` instead
 *          of `params`, plugins instead of interceptors).
 *
 * Runs offline with `createMockTransport`.
 */

import { createClient, createMockTransport } from "advanced-client-fetch";
import { cache, rateLimit, retry } from "advanced-client-fetch/all";
import { createAxiosAdapter } from "advanced-client-fetch-axios-adapter";

const transport = createMockTransport([
  { method: "GET", url: /\/users(\?.*)?$/, reply: { body: [{ id: 1, name: "Leanne" }] } },
  { method: "GET", url: /\/users\/1$/, reply: { body: { id: 1, name: "Leanne" } } },
  {
    method: "POST",
    url: /\/users$/,
    reply: async (req) => Response.json({ id: 11, ...(await req.json()) }, { status: 201 })
  }
]);

// Step 1 + 2: axios API, plus plugins from advanced-client-fetch/all
const axios = createAxiosAdapter({
  baseURL: "https://jsonplaceholder.typicode.com",
  timeout: 5_000,
  transport, // remove to use the network
  plugins: [
    retry({ retries: 3 }),
    cache({ ttl: 60_000 }),
    rateLimit({ requests: 100, window: 60_000 }) // per origin by default
  ]
});

axios.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: "Bearer token" };
  return config;
});

// Unchanged axios code
const { data: users } = await axios.get("/users", { params: { _limit: 5 } });
console.log("users:", users.length);

const { data: user } = await axios.get("/users/1");
console.log("user:", user.name);

const { status, data: created } = await axios.post("/users", { name: "New User" });
console.log("created:", status, created.id);

try {
  await axios.get("/does-not-exist");
} catch (error) {
  if (axios.isAxiosError(error)) console.log("axios error:", error.code, error.response?.status);
}

// Step 3: the same requests with the native client
const client = createClient({
  baseURL: "https://jsonplaceholder.typicode.com",
  headers: { authorization: "Bearer token" },
  transport,
  plugins: [retry({ retries: 3 }), cache({ ttl: 60_000 })]
});

const res = await client.get("/users", { query: { _limit: 5 } }); // `query` instead of `params`
console.log("native client:", res.status, res.data.length); // body in `res.data`
