import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNodeDnsResolver,
  createSafeFetchTool,
  isSafeFetchToolError,
  SecurityError as SecErr,
  SecurityError,
  stripHtmlToText,
  toAISDKTool,
  toAnthropicTool,
  toOpenAITool,
  ValidationError
} from "../index";

const mockLookup = vi.fn();

vi.mock("node:dns/promises", () => ({
  lookup: (...args: unknown[]) => mockLookup(...args)
}));

afterEach(() => {
  vi.useRealTimers();
  mockLookup.mockReset();
  // createSafeFetchTool resolves DNS by default on Node: answer with a public address
  mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});

describe("createNodeDnsResolver", () => {
  it("calls lookup(hostname, { all: true, verbatim: true }) and returns all addresses", async () => {
    mockLookup.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }
    ]);

    const resolve = createNodeDnsResolver();
    const addresses = await resolve("Example.COM.");
    expect(addresses).toEqual(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
    expect(mockLookup).toHaveBeenCalledWith("example.com", { all: true, verbatim: true });
  });

  it("defaults to ttlMs: 0 (no caching) and supports TTL cache with maxEntries eviction", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);

    mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const noCache = createNodeDnsResolver();
    await noCache("a.example.com");
    await noCache("a.example.com");
    expect(mockLookup).toHaveBeenCalledTimes(2);

    mockLookup.mockClear();
    const cached = createNodeDnsResolver({ ttlMs: 500, maxEntries: 2 });
    const first = await cached("a.example.com");
    first.push("mutated"); // returned copy must not pollute cache
    expect(await cached("a.example.com.")).toEqual(["93.184.216.34"]);
    expect(mockLookup).toHaveBeenCalledTimes(1);

    await cached("b.example.com");
    await cached("c.example.com"); // evicts a.example.com
    expect(mockLookup).toHaveBeenCalledTimes(3);

    await cached("a.example.com"); // evicted -> lookup again
    expect(mockLookup).toHaveBeenCalledTimes(4);

    vi.advanceTimersByTime(600); // expire cache
    await cached("a.example.com");
    expect(mockLookup).toHaveBeenCalledTimes(5);
  });

  it("does not cache rejected DNS lookups", async () => {
    mockLookup
      .mockRejectedValueOnce(new Error("ENOTFOUND"))
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);

    const resolve = createNodeDnsResolver({ ttlMs: 5000 });
    await expect(resolve("flaky.example.com")).rejects.toThrow("ENOTFOUND");
    expect(await resolve("flaky.example.com")).toEqual(["93.184.216.34"]);
    expect(mockLookup).toHaveBeenCalledTimes(2);
  });
});

describe("stripHtmlToText", () => {
  it("strips scripts, styles, noscript, comments, and tags, decodes entities once, and collapses whitespace", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <style>.hidden { display: none; }</style>
          <script type="text/javascript">window.secret = "x > y";</script>
          <noscript>Enable JS</noscript>
        </head>
        <body>
          <!-- secret comment -->
          <h1>Hello &amp; Welcome</h1>
          <p data-attr="1 > 0">Tom &amp; Jerry &lt;3&gt; &#169; &#x2014; &quot;quoted&quot; &amp;lt;script&amp;gt;</p>
          <div>Line 1<br/>Line 2</div>
          <span>1 < 2</span>
        </body>
      </html>
    `;
    const text = stripHtmlToText(html);
    expect(text).not.toContain("display: none");
    expect(text).not.toContain("window.secret");
    expect(text).not.toContain("Enable JS");
    expect(text).not.toContain("secret comment");
    expect(text).toContain("Hello & Welcome");
    expect(text).toContain('Tom & Jerry <3> © — "quoted" &lt;script&gt;');
    expect(text).toContain("Line 1\nLine 2");
    expect(text).toContain("1 < 2");
  });

  it("handles unclosed script/style tags and malformed inputs in linear time", () => {
    const adversarial = "<script>".repeat(2000) + "hidden payload";
    expect(stripHtmlToText(adversarial)).toBe("");
    expect(stripHtmlToText("<p>ok</p><!-- unclosed comment")).toBe("ok");
    expect(stripHtmlToText("&#999999999;")).toBe("\ufffd");
    expect(stripHtmlToText("&toString; &constructor; &valueOf; &__proto__;")).toBe(
      "&toString; &constructor; &valueOf; &__proto__;"
    );
  });
});

describe("createSafeFetchTool", () => {
  it("exposes agent tool metadata and extracts clean text with truncation and byte counts", async () => {
    const tool = createSafeFetchTool({
      maxChars: 12,
      transport: async (req) => {
        if (req.url === "https://docs.example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://docs.example.com/page" }
          });
        }
        return new Response(
          "<html><body><script>evil()</script><p>Hello World! Extra text here.</p></body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" }
          }
        );
      }
    });

    expect(tool.name).toBe("fetch_url");
    expect(tool.inputSchema.required).toEqual(["url"]);

    const result = await tool.execute({ url: "https://docs.example.com/start" });
    expect(result.url).toBe("https://docs.example.com/page");
    expect(result.status).toBe(200);
    expect(result.contentType).toContain("text/html");
    expect(result.text).toBe("Hello World!");
    expect(result.truncated).toBe(true);
    expect(result.bytesRead).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it("blocks SSRF targets, DNS rebinding via resolveHost, invalid inputs, and oversized responses", async () => {
    const transport = vi.fn(async (req: Request) => {
      if (req.url.endsWith("/huge")) {
        return new Response("a".repeat(100), { status: 200 });
      }
      if (req.url.endsWith("/404")) {
        return new Response("missing", {
          status: 404,
          headers: { "content-type": "text/plain" }
        });
      }
      return new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });

    const tool = createSafeFetchTool({
      maxBytes: 50,
      resolveHost: async (host) =>
        host === "rebind.example.com" ? ["169.254.169.254"] : ["93.184.216.34"],
      transport
    });

    await expect(tool.execute({ url: "" })).rejects.toBeInstanceOf(ValidationError);
    await expect(tool.execute({ url: "http://127.0.0.1/admin" })).rejects.toBeInstanceOf(
      SecurityError
    );
    await expect(tool.execute({ url: "https://rebind.example.com/" })).rejects.toBeInstanceOf(
      SecurityError
    );
    await expect(tool.execute({ url: "https://api.example.com/huge" })).rejects.toBeInstanceOf(
      SecurityError
    );

    const notFound = await tool.execute({ url: "https://api.example.com/404" });
    expect(notFound).toMatchObject({
      status: 404,
      text: "missing",
      truncated: false,
      bytesRead: 7
    });

    const jsonRes = await tool.execute({ url: "https://api.example.com/data" });
    expect(jsonRes).toMatchObject({
      status: 200,
      text: '{"ok":true}',
      truncated: false,
      bytesRead: 11
    });

    const zeroCharsTool = createSafeFetchTool({
      maxChars: 0,
      transport: async () =>
        new Response("hello world", { status: 200, headers: { "content-type": "text/plain" } })
    });
    expect(await zeroCharsTool.execute({ url: "https://api.example.com/z" })).toMatchObject({
      text: "",
      truncated: true
    });

    const negCharsTool = createSafeFetchTool({
      maxChars: -5,
      transport: async () =>
        new Response("hello world", { status: 200, headers: { "content-type": "text/plain" } })
    });
    expect(await negCharsTool.execute({ url: "https://api.example.com/n" })).toMatchObject({
      text: "hello world",
      truncated: false
    });
  });
});

describe("createSafeFetchTool DNS default (second review pass)", () => {
  it("B3: resolves DNS by default on Node and blocks names that point at loopback", async () => {
    mockLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    let transportCalls = 0;
    const tool = createSafeFetchTool({
      transport: async () => {
        transportCalls++;
        return new Response("INTERNAL-SECRET");
      }
    });
    await expect(tool.execute({ url: "http://localtest.me/secret" })).rejects.toBeInstanceOf(
      SecurityError
    );
    expect(transportCalls).toBe(0);
    expect(mockLookup).toHaveBeenCalledWith("localtest.me", { all: true, verbatim: true });

    const optedOut = createSafeFetchTool({
      resolveHost: false,
      transport: async () => new Response("ok", { headers: { "content-type": "text/plain" } })
    });
    await expect(optedOut.execute({ url: "http://localtest.me/" })).resolves.toMatchObject({
      text: "ok"
    });
  });

  it("L3: keeps the pre-1.9 IP-literal check on Cloudflare Workers (no usable node:dns)", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    try {
      const fresh = await import("../agent/fetch-tool");
      mockLookup.mockClear();
      const tool = fresh.createSafeFetchTool({
        transport: async () => new Response("ok", { headers: { "content-type": "text/plain" } })
      });
      await expect(tool.execute({ url: "http://example.com/" })).resolves.toMatchObject({
        text: "ok"
      });
      expect(mockLookup).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("L3: also detects workerd by its WebSocketPair global (custom user agent)", async () => {
    vi.resetModules();
    vi.stubGlobal("WebSocketPair", function WebSocketPair() {});
    try {
      const fresh = await import("../agent/fetch-tool");
      mockLookup.mockClear();
      const tool = fresh.createSafeFetchTool({
        transport: async () => new Response("ok", { headers: { "content-type": "text/plain" } })
      });
      await expect(tool.execute({ url: "http://example.com/" })).resolves.toMatchObject({
        text: "ok"
      });
      expect(mockLookup).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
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

describe("deadline and tool formats", () => {
  it("timeoutMs covers the body: a server that stalls after the headers is aborted", async () => {
    let cancelled = false;
    const tool = createSafeFetchTool({
      resolveHost: async () => ["93.184.216.34"],
      timeoutMs: 80,
      transport: async () =>
        new Response(
          hangingBody(() => (cancelled = true), "partial"),
          {
            status: 200,
            headers: { "content-type": "text/plain" }
          }
        )
    });
    const started = Date.now();
    await expect(tool.execute({ url: "https://example.com/" })).rejects.toMatchObject({
      name: "TimeoutError"
    });
    expect(Date.now() - started).toBeLessThan(2000);
    await new Promise((r) => setTimeout(r, 10));
    expect(cancelled).toBe(true);
  });

  it("accepts a per-call abortSignal (Vercel AI SDK style)", async () => {
    const tool = createSafeFetchTool({
      resolveHost: async () => ["93.184.216.34"],
      transport: async () =>
        new Response(
          hangingBody(() => {}),
          { headers: { "content-type": "text/plain" } }
        )
    });
    const controller = new AbortController();
    const pending = tool.execute(
      { url: "https://example.com/" },
      { abortSignal: controller.signal }
    );
    setTimeout(() => controller.abort(new Error("user cancelled")), 20);
    await expect(pending).rejects.toThrow("user cancelled");
  });

  it("converts to Anthropic and OpenAI tool shapes", () => {
    const tool = createSafeFetchTool();
    expect(toAnthropicTool(tool)).toEqual({
      name: "fetch_url",
      description: tool.description,
      input_schema: tool.inputSchema
    });
    expect(toOpenAITool(tool, { strict: true })).toEqual({
      type: "function",
      function: {
        name: "fetch_url",
        description: tool.description,
        parameters: tool.inputSchema,
        strict: true
      }
    });
    expect(toOpenAITool(tool).function).not.toHaveProperty("strict");
  });
});

describe("text extraction", () => {
  it("ends comments and raw text where browsers do", () => {
    for (const comment of ["<!-->", "<!--->", "<!--x--!>", "<!-- a > b -->"]) {
      expect(stripHtmlToText(`<b>a</b>${comment}<b>b</b>`)).toBe("ab");
    }
    expect(stripHtmlToText("a<script/>secret()</script>b")).toBe("a b");
  });

  it("stripHtmlToText stays linear with many raw-text tags", () => {
    const html = "<script></script>".repeat(Math.ceil((2 * 1024 * 1024) / 17));
    const started = performance.now();
    expect(stripHtmlToText(html)).toBe("");
    expect(performance.now() - started).toBeLessThan(1500);
    expect(stripHtmlToText("a<SCRIPT>x</ScRiPt >b<style>y</style/x>c")).toBe("a b c");
  });

  it("unquoted apostrophes, closing tags with a slash, invalid code points", () => {
    expect(stripHtmlToText("<img alt=Don't src=x.png> Important <p>Second para</p>")).toBe(
      "Important\nSecond para"
    );
    expect(stripHtmlToText("<script>a</script/x>c")).toBe("c");
    expect(stripHtmlToText("a&#0;b&#55296;c")).toBe("a\ufffdb\ufffdc");
    expect(stripHtmlToText('<a href="x>y">link</a>')).toBe("link");
  });
});

describe("errors, content types and AI SDK shape", () => {
  it("returnErrors gives structured, address-free errors; allowedContentTypes; domain aliases", async () => {
    const tool = createSafeFetchTool({
      returnErrors: true,
      resolveHost: async () => ["10.1.2.3"],
      transport: async () => new Response("x")
    });
    const blocked = await tool.execute({ url: "https://internal.example/" });
    expect(isSafeFetchToolError(blocked)).toBe(true);
    if (isSafeFetchToolError(blocked)) {
      expect(blocked.error.code).toBe("url_not_allowed");
      expect(blocked.error.message).not.toMatch(/10\.1\.2\.3/);
    }
    expect(await tool.execute({ url: "" })).toMatchObject({ error: { code: "invalid_input" } });

    const typed = createSafeFetchTool({
      returnErrors: true,
      resolveHost: false,
      allowedContentTypes: ["text/"],
      allowedDomains: ["example.com"],
      transport: async () =>
        new Response(new Uint8Array(4), { headers: { "content-type": "application/octet-stream" } })
    });
    expect(await typed.execute({ url: "https://example.com/file" })).toMatchObject({
      error: { code: "unsupported_content_type" }
    });
    expect(await typed.execute({ url: "https://other.test/" })).toMatchObject({
      error: { code: "url_not_allowed" }
    });

    const throwing = createSafeFetchTool({
      resolveHost: false,
      transport: async () => new Response("x")
    });
    await expect(throwing.execute({ url: "http://127.0.0.1/" })).rejects.toBeInstanceOf(SecErr);
  });

  it("toAISDKTool wraps schema and forwards abortSignal", async () => {
    let got: AbortSignal | undefined;
    const ai = toAISDKTool(
      {
        name: "t",
        description: "d",
        inputSchema: { type: "object" },
        execute: async (_i: { url: string }, o) => {
          got = o?.abortSignal;
          return 1;
        }
      },
      (schema) => ({ wrapped: schema })
    );
    expect(ai.inputSchema).toEqual({ wrapped: { type: "object" } });
    const c = new AbortController();
    await ai.execute({ url: "x" }, { abortSignal: c.signal });
    expect(got).toBe(c.signal);
  });

  it("returnErrors redaction stays fast on hostile messages", async () => {
    const { toSafeFetchToolError } = await import("../index");
    const started = Date.now();
    toSafeFetchToolError(new Error("a:".repeat(100_000) + "f".repeat(100_000)), "x");
    expect(Date.now() - started).toBeLessThan(200);
    expect(
      toSafeFetchToolError(new Error("connect to 10.0.0.1 and fe80::1 failed"), "x").error.message
    ).not.toMatch(/10\.0\.0\.1|fe80/);
  });
});

describe("tool formats fit the official SDKs", () => {
  it("is assignable to their tool types without a cast (checked by `pnpm typecheck`)", () => {
    // The relevant parts of `openai`, `@anthropic-ai/sdk` and `@ai-sdk/provider-utils`
    interface AnthropicTool {
      name: string;
      input_schema: { type: "object"; required?: string[] | null; [key: string]: unknown };
    }
    interface ResponsesTool {
      type: "function";
      name: string;
      parameters: { [key: string]: unknown } | null;
      strict: boolean | null;
    }
    interface SdkSchema {
      jsonSchema: unknown;
    }
    const tool = createSafeFetchTool({ resolveHost: false });
    const anthropic: AnthropicTool = toAnthropicTool(tool);
    const responses: ResponsesTool = {
      type: "function",
      ...toOpenAITool(tool).function,
      strict: true
    };
    const aiSdk: { inputSchema: SdkSchema } = toAISDKTool(
      tool,
      (schema): SdkSchema => ({ jsonSchema: schema })
    );
    expect(anthropic.input_schema.type).toBe("object");
    expect(responses.parameters).toEqual(tool.inputSchema);
    expect(aiSdk.inputSchema.jsonSchema).toBe(tool.inputSchema);
  });
});
