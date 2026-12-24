/**
 * Bounded Server-Sent Events parser
 */

import { SecurityError } from "../errors";
import { readChunks } from "./chunks";
import { DEFAULT_MAX_BYTES, LineReader, normalizeLimit } from "./line-reader";

export interface SSEEvent {
  /** Event payload (`data:` lines joined by `\n`) */
  data: string;
  /** Event name (`event:` field, if specified) */
  event?: string;
  /** Event ID (`id:` field, if specified; values containing NUL are ignored per spec) */
  id?: string;
  /** Reconnection delay in ms (`retry:` field, if valid non-negative integer) */
  retry?: number;
}

export interface SSEParseOptions {
  /** Maximum bytes buffered per event or line before throwing SecurityError (default: 1048576 / 1 MiB) */
  maxEventBytes?: number;
  /** Maximum number of events yielded before throwing SecurityError (default: unlimited) */
  maxEvents?: number;
  /** AbortSignal to cancel reading the stream */
  signal?: AbortSignal;
  /** Stop cleanly without yielding when receiving `data: [DONE]` (default: true) */
  stopOnDone?: boolean;
}

const BYTE_COLON = 0x3a;

/** Collects the fields of the current event (the EventSource processing model). */
class EventBuilder {
  private data: string[] = [];
  private event: string | undefined;
  /** Stays in effect for all later events */
  private id: string | undefined;
  private retry: number | undefined;

  add(line: string): void {
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") this.data.push(value);
    else if (field === "event") this.event = value;
    else if (field === "id" && !value.includes("\0")) this.id = value;
    else if (field === "retry" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
      this.retry = Number(value);
    }
  }

  /** The finished event. `undefined` for a block without data, whose `retry:` is kept (spec). */
  dispatch(): SSEEvent | undefined {
    const { event, retry } = this;
    this.event = undefined;
    if (this.data.length === 0) return undefined;
    const data = this.data.join("\n");
    this.data = [];
    this.retry = undefined;
    return {
      data,
      ...(event !== undefined ? { event } : {}),
      ...(this.id !== undefined ? { id: this.id } : {}),
      ...(retry !== undefined ? { retry } : {})
    };
  }
}

/**
 * Parse a Server-Sent Events (`text/event-stream`) `ReadableStream<Uint8Array>`.
 *
 * - Supports `data:`, `event:`, `id:`, `retry:`, comment lines (`:`), multi-line `data:`
 *   joined with `\n`, and `\r\n` / `\r` / `\n` line endings (including chunk-split `\r\n`).
 * - Enforces `maxEventBytes` (raw UTF-8 bytes per line and per accumulated event) before decoding.
 * - Stops cleanly on `data: [DONE]` when `stopOnDone` is `true` (default).
 * - Always cancels the reader and removes abort listeners on abort, early `break`, or error.
 */
export async function* parseSSEStream(
  stream: ReadableStream<Uint8Array>,
  options: SSEParseOptions = {}
): AsyncGenerator<SSEEvent> {
  const maxEventBytes = normalizeLimit(options.maxEventBytes, DEFAULT_MAX_BYTES);
  const maxEvents = normalizeLimit(options.maxEvents, Number.MAX_SAFE_INTEGER);
  const stopOnDone = options.stopOnDone !== false;

  const lines = new LineReader();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const builder = new EventBuilder();
  let eventBytes = 0;
  let eventCount = 0;

  /** Comments are not kept, so only their own length counts. */
  const assertWithinLimit = (lineBytes: number, isComment: boolean) => {
    if ((isComment ? 0 : eventBytes) + lineBytes > maxEventBytes) {
      throw new SecurityError(
        `SSE event exceeded maxEventBytes limit of ${maxEventBytes} bytes`,
        "size"
      );
    }
  };

  for await (const chunk of readChunks(stream, options.signal)) {
    lines.push(chunk);
    for (let line = lines.next(); line; line = lines.next()) {
      if (line.byteLength > 0) {
        const isComment = line[0] === BYTE_COLON;
        assertWithinLimit(line.byteLength, isComment);
        if (!isComment) {
          eventBytes += line.byteLength;
          builder.add(decoder.decode(line));
        }
        continue;
      }

      eventBytes = 0;
      const event = builder.dispatch();
      if (!event) continue;
      if (stopOnDone && event.data === "[DONE]") return;
      if (eventCount >= maxEvents) {
        throw new SecurityError(`SSE stream exceeded maxEvents limit of ${maxEvents}`, "size");
      }
      eventCount++;
      yield event;
    }
    assertWithinLimit(lines.pendingBytes, lines.pendingFirstByte === BYTE_COLON);
  }
}
