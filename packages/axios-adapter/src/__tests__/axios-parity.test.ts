/**
 * The same calls with the real axios (devDependency) and with the adapter against a local server.
 * What is compared here must be equal; the differences by design are listed in the README.
 */
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { progress } from "advanced-client-fetch/all";
import axios from "axios";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAxiosAdapter } from "../index";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/slow") return void setTimeout(() => res.end(), 2000).unref();
    if (url.pathname.startsWith("/status/")) {
      res.writeHead(Number(url.pathname.slice(8)), { "content-type": "application/json" });
      return void res.end('{"reason":"x"}');
    }
    if (url.pathname === "/cookies") {
      res.setHeader("set-cookie", ["a=1; Path=/", "b=2; Expires=Wed, 21 Oct 2035 07:28:00 GMT"]);
    }
    if (url.pathname === "/invalid-json") {
      res.setHeader("content-type", "application/json");
      return void res.end("{oops");
    }
    const { "x-a": a, authorization, accept } = req.headers;
    // The multipart boundary differs per request
    const type = req.headers["content-type"]?.split(";")[0];
    const fields = type === "multipart/form-data" ? formFields(chunks) : undefined;
    const body = fields ? undefined : Buffer.concat(chunks).toString();
    res.setHeader("content-type", "application/json");
    const echo = { method: req.method, url: req.url, a, authorization, accept, fields, body };
    // Bodies whose type axios sets itself
    const typed = url.pathname === "/typed" ? { ...echo, type } : echo;
    res.end(JSON.stringify(typed));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

function formFields(chunks: Buffer[]): string[][] {
  const parts = Buffer.concat(chunks)
    .toString()
    .matchAll(/name="([^"]+)"\r\n\r\n(.*)\r\n/g);
  return [...parts].map(([, name, value]) => [name!, value!]);
}

type Client = any;
type Case = [name: string, call: (client: Client) => Promise<unknown>];

const data = (response: any) => response.data;

const requests: Case[] = [
  [
    "params before the hash",
    (c) => c.get("/echo?x=1#frag", { params: { a: 1, b: null } }).then(data)
  ],
  [
    "URLSearchParams as params",
    (c) => c.get("/echo", { params: new URLSearchParams("a=1&a=2") }).then(data)
  ],
  [
    "paramsSerializer",
    (c) =>
      c.get("/echo", { params: { a: 1 }, paramsSerializer: { serialize: () => "z=1" } }).then(data)
  ],
  ["getUri", async (c) => c.getUri({ url: "/x", params: { a: "b c" } })],
  ["basic auth", (c) => c.get("/echo", { auth: { username: "u", password: "ü" } }).then(data)],
  ["credentials in the URL", (c) => c.get(`${base.replace("//", "//us:p%40w@")}/echo`).then(data)],
  [
    "an object as urlencoded form",
    (c) =>
      c
        .post(
          "/echo",
          { a: 1, b: { c: 2 }, l: [1, 2] },
          { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
        )
        .then(data)
  ],
  [
    "an object as multipart form",
    (c) =>
      c
        .post(
          "/echo",
          { a: 1, b: { c: 2 }, l: [1, 2] },
          { headers: { "Content-Type": "multipart/form-data" } }
        )
        .then(data)
  ],
  [
    "nested arrays in a form",
    (c) =>
      c
        .post(
          "/echo",
          { b: { c: [1, 2] }, l: [{ x: 1 }] },
          { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
        )
        .then(data)
  ],
  ["a string body", (c) => c.post("/typed", "a=1&b=2").then(data)],
  ["a Date body", (c) => c.put("/typed", new Date(0)).then(data)],
  [
    "text and JSON text as application/json",
    (c) =>
      Promise.all(
        ["hi", '{"a":1}'].map((body) =>
          c.post("/typed", body, { headers: { "Content-Type": "application/json" } }).then(data)
        )
      )
  ],
  ["an own Accept header", (c) => c.get("/echo", { headers: { accept: "text/csv" } }).then(data)],
  [
    "FormData with a given Content-Type",
    (c) => {
      const form = new FormData();
      form.append("a", "1");
      return c
        .post("/echo", form, { headers: { "Content-Type": "multipart/form-data" } })
        .then(data);
    }
  ],
  [
    "one transformRequest function that sets a header",
    (c) =>
      c
        .post(
          "/echo",
          { a: 1 },
          {
            transformRequest: (body: unknown, headers: any) => {
              headers.set("X-A", "1");
              return JSON.stringify(body);
            }
          }
        )
        .then(data)
  ],
  [
    "transformRequest without a body",
    async (c) => {
      let called = 0;
      await c.get("/echo", {
        transformRequest: [
          (body: unknown) => {
            called++;
            return body;
          }
        ]
      });
      return called;
    }
  ],
  [
    "headers.set in an interceptor",
    (c) => {
      c.interceptors.request.use((config: any) => {
        config.headers.set("x-a", "7");
        return config;
      });
      return c.get("/echo").then(data);
    }
  ],
  [
    "runWhen of an interceptor",
    (c) => {
      c.interceptors.request.use(
        (config: any) => {
          config.headers["X-A"] = "no";
          return config;
        },
        null,
        { runWhen: () => false }
      );
      return c.get("/echo").then(data);
    }
  ]
];

const responses: Case[] = [
  ["Set-Cookie as an array", (c) => c.get("/cookies").then((r: any) => r.headers["set-cookie"])],
  ["invalid JSON stays text", (c) => c.get("/invalid-json").then(data)],
  [
    "transformResponse arguments",
    (c) =>
      c
        .get("/echo", {
          transformResponse(this: any, _: unknown, headers: any, status: number) {
            return [this.url, headers.get("Content-Type"), status];
          }
        })
        .then(data)
  ],
  [
    "download progress",
    async (c) => {
      const events: any[] = [];
      await c.get("/invalid-json", { onDownloadProgress: (e: any) => events.push(e) });
      // axios throttles the events
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { loaded, total, progress, download } = events.at(-1) ?? {};
      return { loaded, total, progress, download };
    }
  ]
];

const errorOf = async (call: Promise<unknown>) => {
  const error: any = await call.then(
    () => undefined,
    (e) => e
  );
  return {
    code: error.code,
    message: error.message,
    status: error.response?.status,
    data: error.response?.data,
    hasRequest: Boolean(error.request),
    isAxiosError: error.isAxiosError,
    canceled: error.__CANCEL__
  };
};

const errors: Case[] = [
  ...[400, 404, 429, 500, 503].map(
    (s): Case => [`status ${s}`, (c) => errorOf(c.get(`/status/${s}`))]
  ),
  ["maxRedirects: 0 style 3xx", (c) => errorOf(c.get("/status/300"))],
  ["timeout", (c) => errorOf(c.get("/slow", { timeout: 40 }))],
  [
    "timeoutErrorMessage",
    (c) => errorOf(c.get("/slow", { timeout: 40, timeoutErrorMessage: "too slow" }))
  ],
  [
    "abort",
    (c) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 30);
      return errorOf(c.get("/slow", { signal: controller.signal }));
    }
  ],
  [
    "cancel token next to a signal",
    async (c) => {
      const source = axios.CancelToken.source();
      setTimeout(() => source.cancel("bye"), 30);
      const { hasRequest: _, ...error } = await errorOf(
        c.get("/slow", { cancelToken: source.token, signal: new AbortController().signal })
      );
      return error;
    }
  ]
];

describe.each([
  ["requests", requests],
  ["responses", responses],
  ["errors", errors]
])("%s are like axios", (_group, cases) => {
  it.each(cases)("%s", async (_name, call) => {
    const expected = await call(axios.create({ baseURL: base }));
    expect(await call(createAxiosAdapter({ baseURL: base, plugins: [progress()] }))).toEqual(
      expected
    );
  });
});

describe("error codes are like axios", () => {
  it.each([
    ["maxContentLength", { maxContentLength: 3 }],
    ["maxBodyLength", { maxBodyLength: 3 }],
    ["invalid URL", { url: "http://" }]
  ])("%s", async (_name, config) => {
    const run = (client: Client) =>
      errorOf(client.request({ method: "post", url: "/echo", data: "0123456789", ...config }));
    const [real, adapter] = [
      await run(axios.create({ baseURL: base })),
      await run(createAxiosAdapter({ baseURL: base }))
    ];
    expect(adapter.code).toBe(real.code);
  });
});
