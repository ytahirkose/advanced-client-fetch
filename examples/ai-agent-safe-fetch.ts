/**
 * AI agent / LLM app recipe (Node.js 18+):
 * - fetch_url tool with SSRF checks, connect-time DNS-rebinding guard and a hard deadline
 * - tool definitions for Anthropic, OpenAI and MCP
 * - streaming an LLM response over SSE with a "stop generating" AbortController
 * - a tenant API client that can never leak its token to another host
 *
 * `undici` is only needed for the DNS-rebinding guard: npm i undici
 */
import { Agent } from 'undici';
import {
  createClient,
  createNodeDnsResolver,
  createSafeFetchTool,
  createSafeLookup,
  toAnthropicTool,
  toOpenAITool,
  isSecurityError,
  type StandardSchemaV1
} from 'advanced-client-fetch';

// 1. fetch_url tool ---------------------------------------------------------------
export const fetchUrl = createSafeFetchTool({
  resolveHost: createNodeDnsResolver(), // early, friendly rejection of private targets
  fetchOptions: {
    // authoritative check on the address the socket actually connects to
    dispatcher: new Agent({ connect: { lookup: createSafeLookup() } })
  },
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 15_000, // covers headers AND body
  maxChars: 20_000
});

export const anthropicTools = [toAnthropicTool(fetchUrl)];
export const openaiTools = [toOpenAITool(fetchUrl, { strict: true })];
// MCP: register { name, description, inputSchema } of `fetchUrl` as-is.

export async function runToolCall(input: { url: string }, abortSignal?: AbortSignal) {
  try {
    return await fetchUrl.execute(input, { abortSignal });
  } catch (error) {
    // Return errors to the model as data instead of crashing the agent loop
    return { error: isSecurityError(error) ? `Blocked: ${(error as Error).message}` : String(error) };
  }
}

// 2. Streaming an LLM response ---------------------------------------------------------
export async function streamAnswer(prompt: string, stop: AbortController) {
  const llm = createClient({
    baseURL: 'https://api.anthropic.com',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': '2023-06-01'
    }
  });
  let text = '';
  for await (const evt of llm.sse('/v1/messages', {
    method: 'POST',
    body: {
      model: 'claude-sonnet-5-5',
      max_tokens: 1024,
      stream: true,
      messages: [{ role: 'user', content: prompt }]
    },
    signal: stop.signal, // stop.abort() cancels the download at any point
    maxEventBytes: 1024 * 1024
  })) {
    if (evt.event === 'content_block_delta') {
      text += JSON.parse(evt.data).delta?.text ?? '';
    }
  }
  return text;
}

// 3. Tenant API client: user-controlled paths stay on baseURL, responses are validated ----
const Invoice: StandardSchemaV1<unknown, { id: string; total: number }> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate: (value: any) =>
      typeof value?.id === 'string' && typeof value?.total === 'number'
        ? { value: { id: value.id, total: value.total } }
        : { issues: [{ message: 'Invalid invoice' }] }
  }
}; // in real code: a Zod / Valibot / ArkType schema

export const tenantApi = createClient({
  baseURL: 'https://billing.example.com/api',
  headers: { authorization: `Bearer ${process.env.BILLING_TOKEN ?? ''}` },
  allowAbsoluteUrls: false // 'https://evil.test' -> https://billing.example.com/api/https://evil.test
});

export async function getInvoice(pathFromUser: string) {
  const { data } = await tenantApi.get<{ id: string; total: number }>(pathFromUser, { schema: Invoice });
  return data;
}
