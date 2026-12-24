/**
 * AI agent / LLM app recipe (Node.js 18+; Node 18 is EOL, covered by a runtime smoke test in CI):
 * - `fetch_url` tool with SSRF checks, default DNS check, content-type allowlist, hard deadline
 *   and structured errors (`returnErrors: true`) the model can read
 * - tool definitions for Anthropic, OpenAI, the Vercel AI SDK and MCP
 * - streaming an LLM response over SSE with a "stop generating" AbortController
 * - a tenant API client that can never leak its token to another host or path
 *
 * The demo at the bottom runs offline (`createMockTransport` + a simulated resolver).
 * `undici` is only needed for the optional connect-time guard: npm i undici
 *
 *   node examples/ai-agent-safe-fetch.ts
 */

import { pathToFileURL } from "node:url";
import type { SafeFetchToolOptions, StandardSchemaV1 } from "advanced-client-fetch";
import {
  createClient,
  createMockTransport,
  createSafeFetchTool,
  createSafeLookup,
  isSafeFetchToolError,
  toAISDKTool,
  toAnthropicTool,
  toOpenAITool
} from "advanced-client-fetch";

// 1. fetch_url tool ---------------------------------------------------------------------
// On Node.js / Bun / Deno every hostname (initial URL and each redirect hop) is resolved and every
// address must be public: `http://localtest.me/` (-> 127.0.0.1) is blocked without extra options.
// Opt out with `resolveHost: false`; pass your own `resolveHost` to customise.
export function createFetchUrlTool(extra: SafeFetchToolOptions = {}) {
  return createSafeFetchTool({
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 15_000, // covers headers AND body
    maxChars: 20_000,
    allowedContentTypes: ["text/", "application/json", "application/xml"],
    returnErrors: true, // { url, error: { code, message } } instead of exceptions
    ...extra
  });
}

// Optional: close the DNS-rebinding window by checking the address the socket really connects to.
export async function createRebindingSafeFetchUrlTool() {
  const { Agent } = await import("undici");
  return createFetchUrlTool({
    fetchOptions: { dispatcher: new Agent({ connect: { lookup: createSafeLookup() } }) }
  });
}

export const fetchUrl = createFetchUrlTool();

// 2. Register it with a model provider -------------------------------------------------
export const anthropicTools = [toAnthropicTool(fetchUrl)]; // { name, description, input_schema }
export const openaiTools = [toOpenAITool(fetchUrl, { strict: true })]; // { type: 'function', function }
// Vercel AI SDK: `import { jsonSchema } from 'ai'` and pass it as the 2nd argument
export const aiSdkTools = { fetch_url: toAISDKTool(fetchUrl /*, jsonSchema */) };
// MCP: register { name, description, inputSchema } of `fetchUrl` as-is and call execute().

export async function runToolCall(input: { url: string }, abortSignal?: AbortSignal) {
  const result = await fetchUrl.execute(input, { abortSignal });
  // Both shapes are JSON-serialisable: send them back to the model as the tool result
  return isSafeFetchToolError(result) ? { is_error: true, ...result } : result;
}

// 3. Streaming an LLM response ---------------------------------------------------------
export async function streamAnswer(prompt: string, stop: AbortController) {
  const llm = createClient({
    baseURL: "https://api.anthropic.com",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01"
    }
  });
  let text = "";
  for await (const evt of llm.sse("/v1/messages", {
    method: "POST",
    body: {
      model: "claude-sonnet-5-6",
      max_tokens: 1024,
      stream: true,
      messages: [{ role: "user", content: prompt }]
    },
    signal: stop.signal, // stop.abort() cancels the download at any point
    maxEventBytes: 1024 * 1024,
    maxEvents: 10_000
  })) {
    if (evt.event === "content_block_delta") {
      text += JSON.parse(evt.data).delta?.text ?? "";
    }
  }
  return text;
}

// 4. Tenant API client: user-controlled paths stay below baseURL, responses are validated --
const Invoice: StandardSchemaV1<unknown, { id: string; total: number }> = {
  "~standard": {
    version: 1,
    vendor: "example",
    validate: (value: any) =>
      typeof value?.id === "string" && typeof value?.total === "number"
        ? { value: { id: value.id, total: value.total } }
        : { issues: [{ message: "Invalid invoice" }] }
  }
}; // in real code: a Zod / Valibot / ArkType schema

export function createTenantApi(transport?: ReturnType<typeof createMockTransport>) {
  return createClient({
    baseURL: "https://billing.example.com/api",
    headers: { authorization: `Bearer ${process.env.BILLING_TOKEN ?? "demo-token"}` },
    // 'https://evil.test' -> https://billing.example.com/api/https://evil.test
    // '//evil.test'       -> https://billing.example.com/api/evil.test
    // '../admin'          -> ValidationError (the path must stay below /api)
    allowAbsoluteUrls: false,
    transport
  });
}

// Offline demo ---------------------------------------------------------------------------
async function demo() {
  const web = createMockTransport([
    {
      url: "https://docs.example.com/",
      reply: {
        headers: { "content-type": "text/html" },
        body: "<h1>Docs</h1><script>track()</script><p>Hello</p>"
      }
    },
    {
      url: "https://docs.example.com/report.pdf",
      reply: { headers: { "content-type": "application/pdf" }, body: "%PDF-1.7" }
    }
  ]);
  // Simulated DNS so the demo needs no network: localtest.me points at loopback, like the real record
  const tool = createFetchUrlTool({
    transport: web,
    resolveHost: async (host) => (host === "localtest.me" ? ["127.0.0.1"] : ["93.184.215.14"])
  });

  for (const url of [
    "https://docs.example.com/",
    "https://docs.example.com/report.pdf",
    "http://localtest.me:8080/admin",
    "http://169.254.169.254/latest/meta-data/",
    "not a url"
  ]) {
    const result = await tool.execute({ url });
    console.log(
      url,
      "->",
      isSafeFetchToolError(result) ? result.error.code : JSON.stringify(result.text)
    );
  }

  const api = createTenantApi(
    createMockTransport([
      { url: /\/api\/invoices\/1$/, reply: { body: { id: "inv_1", total: 42 } } }
    ])
  );
  console.log("invoice:", (await api.get("invoices/1", { schema: Invoice })).data);
  for (const path of ["../admin", "%2e%2e/admin"]) {
    await api.get(path).catch((error: Error) => console.log(path, "->", error.name));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await demo();
