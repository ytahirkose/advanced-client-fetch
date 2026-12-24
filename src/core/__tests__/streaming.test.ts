import { afterEach, describe, expect, it, vi } from "vitest";
import type { SSEEvent } from "../index";
import {
  ClientError,
  createClient,
  parseNDJSONStream,
  parseSSEStream,
  SecurityError,
  ServerError,
  ValidationError
} from "../index";

function streamFromChunks(
  chunks: Array<string | Uint8Array>,
  onCancel?: () => void
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        const chunk = chunks[index++]!;
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      },
      cancel() {
        onCancel?.();
      }
    },
    new CountQueuingStrategy({ highWaterMark: 0 })
  );
}

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) {
    out.push(item);
  }
  return out;
}

describe("parseSSEStream", () => {
  it("parses standard SSE fields, multi-line data, comments, BOM, and chunk-split CRLF", async () => {
    const stream = streamFromChunks([
      "\uFEFF: keep-alive comment\r\n",
      "event: message\r",
      "\nid: evt-1\r\nretry: 2500\r\n",
      "data: line 1\r\n",
      "data:  line 2\r\n",
      "data:no-space\r\n",
      "\r",
      "\n",
      ": heartbeat\n",
      "id: bad\0id\n",
      "retry: -5\n",
      "data: second\n\n",
      "data: [DONE]\n\n",
      "data: after-done\n\n"
    ]);

    const events = await collect(parseSSEStream(stream));
    expect(events).toEqual<SSEEvent[]>([
      {
        event: "message",
        id: "evt-1",
        retry: 2500,
        data: "line 1\n line 2\nno-space"
      },
      {
        id: "evt-1", // persisted; id with NUL was ignored
        data: "second"
      }
    ]);
  });

  it("yields [DONE] when stopOnDone is false and handles empty data events", async () => {
    const stream = streamFromChunks(["data:\n\ndata: [DONE]\n\n"]);
    const events = await collect(parseSSEStream(stream, { stopOnDone: false }));
    expect(events).toEqual([{ data: "" }, { data: "[DONE]" }]);
  });

  it("ignores events without data lines and strips leading UTF-8 BOM only once", async () => {
    const stream = streamFromChunks([
      "\uFEFFevent: meta-only\nretry: 100\n\n",
      "data: \uFEFFok\n\n"
    ]);
    const events = await collect(parseSSEStream(stream));
    // `retry:` in a block without data applies to the next event (EventSource spec, 1.9.0)
    expect(events).toEqual([{ data: "\uFEFFok", retry: 100 }]);
  });

  it("enforces maxEventBytes before decoding and cancels reader on overflow", async () => {
    let cancelled = false;
    // Huge unbroken line without newline
    const infiniteLine = streamFromChunks(["data: ", "a".repeat(50), "b".repeat(50)], () => {
      cancelled = true;
    });
    await expect(
      collect(parseSSEStream(infiniteLine, { maxEventBytes: 32 }))
    ).rejects.toMatchObject({
      name: "SecurityError",
      type: "size"
    });
    expect(cancelled).toBe(true);

    // Multi-line event exceeding maxEventBytes cumulatively
    let cancelled2 = false;
    const multiLine = streamFromChunks(["data: 1234567890\n", "data: 1234567890\n\n"], () => {
      cancelled2 = true;
    });
    await expect(collect(parseSSEStream(multiLine, { maxEventBytes: 20 }))).rejects.toBeInstanceOf(
      SecurityError
    );
    expect(cancelled2).toBe(true);
  });

  it("allows repeated short comment heartbeats without triggering maxEventBytes", async () => {
    const chunks = Array.from({ length: 10 }, () => ": keep-alive\n");
    chunks.push("data: hi\n\n");
    const events = await collect(parseSSEStream(streamFromChunks(chunks), { maxEventBytes: 24 }));
    expect(events).toEqual([{ data: "hi" }]);
  });

  it("enforces maxEvents limit (exact count succeeds, exceeding throws and cancels)", async () => {
    const exact = streamFromChunks(["data: 1\n\ndata: 2\n\n"]);
    expect(await collect(parseSSEStream(exact, { maxEvents: 2 }))).toEqual([
      { data: "1" },
      { data: "2" }
    ]);

    let cancelled = false;
    const tooMany = streamFromChunks(["data: 1\n\ndata: 2\n\ndata: 3\n\n"], () => {
      cancelled = true;
    });
    const received: SSEEvent[] = [];
    await expect(
      (async () => {
        for await (const ev of parseSSEStream(tooMany, { maxEvents: 2 })) {
          received.push(ev);
        }
      })()
    ).rejects.toBeInstanceOf(SecurityError);
    expect(received).toHaveLength(2);
    expect(cancelled).toBe(true);
  });

  it("cancels reader cleanly on early break, [DONE], and AbortSignal", async () => {
    let cancelledBreak = false;
    const breakStream = streamFromChunks(["data: 1\n\ndata: 2\n\ndata: 3\n\n"], () => {
      cancelledBreak = true;
    });
    for await (const ev of parseSSEStream(breakStream)) {
      expect(ev.data).toBe("1");
      break;
    }
    expect(cancelledBreak).toBe(true);

    let cancelledDone = false;
    const doneStream = streamFromChunks(["data: 1\n\ndata: [DONE]\n\ndata: never\n\n"], () => {
      cancelledDone = true;
    });
    expect(await collect(parseSSEStream(doneStream))).toEqual([{ data: "1" }]);
    expect(cancelledDone).toBe(true);

    // Abort mid-stream while waiting on pull
    let cancelledAbort = false;
    const ac = new AbortController();
    const removeSpy = vi.spyOn(ac.signal, "removeEventListener");
    const pendingStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("data: first\n\n"));
      },
      cancel() {
        cancelledAbort = true;
      }
    });
    const received: string[] = [];
    await expect(
      (async () => {
        for await (const ev of parseSSEStream(pendingStream, { signal: ac.signal })) {
          received.push(ev.data);
          setTimeout(() => ac.abort(new Error("stop")), 5);
        }
      })()
    ).rejects.toThrow("stop");
    expect(received).toEqual(["first"]);
    expect(cancelledAbort).toBe(true);
    expect(removeSpy).toHaveBeenCalled();
  });
});

describe("parseNDJSONStream", () => {
  it("parses NDJSON with CRLF, blank lines, BOM, split chunks, and trailing line without newline", async () => {
    const stream = streamFromChunks([
      '\uFEFF{"a":1}\r\n',
      "\n   \r\n",
      '{"b":',
      '"héllo"}\r',
      '\n{"c":3}'
    ]);
    const rows = await collect(parseNDJSONStream<{ a?: number; b?: string; c?: number }>(stream));
    expect(rows).toEqual([{ a: 1 }, { b: "héllo" }, { c: 3 }]);
  });

  it("enforces maxLineBytes, maxEvents, and ignoreInvalidLines", async () => {
    let cancelled = false;
    const bigLine = streamFromChunks(['{"x":"', "a".repeat(100), '"}'], () => {
      cancelled = true;
    });
    await expect(collect(parseNDJSONStream(bigLine, { maxLineBytes: 32 }))).rejects.toBeInstanceOf(
      SecurityError
    );
    expect(cancelled).toBe(true);

    const invalid = streamFromChunks(['{"ok":1}\nnot-json\n{"ok":2}\n']);
    await expect(collect(parseNDJSONStream(invalid))).rejects.toBeInstanceOf(ValidationError);

    const ignored = streamFromChunks(['{"ok":1}\nnot-json\n{"ok":2}\n']);
    expect(await collect(parseNDJSONStream(ignored, { ignoreInvalidLines: true }))).toEqual([
      { ok: 1 },
      { ok: 2 }
    ]);

    const overMax = streamFromChunks(["1\n2\n3\n"]);
    await expect(collect(parseNDJSONStream(overMax, { maxEvents: 2 }))).rejects.toBeInstanceOf(
      SecurityError
    );
  });
});

describe("client.sse and client.ndjson", () => {
  it("sets Accept headers, validates res.ok even with custom validateStatus, and forwards signal", async () => {
    const seen: Request[] = [];
    const client = createClient({
      baseURL: "https://api.example.com",
      validateStatus: () => true,
      transport: async (req) => {
        seen.push(req);
        if (req.url.endsWith("/sse")) {
          return new Response(streamFromChunks(["data: token1\n\ndata: [DONE]\n\n"]), {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          });
        }
        if (req.url.endsWith("/ndjson")) {
          return new Response(streamFromChunks(['{"id":1}\n{"id":2}']), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" }
          });
        }
        if (req.url.endsWith("/401")) {
          return new Response("nope", { status: 401 });
        }
        return new Response("boom", { status: 503 });
      }
    });

    const sseEvents = await collect(client.sse("/sse", { method: "POST", body: { stream: true } }));
    expect(sseEvents).toEqual([{ data: "token1" }]);
    expect(seen[0]!.headers.get("accept")).toBe("text/event-stream");
    expect(seen[0]!.method).toBe("POST");

    const ndjsonRows = await collect(client.ndjson<{ id: number }>("/ndjson"));
    expect(ndjsonRows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(seen[1]!.headers.get("accept")).toBe("application/x-ndjson");

    await expect(collect(client.sse("/401"))).rejects.toBeInstanceOf(ClientError);
    await expect(collect(client.ndjson("/503"))).rejects.toBeInstanceOf(ServerError);
  });

  it("forwards AbortSignal to SSE/NDJSON stream reading and cancels on abort", async () => {
    let cancelled = false;
    const ac = new AbortController();
    const client = createClient({
      timeout: 5000,
      transport: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode("data: chunk\n\n"));
            },
            cancel() {
              cancelled = true;
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
    });

    const items: string[] = [];
    await expect(
      (async () => {
        for await (const ev of client.sse("https://api.example.com/s", {
          signal: ac.signal,
          timeout: 0
        })) {
          items.push(ev.data);
          setTimeout(() => ac.abort(new Error("cancelled-by-caller")), 5);
        }
      })()
    ).rejects.toThrow("cancelled-by-caller");
    expect(items).toEqual(["chunk"]);
    expect(cancelled).toBe(true);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const hangingBody = (onCancel: () => void, first?: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (first) controller.enqueue(new TextEncoder().encode(first));
    },
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      onCancel();
    }
  });

const trickle = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i >= bytes.length) return c.close();
      // 1-byte views of a large backing buffer (what a trickling server looks like)
      const backing = new Uint8Array(4096);
      backing[0] = bytes[i++]!;
      c.enqueue(backing.subarray(0, 1));
    }
  });
};

describe("streamed bodies and signals", () => {
  it("aborting after the headers arrived still aborts the fetch when a timeout is set", async () => {
    let transportSignal: AbortSignal | undefined;
    const client = createClient({
      timeout: 5000,
      transport: async (req) => {
        transportSignal = req.signal;
        return new Response(
          hangingBody(() => {}),
          { status: 200 }
        );
      }
    });
    const controller = new AbortController();
    const res = await client.stream("https://x.test/", { signal: controller.signal });
    expect(res.data).toBeInstanceOf(ReadableStream);
    expect(transportSignal!.aborted).toBe(false);
    controller.abort();
    expect(transportSignal!.aborted).toBe(true);
  });

  it("detaches the listener once the stream is fully read", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const client = createClient({
      timeout: 5000,
      transport: async () => new Response("hello", { status: 200 })
    });
    const res = await client.stream("https://x.test/", { signal: controller.signal });
    expect(remove).not.toHaveBeenCalled();
    expect(await new Response(res.data).text()).toBe("hello");
    expect(remove).toHaveBeenCalled();
  });

  it("client.sse supports POST bodies (LLM streaming APIs)", async () => {
    let seen: Request | undefined;
    const client = createClient({
      transport: async (req) => {
        seen = req;
        return new Response('data: {"delta":"Hi"}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" }
        });
      }
    });
    const events: string[] = [];
    for await (const evt of client.sse("https://llm.test/v1/chat", {
      method: "POST",
      body: { stream: true }
    })) {
      events.push(evt.data);
    }
    expect(events).toEqual(['{"delta":"Hi"}']);
    expect(seen!.method).toBe("POST");
    expect(seen!.headers.get("accept")).toBe("text/event-stream");
    expect(await seen!.text()).toBe('{"stream":true}');
  });
});

describe("robustness", () => {
  it("1-byte chunks do not keep their backing buffers alive", async () => {
    const line = "x".repeat(64 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    let peak = 0;
    const events: string[] = [];
    for await (const ev of parseSSEStream(trickle(`data: ${line}\n\n`))) {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
      events.push(ev.data);
    }
    expect(events[0]).toHaveLength(line.length);
    // 64 KiB of 1-byte views over 4 KiB buffers used to retain ~256 MiB (garbage aside)
    expect(peak).toBeLessThan(128 * 1024 * 1024);
    const rows: unknown[] = [];
    for await (const row of parseNDJSONStream(trickle('{"a":1}\n{"b":2}'))) rows.push(row);
    expect(rows).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("retry in a block without data is reported on the next event", async () => {
    const out: unknown[] = [];
    for await (const ev of parseSSEStream(trickle("retry: 3000\n\ndata: x\n\n"))) out.push(ev);
    expect(out).toEqual([{ data: "x", retry: 3000 }]);
  });

  it("sse() on a 5xx with an endless body rejects without reading the body", async () => {
    const client = createClient({
      transport: async () =>
        new Response(
          new ReadableStream({
            pull: async (c) => {
              await new Promise((r) => setTimeout(r, 10));
              c.enqueue(new TextEncoder().encode(": keepalive\n"));
            }
          }),
          { status: 500, headers: { "content-type": "text/event-stream" } }
        )
    });
    const started = Date.now();
    await expect(
      (async () => {
        for await (const _ of client.sse("https://api.test/sse")) void _;
      })()
    ).rejects.toBeInstanceOf(ServerError);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("parser performance", () => {
  it("lines inside one chunk are not copied (no per-line allocation)", async () => {
    const text = 'data: {"token":"hi"}\n\n'.repeat(10_000);
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 65536) c.enqueue(bytes.subarray(i, i + 65536));
        c.close();
      }
    });
    const spy = vi.spyOn(Uint8Array.prototype, "set");
    let count = 0;
    try {
      for await (const _ of parseSSEStream(stream)) count++;
    } finally {
      const copies = spy.mock.calls.length;
      spy.mockRestore();
      // only lines that span a chunk boundary are copied (a handful), not one copy per line
      expect(copies).toBeLessThan(100);
    }
    expect(count).toBe(10_000);
  });
});

describe("abort during a read", () => {
  it("SSE: abort during a pending read rejects at once, later reads too", async () => {
    const ac = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new TextEncoder().encode("data: 1\n\n")),
      cancel: () => void (cancelled = true)
    });
    const it_ = parseSSEStream(body, { signal: ac.signal })[Symbol.asyncIterator]();
    expect((await it_.next()).value.data).toBe("1");
    const pending = it_.next();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });
});
