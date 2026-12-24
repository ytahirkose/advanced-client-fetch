import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { createAxiosAdapter } from "../index";

describe("CancelToken", () => {
  it("CancelToken works as a constructor and via source()", async () => {
    const axios = createAxiosAdapter({
      transport: (req: Request) =>
        new Promise<Response>((_resolve, reject) => {
          if (req.signal.aborted) return reject(req.signal.reason);
          req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true });
        })
    } as any);
    let cancel!: (m?: string) => void;
    const token = new axios.CancelToken((c: any) => (cancel = c));
    const pending = axios.get("https://api.test/a", { cancelToken: token });
    cancel("stop");
    const err = await pending.catch((e: any) => e);
    expect(axios.isCancel(err)).toBe(true);
    expect(token.reason).toEqual({ message: "stop" });
    expect(() => token.throwIfRequested()).toThrow("stop");

    const source = axios.CancelToken.source();
    const p2 = axios.get("https://api.test/b", { cancelToken: source.token });
    source.cancel();
    expect(axios.isCancel(await p2.catch((e: any) => e))).toBe(true);
  });
});

describe("signals", () => {
  const hanging = (request: Request) =>
    new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    });

  it("signal and cancelToken both cancel the request", async () => {
    const api = createAxiosAdapter({ transport: hanging });
    for (const which of ["signal", "token"]) {
      const controller = new AbortController();
      const source = api.CancelToken.source();
      const pending = api
        .get("https://api.test/", { signal: controller.signal, cancelToken: source.token })
        .catch((e) => e);
      setTimeout(() => (which === "signal" ? controller.abort() : source.cancel()), 5);
      expect(await pending).toMatchObject({ code: "ERR_CANCELED", message: "canceled" });
    }
  });

  it("leaves no listener on a long-lived signal", async () => {
    const controller = new AbortController();
    const api = createAxiosAdapter({ transport: async () => new Response("{}") });
    for (let i = 0; i < 20; i++) {
      await api.get("https://api.test/", {
        signal: controller.signal,
        cancelToken: api.CancelToken.source().token,
        timeout: 1000
      });
    }
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("releases abort listeners when a stream ends, cancels, or fails validateStatus", async () => {
    const controller = new AbortController();
    const makeStreamResponse = (status = 200) =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("ok"));
            c.close();
          }
        }),
        { status }
      );
    const api = createAxiosAdapter({
      transport: async (req) => makeStreamResponse(req.url.endsWith("/fail") ? 500 : 200)
    });

    const r1 = await api.get("https://api.test/read", {
      responseType: "stream",
      signal: controller.signal,
      cancelToken: api.CancelToken.source().token
    });
    const reader1 = (r1.data as ReadableStream<Uint8Array>).getReader();
    while (!(await reader1.read()).done) {
      // drain
    }
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);

    const r2 = await api.get("https://api.test/cancel", {
      responseType: "stream",
      signal: controller.signal,
      cancelToken: api.CancelToken.source().token
    });
    await (r2.data as ReadableStream<Uint8Array>).cancel();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);

    await expect(
      api.get("https://api.test/fail", {
        responseType: "stream",
        signal: controller.signal,
        cancelToken: api.CancelToken.source().token
      })
    ).rejects.toMatchObject({ code: "ERR_BAD_RESPONSE" });
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });
});
