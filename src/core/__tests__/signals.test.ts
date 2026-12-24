import { getEventListeners } from "node:events";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  AdvancedClientFetchAbortError,
  CancelToken,
  combineSignalsWithCleanup,
  createAttemptSignal,
  createClient,
  createSafeFetchTool,
  isRetryableError,
  raceCancelTokens,
  sleep,
  timeoutCancelToken,
  waitForRetry
} from "../index";

describe("listener and timer clean-up", () => {
  it("sleep and waitForRetry remove their abort listener when they resolve", async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    await sleep(1, controller.signal);
    await waitForRetry(1, controller.signal);
    expect(removeSpy).toHaveBeenCalledTimes(2);
  });

  it("combineSignalsWithCleanup detaches listeners from long-lived signals", () => {
    const longLived = new AbortController();
    const removeSpy = vi.spyOn(longLived.signal, "removeEventListener");
    const { signal, cleanup } = combineSignalsWithCleanup(
      longLived.signal,
      new AbortController().signal
    );
    cleanup();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    longLived.abort();
    expect(signal.aborted).toBe(false);
  });

  it("createAttemptSignal exposes cleanup() that clears its timer and listener", () => {
    vi.useFakeTimers();
    try {
      const outer = new AbortController();
      const signal = createAttemptSignal(outer.signal, 50);
      signal.cleanup();
      vi.advanceTimersByTime(100);
      expect(signal.aborted).toBe(false);
      outer.abort();
      expect(signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cancellation", () => {
  it("createAttemptSignal aborts with TimeoutError reason and isRetryableError recognizes client timeout errors", async () => {
    const attemptSignal = createAttemptSignal(undefined, 15);
    await new Promise<void>((resolve) => {
      attemptSignal.addEventListener("abort", () => resolve(), { once: true });
    });
    expect((attemptSignal.reason as Error)?.name).toBe("TimeoutError");
    attemptSignal.cleanup();

    expect(isRetryableError(new AdvancedClientFetchAbortError("timed out", "timeout"))).toBe(true);
    expect(isRetryableError(new AdvancedClientFetchAbortError("cancelled", "aborted"))).toBe(false);
  });

  it("raceCancelTokens cleans up losing listeners", () => {
    const a = CancelToken.source();
    const b = CancelToken.source();
    const raced = raceCancelTokens(a.token, b.token);
    a.cancel("first");
    expect((raced as any).reason?.message).toBe("first");
    expect(((b.token as any)._listeners as Set<unknown>).size).toBe(0);
  });
});

describe("CancelToken", () => {
  it("does not leave subscriptions on later tokens when an earlier one is already cancelled", () => {
    const a = CancelToken.source();
    a.cancel("x");
    const longLived = CancelToken.source();
    const raced = CancelToken.race([{ cancelToken: a.token }, { cancelToken: longLived.token }]);
    expect(raced.reason?.message).toBe("x");
    expect((longLived.token as any)._listeners.size).toBe(0);

    const raced2 = raceCancelTokens(a.token, longLived.token);
    expect(raced2.reason?.message).toBe("x");
    expect((longLived.token as any)._listeners.size).toBe(0);
  });
});

describe("long-lived signals", () => {
  it("raw Response results detach from a long-lived client signal once read", async () => {
    const shutdown = new AbortController();
    const client = createClient({
      timeout: 5000,
      signal: shutdown.signal,
      transport: async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "application/octet-stream" }
        })
    });
    for (let i = 0; i < 200; i++) {
      const res = await client.get("https://api.test/bin");
      await (res.data as Response).arrayBuffer();
      const doc = await client.get("https://api.test/doc", { responseType: "document" });
      await (doc.data as Response).text();
    }
    expect(getEventListeners(shutdown.signal, "abort")).toHaveLength(0);
  });

  it("createAttemptSignal(signal, 0) does not mutate the caller signal", () => {
    const caller = new AbortController();
    const linked = createAttemptSignal(caller.signal, 0);
    expect(Object.getOwnPropertyNames(caller.signal)).not.toContain("cleanup");
    caller.abort("x");
    expect(linked.aborted).toBe(true);
    linked.cleanup();
  });
});

describe("CancelToken listeners", () => {
  it("subscribing to an already-cancelled token keeps no listener", () => {
    const token = new CancelToken((c) => c("x"));
    let calls = 0;
    for (let i = 0; i < 100; i++) token.subscribe(() => calls++);
    expect(calls).toBe(100);
    expect((token as any)._listeners.size).toBe(0);
  });
});

describe("abort while the body is read", () => {
  it("a user abort or timeout while the body is read surfaces as an abort/timeout error, not a parse error", async () => {
    // like real fetch, the body errors when the request signal aborts
    const real = createClient({
      transport: async (req) => {
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            ctrl = c;
            c.enqueue(new TextEncoder().encode('{"a":'));
          }
        });
        req.signal.addEventListener("abort", () => ctrl.error(req.signal.reason), { once: true });
        return new Response(body, { headers: { "content-type": "application/json" } });
      }
    });
    const c = new AbortController();
    setTimeout(() => c.abort(), 30);
    const aborted = await real.get("https://api.test/a", { signal: c.signal }).catch((e) => e);
    expect(aborted.code).toBe("ABORT_ERROR");
    const timedOut = await real.get("https://api.test/a", { timeout: 30 }).catch((e) => e);
    expect(timedOut.name).toBe("TimeoutError");
  });
});

describe("timeouts longer than setTimeout supports (2^31 - 1 ms)", () => {
  const MONTH = 30 * 24 * 60 * 60 * 1000;
  const later = () => new Promise((resolve) => setTimeout(resolve, 30, "pending"));

  it("sleep() does not resolve at once", async () => {
    const controller = new AbortController();
    const sleeping = sleep(MONTH, controller.signal);
    sleeping.catch(() => {});
    expect(await Promise.race([sleeping, later()])).toBe("pending");
    controller.abort();
  });

  it("createAttemptSignal() and timeoutCancelToken() do not fire at once", async () => {
    const signal = createAttemptSignal(undefined, MONTH);
    const token = timeoutCancelToken(MONTH);
    await later();
    expect(signal.aborted).toBe(false);
    expect(token.reason).toBeUndefined();
    signal.cleanup();
  });

  it("createSafeFetchTool({ timeoutMs }) does not fire at once", async () => {
    const tool = createSafeFetchTool({
      timeoutMs: MONTH,
      resolveHost: false,
      transport: async () => {
        await later();
        return new Response("ok");
      }
    });
    expect((await tool.execute({ url: "http://api.test/" })).text).toBe("ok");
  });
});

describe("garbage collection", () => {
  it("a timeout and an abort still arrive while a custom transport's body is read", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const client = createClient({
      // The body only ends when the request signal aborts; nothing else refers to the request
      transport: async (request) => {
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            c.enqueue(new TextEncoder().encode('{"a":'));
          }
        });
        request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
        return new Response(body, { headers: { "content-type": "application/json" } });
      }
    });
    const outcome = async (options: { signal?: AbortSignal; timeout?: number }) => {
      const result = client.get("https://api.test/", options).then(
        () => "ok",
        (error) => error.name
      );
      for (const ms of [10, 20]) setTimeout(gc, ms);
      return Promise.race([result, new Promise((r) => setTimeout(r, 500, "hangs"))]);
    };
    expect(await outcome({ timeout: 40 })).toBe("TimeoutError");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    expect(await outcome({ signal: controller.signal })).toBe("AdvancedClientFetchAbortError");
  });
});
