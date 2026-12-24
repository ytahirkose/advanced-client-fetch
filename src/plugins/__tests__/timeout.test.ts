import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../core/index";
import { retry, timeout, timeout as timeoutPlugin } from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

const endless = (state: { aborted: boolean }) => async (req: Request) => {
  req.signal.addEventListener("abort", () => (state.aborted = true));
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 5));
        if (req.signal.aborted) {
          c.error(req.signal.reason);
          return;
        }
        c.enqueue(new Uint8Array([1]));
      }
    })
  );
};

const stallingBody = (req: Request) => {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      c.enqueue(new TextEncoder().encode('{"a":'));
    }
  });
  req.signal.addEventListener("abort", () => ctrl.error(req.signal.reason), { once: true });
  return new Response(body, { headers: { "content-type": "application/json" } });
};

const URL_ = "https://api.test/x";

describe("late rejections", () => {
  it("timeout does not trigger unhandledRejection when next() rejects after timeout wins", async () => {
    const { timeout } = await import("../timeout");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const client = createClient({
        plugins: [timeout({ timeout: 10 })],
        transport: () =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new Error("late failure")), 30);
          })
      });
      await expect(client.get("https://api.example.com/slow")).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 60));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("streams", () => {
  for (const [label, plugin] of [
    ["timeout()", () => timeoutPlugin({ timeout: 5000 })],
    ["retry({ timeoutPerAttempt })", () => retry({ timeoutPerAttempt: 5000 })],
    ["retry({ totalTimeout })", () => retry({ totalTimeout: 5000 })]
  ] as const) {
    it(`B6: aborting after the headers still cancels the download with ${label}`, async () => {
      const state = { aborted: false };
      const client = createClient({ plugins: [plugin()], transport: endless(state) });
      const ac = new AbortController();
      const res = await client.get("https://api.test/s", {
        responseType: "stream",
        signal: ac.signal
      });
      const reader = (res.data as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      ac.abort();
      await expect(
        (async () => {
          for (;;) {
            const { done } = await reader.read();
            if (done) return "done";
          }
        })()
      ).rejects.toBeDefined();
      expect(state.aborted).toBe(true);
    });
  }
});

describe("buffered bodies", () => {
  it("a stalled JSON body times out", async () => {
    const client = createClient({
      plugins: [timeoutPlugin({ timeout: 50 })],
      transport: async (req) => stallingBody(req)
    });
    const started = Date.now();
    const err = await client.get("https://api.test/t").catch((e) => e);
    expect(err.name).toBe("TimeoutError");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("streamed responses are not cut after the headers", async () => {
    const client = createClient({
      plugins: [timeoutPlugin({ timeout: 30 })],
      transport: async () =>
        new Response(
          new ReadableStream({
            async start(c) {
              await new Promise((r) => setTimeout(r, 80));
              c.enqueue(new TextEncoder().encode("data: late\n\n"));
              c.close();
            }
          }),
          { headers: { "content-type": "text/event-stream" } }
        )
    });
    const events: string[] = [];
    for await (const ev of client.sse("https://api.test/s")) events.push(ev.data);
    expect(events).toEqual(["late"]);
  });
});

describe("long timeouts", () => {
  it("timeouts beyond the setTimeout range do not fire at once", async () => {
    const transport = async () => {
      await new Promise((r) => setTimeout(r, 25));
      return new Response("ok");
    };
    for (const ms of [Infinity, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
      expect((await createClient({ transport }).get(URL_, { timeout: ms })).status).toBe(200);
      expect(
        (await createClient({ transport, plugins: [timeout({ timeout: ms })] }).get(URL_)).status
      ).toBe(200);
    }
  });
});

describe("raw downloads", () => {
  it.each([
    ["timeout()", timeout({ timeout: 40 })],
    ["retry({ totalTimeout })", retry({ totalTimeout: 40 })]
  ])("%s does not cut a raw Response download that already started", async (_name, plugin) => {
    const client = createClient({
      plugins: [plugin],
      transport: async (request) => {
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            if (request.signal.aborted) controller.error(request.signal.reason);
            else if (++sent > 4) controller.close();
            else controller.enqueue(new Uint8Array(1));
          }
        });
        return new Response(body, { headers: { "content-type": "application/octet-stream" } });
      }
    });
    const { data } = await client.get<Response>("https://api.test/file");
    expect((await data.arrayBuffer()).byteLength).toBe(4);
  });
});
