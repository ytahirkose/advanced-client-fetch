/** Any tool shaped like `{ name, description, inputSchema }` (MCP tool definition shape) */
export interface ToolDefinitionLike {
  name: string;
  description: string;
  inputSchema: object;
}

/** Tool definition in the Anthropic Messages API shape (`tools: [...]`) */
export interface AnthropicToolDefinition {
  name: string;
  description: string;
  input_schema: { type: "object"; [key: string]: unknown };
}

/** Tool definition in the OpenAI Chat Completions `tools: [...]` shape */
export interface OpenAIToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
  };
}

/**
 * Convert a tool (e.g. from {@link createSafeFetchTool}) to the Anthropic Messages API `tools`
 * entry shape. The MCP tool shape (`{ name, description, inputSchema }`) is the tool itself.
 *
 * @example
 * ```ts
 * const fetchUrl = createSafeFetchTool();
 * await anthropic.messages.create({ model, max_tokens: 1024, messages, tools: [toAnthropicTool(fetchUrl)] });
 * // on a tool_use block: const result = await fetchUrl.execute(block.input);
 * ```
 */
export function toAnthropicTool(tool: ToolDefinitionLike): AnthropicToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema as AnthropicToolDefinition["input_schema"]
  };
}

/**
 * Convert a tool (e.g. from {@link createSafeFetchTool}) to the OpenAI Chat Completions `tools`
 * entry shape (`{ type: 'function', function: { name, description, parameters } }`).
 * Pass `strict: true` only when the schema satisfies OpenAI strict-mode rules (the built-in
 * `fetch_url` schema does). The Responses API has a flat shape: `{ type: 'function', ...toOpenAITool(tool).function }`.
 */
export function toOpenAITool(
  tool: ToolDefinitionLike,
  options: { strict?: boolean } = {}
): OpenAIToolDefinition {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema as Record<string, unknown>,
      ...(options.strict !== undefined ? { strict: options.strict } : {})
    }
  };
}

/** Tool object in the Vercel AI SDK `tool()` shape (`{ description, inputSchema, execute }`). */
export interface AISDKToolLike<Input, Output, Schema = unknown> {
  description: string;
  inputSchema: Schema;
  execute: (input: Input, options?: { abortSignal?: AbortSignal }) => Promise<Output>;
}

/**
 * Adapt a tool (e.g. {@link createSafeFetchTool}) to the Vercel AI SDK without adding a dependency:
 * pass the SDK's own `jsonSchema` helper so the schema is wrapped the way your SDK version expects.
 *
 * @example
 * import { jsonSchema, generateText } from 'ai';
 * const tools = { fetch_url: toAISDKTool(createSafeFetchTool({ returnErrors: true }), jsonSchema) };
 */
export function toAISDKTool<Input, Output, Schema = unknown>(
  tool: ToolDefinitionLike & {
    execute: (
      input: Input,
      options?: { abortSignal?: AbortSignal; signal?: AbortSignal }
    ) => Promise<Output>;
  },
  jsonSchema: (schema: any) => Schema = (schema) => schema
): AISDKToolLike<Input, Output, Schema> {
  return {
    description: tool.description,
    inputSchema: jsonSchema(tool.inputSchema),
    execute: (input, options) => tool.execute(input, { abortSignal: options?.abortSignal })
  };
}
