/**
 * Bounded Server-Sent Events (SSE) and NDJSON streaming parsers.
 * Byte and event limits protect callers (including LLM/AI agent streams) against unbounded memory
 * use on malformed or infinite streams.
 */

export { type NDJSONParseOptions, parseNDJSONStream } from "./ndjson";
export { parseSSEStream, type SSEEvent, type SSEParseOptions } from "./sse";
