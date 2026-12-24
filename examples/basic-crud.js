/**
 * Basic usage (JavaScript / ESM): GET / POST / PUT / DELETE, query params, caching, errors.
 *
 * Runs offline with `createMockTransport`; drop the `transport` option to use the network.
 *
 *   node examples/basic-crud.js
 */
import { createClient, createMockTransport, isHttpError } from "advanced-client-fetch";
import { cache, retry } from "advanced-client-fetch/all";

const users = new Map([[1, { id: 1, name: "Ada" }]]);

const transport = createMockTransport([
  { method: "GET", url: "/users", reply: () => Response.json([...users.values()]) },
  {
    method: "GET",
    url: /\/users\/\d+$/,
    reply: (req) => {
      const user = users.get(Number(new URL(req.url).pathname.split("/").pop()));
      return user
        ? Response.json(user)
        : Response.json({ message: "No such user" }, { status: 404 });
    }
  },
  {
    method: "POST",
    url: "/users",
    reply: async (req) => {
      const user = { id: users.size + 1, ...(await req.json()) };
      users.set(user.id, user);
      return Response.json(user, { status: 201 });
    }
  },
  { method: "PUT", url: /\/users\/\d+$/, reply: async (req) => Response.json(await req.json()) },
  { method: "DELETE", url: /\/users\/\d+$/, reply: () => new Response(null, { status: 204 }) }
]);

const client = createClient({
  baseURL: "https://api.example.com",
  transport,
  plugins: [
    retry({ retries: 3 }),
    // Responses without Cache-Control are kept for `ttl`; `requireCacheHeaders: true` stores only
    // responses with explicit freshness headers (the Node.js preset's default since 1.9.0)
    cache({ ttl: 60_000 })
  ]
});

// Read the body from `res.data`
const { data: list } = await client.get("/users", { cache: false });
console.log("users:", list);

const { data: created } = await client.post("/users", { name: "Grace" });
console.log("created:", created);

const { data: updated } = await client.put(`/users/${created.id}`, {
  id: created.id,
  name: "Grace H."
});
console.log("updated:", updated);

const removed = await client.delete(`/users/${created.id}`);
console.log("deleted:", removed.status);

// Query parameters
await client.get("/users", { query: { page: 2, tag: ["a", "b"] } });
console.log("last URL:", transport.calls.at(-1)?.url); // ...?page=2&tag=a&tag=b

// The second identical GET is served from the cache
const first = await client.get("/users/1");
const second = await client.get("/users/1");
console.log("cache hit:", first.meta.cacheHit, second.meta.cacheHit); // false true

try {
  await client.get("/users/999");
} catch (error) {
  if (isHttpError(error))
    console.log("error:", error.status, error.data); // 404 { message: 'No such user' }
  else throw error;
}
