/**
 * Axios compatibility (TypeScript): the axios API on top of advanced-client-fetch.
 *
 *   npm install advanced-client-fetch advanced-client-fetch-axios-adapter
 *
 * Runs offline with `createMockTransport` (any core client option, such as `transport`,
 * `fetchOptions` or `plugins`, is accepted by the adapter).
 */

import { createMockTransport } from "advanced-client-fetch";
import { retry } from "advanced-client-fetch/all";
import type { AxiosError } from "advanced-client-fetch-axios-adapter";
import { createAxiosAdapter } from "advanced-client-fetch-axios-adapter";

interface Todo {
  id: number;
  title: string;
  completed: boolean;
}

const transport = createMockTransport([
  {
    method: "GET",
    url: /\/todos\/1$/,
    reply: { body: { id: 1, title: "Write docs", completed: false } }
  },
  {
    method: "GET",
    url: (url) => url.pathname === "/todos",
    reply: (req) =>
      Response.json([
        { id: 1, title: `page ${new URL(req.url).searchParams.get("_page")}`, completed: true }
      ])
  },
  {
    method: "POST",
    url: /\/todos$/,
    reply: async (req) => Response.json({ id: 2, ...(await req.json()) }, { status: 201 })
  },
  { url: /\/todos\/404$/, reply: { status: 404, body: { message: "Not found" } } },
  { url: /\/slow$/, reply: { body: "late", delayMs: 2_000 } }
]);

const api = createAxiosAdapter({
  baseURL: "https://jsonplaceholder.typicode.com",
  timeout: 5_000,
  transport,
  plugins: [retry({ retries: 2 })]
});

// defaults.headers.common and per-method groups exist up front (axios behaviour)
api.defaults.headers!.common["X-App"] = "docs-example";

// Interceptors use axios ordering (request interceptors run in reverse insertion order)
api.interceptors.request.use((config) => {
  config.headers = { ...config.headers, Authorization: "Bearer token" };
  return config;
});
api.interceptors.response.use((response) => {
  console.log(`<- ${response.status} ${response.request.url}`);
  return response;
});

// Methods resolve to axios-style responses: { data, status, statusText, headers, config, request }
const { data: todo } = await api.get<Todo>("/todos/1");
console.log("todo:", todo.title);

// `params` are axios-style query parameters
const page = await api.get<Todo[]>("/todos", { params: { _page: 2 } });
console.log("page:", page.data[0]?.title);

const created = await api.post<Todo>("/todos", { title: "New", completed: false });
console.log("created:", created.status, created.data.id);

// Errors are AxiosError with axios codes
try {
  await api.get("/todos/404");
} catch (error) {
  const err = error as AxiosError<{ message: string }>;
  console.log("error:", err.code, err.response?.status, err.response?.data.message); // ERR_BAD_REQUEST 404
}

// CancelToken: constructor form (CancelToken.source() works too), or a standard AbortSignal
let cancel: ((message?: string) => void) | undefined;
const pending = api.get("/slow", {
  cancelToken: new api.CancelToken((c: (message?: string) => void) => {
    cancel = c;
  })
});
cancel?.("user navigated away");
await pending.catch((error: unknown) => console.log("cancelled:", api.isCancel(error)));

// create() starts from the parent's *current* defaults, including changes made after the parent
// was created (axios semantics)
api.defaults.headers!.common["X-Trace"] = "on";
const admin = api.create({ baseURL: "https://jsonplaceholder.typicode.com/admin" });
await admin.get("/todos/1");
console.log("child sent X-Trace:", transport.calls.at(-1)?.headers.get("x-trace")); // 'on'

// Untrusted paths: allowAbsoluteUrls:false keeps every url below baseURL ('//host' and '../' reject)
const tenant = api.create({
  baseURL: "https://jsonplaceholder.typicode.com/todos",
  allowAbsoluteUrls: false
});
await tenant
  .get("../users")
  .catch((error: AxiosError) => console.log("escape blocked:", error.code)); // ERR_INVALID_URL
