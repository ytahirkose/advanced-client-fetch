import { describe, expect, it } from "vitest";
import { createSafeClient } from "../../core/index";
import { createClient, ServerError, ValidationError } from "../index";

describe("error bodies", () => {
  it("bounds readErrorBody when Content-Length is missing and parses uppercase Content-Type", async () => {
    let cancelledErrorBody = false;
    const client = createClient({
      transport: async (req) => {
        if (req.url.endsWith("/err-huge")) {
          let sent = 0;
          return new Response(
            new ReadableStream<Uint8Array>(
              {
                pull(c) {
                  if (sent++ < 2) {
                    c.enqueue(new Uint8Array(64));
                  } else {
                    c.close();
                  }
                },
                cancel() {
                  cancelledErrorBody = true;
                }
              },
              new CountQueuingStrategy({ highWaterMark: 0 })
            ),
            { status: 500 }
          );
        }
        return new Response('{"ok":true}', {
          status: 200,
          headers: { "content-type": "APPLICATION/JSON" }
        });
      }
    });

    const err = await client
      .get("https://api.example.com/err-huge", { maxContentLength: 32 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServerError);
    expect(err.data).toBeUndefined();
    // Cancelling error.response.body completes tee cancellation and invokes underlying cancel()
    await err.response.body?.cancel();
    expect(cancelledErrorBody).toBe(true);

    const upper = await client.get("https://api.example.com/upper");
    expect(upper.data).toEqual({ ok: true });
  });
});

describe("size limits", () => {
  it("maxContentLength is enforced while a stream without Content-Length is read", async () => {
    const client = createClient({
      transport: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(8));
              c.enqueue(new Uint8Array(8));
              c.close();
            }
          })
        )
    });
    const res = await client.get<ReadableStream<Uint8Array>>("https://api.test/s", {
      responseType: "stream",
      maxContentLength: 10
    });
    await expect(new Response(res.data).arrayBuffer()).rejects.toBeInstanceOf(ValidationError);
    const ok = await client.get<ReadableStream<Uint8Array>>("https://api.test/s", {
      responseType: "stream",
      maxContentLength: 16
    });
    expect((await new Response(ok.data).arrayBuffer()).byteLength).toBe(16);
  });
});

describe("wrapped responses", () => {
  it("attachResponseCleanup wrappers and their clones keep url/redirected", async () => {
    const { attachResponseCleanup } = await import("../index");
    const original = new Response("x");
    Object.defineProperty(original, "url", { value: "https://final.example/after-redirect" });
    const wrapped = attachResponseCleanup(original, () => {});
    expect(wrapped.url).toBe("https://final.example/after-redirect");
    expect(wrapped.clone().url).toBe("https://final.example/after-redirect");
  });
});

describe("declared lengths", () => {
  it("HEAD with size limits ignores the declared length; bodies are still limited", async () => {
    const transport = async (r: Request) =>
      new Response(r.method === "HEAD" ? null : "x".repeat(50), {
        headers: { "content-length": "50" }
      });
    const head = { method: "HEAD", url: "https://example.com/x" } as const;
    const plain = createClient({ transport });
    const safe = createSafeClient({ transport, maxResponseSize: 10 });
    expect((await plain.request({ ...head, maxContentLength: 10 })).status).toBe(200);
    expect((await safe.request(head)).status).toBe(200);
    await expect(plain.get(head.url, { maxContentLength: 10 })).rejects.toThrow(/maxContentLength/);
    await expect(safe.get(head.url)).rejects.toThrow(/maximum allowed size/);
  });

  it("size limits use Content-Length when fetch has no body streams", async () => {
    const transport = async () => {
      const res = new Response("x".repeat(50), { headers: { "content-length": "50" } });
      Object.defineProperty(res, "body", { value: undefined });
      return res;
    };
    await expect(
      createClient({ transport }).get("https://example.com/", { maxContentLength: 10 })
    ).rejects.toThrow(/maxContentLength/);
    await expect(
      createSafeClient({ transport, maxResponseSize: 10 }).get("https://example.com/")
    ).rejects.toThrow(/maximum allowed size/);
  });
});
