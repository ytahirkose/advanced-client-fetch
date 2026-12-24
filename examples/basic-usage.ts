/**
 * Basic usage (TypeScript): requests, the response envelope, query params, typed errors.
 *
 * Runs offline: `createMockTransport` answers instead of the network. Remove the `transport`
 * option to talk to a real API.
 *
 *   node examples/basic-usage.ts        (Node.js 22.18+ / 24 strip TypeScript types natively)
 */
import type { ClientResponse } from "advanced-client-fetch";
import {
  createClient,
  createMockTransport,
  isHttpError,
  isNetworkError,
  isTimeoutError
} from "advanced-client-fetch";
import { retry, timeout } from "advanced-client-fetch/all";

interface Post {
  id: number;
  title: string;
  userId: number;
}

const transport = createMockTransport([
  { method: "GET", url: "/posts/1", reply: { body: { id: 1, title: "Hello", userId: 7 } } },
  {
    method: "GET",
    url: (url) => url.pathname === "/posts",
    reply: (req) => {
      const userId = Number(new URL(req.url).searchParams.get("userId"));
      return Response.json([{ id: 2, title: "By user", userId }]);
    }
  },
  {
    method: "POST",
    url: "/posts",
    reply: async (req) => Response.json({ id: 101, ...(await req.json()) }, { status: 201 })
  },
  { method: "GET", url: "/missing", reply: { status: 404, body: { message: "Not found" } } },
  { url: "/slow", reply: { body: "late", delayMs: 1_000 } }
]);

const client = createClient({
  baseURL: "https://jsonplaceholder.typicode.com",
  headers: { "user-agent": "my-app/1.0" },
  transport,
  // Plugins come from `advanced-client-fetch/all`; the first plugin is the outermost
  plugins: [retry({ retries: 1, minDelay: 50 }), timeout({ timeout: 300 })]
});

// 1. Every method resolves to an envelope: { data, status, statusText, headers, request, meta }
const res: ClientResponse<Post> = await client.get<Post>("/posts/1");
console.log(res.status, res.data.title, res.headers["content-type"]);

// 2. Query parameters use `query` (arrays repeat the key, Dates become ISO 8601)
const { data: posts } = await client.get<Post[]>("/posts", { query: { userId: 7 } });
console.log("posts of user 7:", posts.length);

// 3. Plain objects are sent as JSON
const created = await client.post<Post>("/posts", { title: "New post", userId: 7 });
console.log("created:", created.status, created.data.id);

// 4. Non-2xx statuses reject with ClientError / ServerError (parsed body in `error.data`)
try {
  await client.get("/missing");
} catch (error) {
  if (isHttpError(error)) console.log("HTTP error:", error.status, error.data);
}

// 5. Timeouts and network failures have type guards too
try {
  await client.get("/slow");
} catch (error) {
  if (isTimeoutError(error)) console.log("timed out");
  else if (isNetworkError(error)) console.log("network error");
  else throw error;
}

console.log("requests sent:", transport.calls.length);
