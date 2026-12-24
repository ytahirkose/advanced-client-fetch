import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createClient,
  createSafeClient,
  getRequestSize,
  normalizeBody,
  registerRequestBody,
  ValidationError
} from "../index";

describe("request bodies", () => {
  it("passes binary bodies through untouched", async () => {
    const seen: Request[] = [];
    const client = createClient({
      transport: async (req) => {
        seen.push(req);
        return new Response("ok");
      }
    });
    const bytes = new Uint8Array([0, 1, 2, 255]);
    await client.post("https://api.example.com/u8", bytes);
    await client.post("https://api.example.com/buf", Buffer.from([0, 1, 2, 255]));
    await client.post("https://api.example.com/dv", new DataView(bytes.buffer));
    for (const req of seen) {
      expect(Array.from(new Uint8Array(await req.arrayBuffer()))).toEqual([0, 1, 2, 255]);
    }
    const headers = new Headers();
    expect(normalizeBody(bytes, headers)).toBe(bytes);
    expect(headers.has("content-type")).toBe(false);
  });

  it("sends ReadableStream bodies (duplex: half)", async () => {
    let received = "";
    const client = createClient({
      transport: async (req) => {
        received = await req.text();
        return new Response("ok");
      }
    });
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("streamed"));
        c.close();
      }
    });
    await client.post("https://api.example.com/stream", stream);
    expect(received).toBe("streamed");
  });

  it("getRequestSize uses the registered body instead of JSON.stringify(stream)", () => {
    const req = new Request("https://api.example.com", { method: "POST", body: "héllo" });
    registerRequestBody(req, "héllo");
    expect(getRequestSize(req)).toBe(6);
    const stream = new Request("https://api.example.com", {
      method: "POST",
      body: new ReadableStream(),
      duplex: "half"
    } as RequestInit);
    expect(getRequestSize(stream)).toBe(0);
  });

  it("enforces maxBodyLength and maxContentLength", async () => {
    const client = createClient({ transport: async () => new Response("0123456789") });
    await expect(
      client.post("https://api.example.com/", "abcdef", { maxBodyLength: 3 })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      client.get("https://api.example.com/", { maxContentLength: 5 })
    ).rejects.toBeInstanceOf(ValidationError);
    const ok = await client.get("https://api.example.com/", { maxContentLength: 50 });
    expect(ok.data).toBe("0123456789");
  });
});

describe("redirects", () => {
  it("re-registers request body on 307 redirects and allows timeout: 0 override", async () => {
    let hopSize = 0;
    const client = createSafeClient({
      timeout: 5000,
      plugins: [
        async (ctx, next) => {
          if (ctx.req.url.endsWith("/hop")) {
            hopSize = getRequestSize(ctx.req);
          }
          await next();
        }
      ],
      transport: async (req) => {
        if (req.url.endsWith("/start")) {
          return new Response(null, { status: 307, headers: { location: "/hop" } });
        }
        return new Response(await req.text(), { status: 200 });
      }
    });

    const res = await client.post("https://api.example.com/start", "hello", { timeout: 0 });
    expect(res.data).toBe("hello");
    expect(hopSize).toBe(5);
  });
});

describe("replay", () => {
  it("307 replay of FormData sends a Content-Type matching the new multipart boundary", async () => {
    const seen: { ct: string; body: string }[] = [];
    const client = createSafeClient({
      resolveHost: async () => ["93.184.216.34"],
      transport: async (req) => {
        seen.push({ ct: req.headers.get("content-type") ?? "", body: await req.text() });
        return seen.length === 1
          ? new Response(null, { status: 307, headers: { location: "https://example.com/b" } })
          : new Response("ok");
      }
    });
    const fd = new FormData();
    fd.append("a", "1");
    await client.post("https://example.com/a", fd);
    expect(seen).toHaveLength(2);
    for (const hop of seen) {
      const boundary = hop.ct.split("boundary=")[1];
      expect(hop.body.startsWith(`--${boundary}`)).toBe(true);
    }
  });
});

describe("Node streams", () => {
  it("sends a Node Readable as a stream, not as JSON", async () => {
    const client = createClient({
      transport: async (request) => new Response(await request.text())
    });
    const { data } = await client.post("https://api.test/", Readable.from(["hel", "lo"]), {
      responseType: "text"
    });
    expect(data).toBe("hello");
  });
});
