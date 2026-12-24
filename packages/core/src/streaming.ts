/**
 * Bounded Server-Sent Events (SSE) and NDJSON streaming parsers.
 * Enforces byte and event limits to protect callers (including LLM/AI agent streams)
 * against unbounded memory consumption on malformed or infinite streams.
 */

import { AdvancedClientFetchAbortError, SecurityError, ValidationError } from './errors';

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

export interface NDJSONParseOptions {
  /** Maximum bytes allowed per JSON line before throwing SecurityError (default: 1048576 / 1 MiB) */
  maxLineBytes?: number;
  /** Maximum number of JSON records yielded before throwing SecurityError (default: unlimited) */
  maxEvents?: number;
  /** AbortSignal to cancel reading the stream */
  signal?: AbortSignal;
  /** Skip lines that fail JSON.parse instead of throwing ValidationError (default: false) */
  ignoreInvalidLines?: boolean;
}

const DEFAULT_MAX_BYTES = 1024 * 1024;
const BYTE_CR = 0x0d;
const BYTE_LF = 0x0a;
const BYTE_COLON = 0x3a;
const BYTE_SPACE = 0x20;
const BOM_0 = 0xef;
const BOM_1 = 0xbb;
const BOM_2 = 0xbf;

function createStreamAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new AdvancedClientFetchAbortError(
    typeof reason === 'string' ? reason : 'Stream aborted',
    'aborted',
    signal
  );
}

/**
 * Bytes of the current line. A line that lies within one network chunk is returned as a zero-copy
 * view; only a line that spans chunks is copied into a reusable growable buffer. So at most one
 * chunk is ever retained through a view (tiny trickled chunks cannot pin their backing buffers),
 * and the common case allocates nothing per line. The returned bytes are valid until the next push.
 */
class LineBuffer {
  private single: Uint8Array | undefined;
  private buf = new Uint8Array(0);
  private len = 0;
  private copying = false;

  push(bytes: Uint8Array): void {
    if (!this.copying) {
      if (this.single === undefined) {
        this.single = bytes;
        return;
      }
      // Second piece: switch to copying (the first view is released here)
      const first = this.single;
      this.single = undefined;
      this.copying = true;
      this.len = 0;
      this.append(first);
    }
    this.append(bytes);
  }

  private append(bytes: Uint8Array): void {
    const needed = this.len + bytes.byteLength;
    if (needed > this.buf.byteLength) {
      const grown = new Uint8Array(Math.max(needed, this.buf.byteLength * 2, 256));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    this.buf.set(bytes, this.len);
    this.len = needed;
  }

  /** Bytes of the current line; the buffer starts empty again afterwards. */
  take(): Uint8Array {
    if (!this.copying) {
      const out = this.single ?? EMPTY_BYTES;
      this.single = undefined;
      return out;
    }
    const out = this.buf.subarray(0, this.len);
    this.copying = false;
    this.len = 0;
    // keep a moderate buffer for reuse; drop very large ones
    if (this.buf.byteLength > 64 * 1024) this.buf = new Uint8Array(0);
    return out;
  }
}

const EMPTY_BYTES = new Uint8Array(0);

function stripLeadingBOM(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength >= 3 && bytes[0] === BOM_0 && bytes[1] === BOM_1 && bytes[2] === BOM_2) {
    return bytes.subarray(3);
  }
  return bytes;
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new ValidationError(`Invalid stream limit: ${value}`, 'limit', value);
  }
  return Math.floor(value);
}

function parseField(line: string): [string, string] {
  const colonIdx = line.indexOf(':');
  if (colonIdx === -1) return [line, ''];
  const field = line.slice(0, colonIdx);
  let value = line.slice(colonIdx + 1);
  if (value.charCodeAt(0) === BYTE_SPACE) {
    value = value.slice(1);
  }
  return [field, value];
}

/**
 * `reader.read()` that rejects as soon as `signal` aborts. Only the read in progress is linked to
 * the signal: racing every read against one long-lived promise would keep every chunk of the
 * stream in memory until it ends.
 */
function createAbortableReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal
): { read: () => Promise<ReadableStreamReadResult<Uint8Array>>; cleanup: () => void } {
  if (!signal) {
    return { read: () => reader.read(), cleanup: () => {} };
  }
  let abortError: Error | undefined;
  let rejectRead: ((error: Error) => void) | undefined;
  const onAbort = () => {
    const err = createStreamAbortError(signal);
    abortError = err;
    // Reject before cancelling so the abort error deterministically wins over reader.read()
    // resolving with { done: true } on cancellation.
    rejectRead?.(err);
    rejectRead = undefined;
    reader.cancel(err).catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    read: () =>
      new Promise((resolve, reject) => {
        if (abortError) {
          reject(abortError);
          return;
        }
        rejectRead = reject;
        reader.read().then(
          (result) => {
            rejectRead = undefined;
            resolve(result);
          },
          (error) => {
            rejectRead = undefined;
            reject(error);
          }
        );
      }),
    cleanup: () => signal.removeEventListener('abort', onAbort)
  };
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
  const maxEvents =
    options.maxEvents !== undefined ? normalizeLimit(options.maxEvents, Infinity) : undefined;
  const signal = options.signal;
  const stopOnDone = options.stopOnDone !== false;

  if (signal?.aborted) {
    const err = createStreamAbortError(signal);
    await stream.cancel(err).catch(() => {});
    throw err;
  }

  const reader = stream.getReader();
  const abortable = createAbortableReader(reader, signal);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  let finished = false;
  let isFirstLine = true;
  let skipNextLF = false;
  const lineBuffer = new LineBuffer();
  let lineBytes = 0;
  let lineIsComment = false;
  let eventBytes = 0;

  let dataLines: string[] = [];
  let hasData = false;
  let eventType: string | undefined;
  let lastEventId: string | undefined;
  let retryMs: number | undefined;
  let eventCount = 0;

  const dispatchEvent = (): { done: boolean; event?: SSEEvent } => {
    eventBytes = 0;
    if (!hasData) {
      eventType = undefined;
      // `retry:` takes effect even in a block without data (EventSource spec): keep it and report
      // it on the next dispatched event.
      return { done: false };
    }
    const data = dataLines.join('\n');
    dataLines = [];
    hasData = false;

    const currentType = eventType;
    const currentRetry = retryMs;
    eventType = undefined;
    retryMs = undefined;

    if (stopOnDone && data === '[DONE]') {
      return { done: true };
    }

    if (maxEvents !== undefined && eventCount >= maxEvents) {
      throw new SecurityError(
        `SSE stream exceeded maxEvents limit of ${maxEvents}`,
        'size'
      );
    }

    const evt: SSEEvent = { data };
    if (currentType !== undefined) evt.event = currentType;
    if (lastEventId !== undefined) evt.id = lastEventId;
    if (currentRetry !== undefined) evt.retry = currentRetry;
    eventCount++;
    return { done: false, event: evt };
  };

  const processLine = (): { done: boolean; event?: SSEEvent } => {
    let rawLine = lineBuffer.take();
    const currentLineBytes = rawLine.byteLength;
    const wasComment = lineIsComment;
    lineBytes = 0;
    lineIsComment = false;

    if (isFirstLine) {
      rawLine = stripLeadingBOM(rawLine);
      isFirstLine = false;
    }

    if (rawLine.byteLength === 0) {
      return dispatchEvent();
    }

    if (wasComment) {
      return { done: false };
    }

    eventBytes += currentLineBytes;
    if (eventBytes > maxEventBytes) {
      throw new SecurityError(
        `SSE event exceeded maxEventBytes limit of ${maxEventBytes} bytes`,
        'size'
      );
    }

    const line = decoder.decode(rawLine);
    const [field, value] = parseField(line);

    switch (field) {
      case 'data':
        dataLines.push(value);
        hasData = true;
        break;
      case 'event':
        eventType = value;
        break;
      case 'id':
        if (!value.includes('\0')) {
          lastEventId = value;
        }
        break;
      case 'retry':
        if (/^\d+$/.test(value)) {
          const parsed = Number(value);
          if (Number.isSafeInteger(parsed) && parsed >= 0) {
            retryMs = parsed;
          }
        }
        break;
      default:
        // Ignore unknown fields per EventSource spec
        break;
    }

    return { done: false };
  };

  try {
    for (;;) {
      const { done, value } = await abortable.read();

      if (done) {
        finished = true;
        if (signal?.aborted) {
          throw createStreamAbortError(signal);
        }
        break;
      }

      if (!value || value.byteLength === 0) continue;

      let start = 0;
      const len = value.byteLength;

      for (let i = 0; i < len; i++) {
        const byte = value[i];
        if (skipNextLF) {
          skipNextLF = false;
          if (byte === BYTE_LF) {
            start = i + 1;
            continue;
          }
        }

        if (lineBytes === 0 && i === start && byte === BYTE_COLON) {
          lineIsComment = true;
        }

        if (byte === BYTE_CR || byte === BYTE_LF) {
          if (i > start) {
            const slice = value.subarray(start, i);
            const nextLineBytes = lineBytes + slice.byteLength;
            if (
              nextLineBytes > maxEventBytes ||
              (!lineIsComment && eventBytes + nextLineBytes > maxEventBytes)
            ) {
              throw new SecurityError(
                `SSE event exceeded maxEventBytes limit of ${maxEventBytes} bytes`,
                'size'
              );
            }
            lineBuffer.push(slice);
            lineBytes = nextLineBytes;
          }

          if (byte === BYTE_CR) {
            skipNextLF = true;
          }
          start = i + 1;

          const result = processLine();
          if (result.event !== undefined) {
            yield result.event;
          }
          if (result.done) {
            return;
          }
        }
      }

      if (start < len) {
        const slice = value.subarray(start, len);
        const nextLineBytes = lineBytes + slice.byteLength;
        if (
          nextLineBytes > maxEventBytes ||
          (!lineIsComment && eventBytes + nextLineBytes > maxEventBytes)
        ) {
          throw new SecurityError(
            `SSE event exceeded maxEventBytes limit of ${maxEventBytes} bytes`,
            'size'
          );
        }
        lineBuffer.push(slice);
        lineBytes = nextLineBytes;
      }
    }
  } finally {
    abortable.cleanup();
    if (!finished) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

/**
 * Parse a newline-delimited JSON (`application/x-ndjson`) `ReadableStream<Uint8Array>`.
 *
 * - Enforces `maxLineBytes` (raw UTF-8 bytes per line) before decoding/JSON parsing.
 * - Handles `\r\n`, `\r`, and `\n` line endings (including chunk-split `\r\n`).
 * - Skips blank/whitespace-only lines and parses a final trailing line at EOF even without `\n`.
 * - Always cancels the reader and removes abort listeners on abort, early `break`, or error.
 */
export async function* parseNDJSONStream<T = unknown>(
  stream: ReadableStream<Uint8Array>,
  options: NDJSONParseOptions = {}
): AsyncGenerator<T> {
  const maxLineBytes = normalizeLimit(options.maxLineBytes, DEFAULT_MAX_BYTES);
  const maxEvents =
    options.maxEvents !== undefined ? normalizeLimit(options.maxEvents, Infinity) : undefined;
  const signal = options.signal;
  const ignoreInvalidLines = options.ignoreInvalidLines === true;

  if (signal?.aborted) {
    const err = createStreamAbortError(signal);
    await stream.cancel(err).catch(() => {});
    throw err;
  }

  const reader = stream.getReader();
  const abortable = createAbortableReader(reader, signal);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  let finished = false;
  let isFirstLine = true;
  let skipNextLF = false;
  const lineBuffer = new LineBuffer();
  let lineBytes = 0;
  let eventCount = 0;

  const parseCurrentLine = (): { hasValue: boolean; value?: T } => {
    let rawLine = lineBuffer.take();
    lineBytes = 0;

    if (isFirstLine) {
      rawLine = stripLeadingBOM(rawLine);
      isFirstLine = false;
    }

    if (rawLine.byteLength === 0) {
      return { hasValue: false };
    }

    const line = decoder.decode(rawLine).trim();
    if (line.length === 0) {
      return { hasValue: false };
    }

    let parsed: T;
    try {
      parsed = JSON.parse(line) as T;
    } catch (error) {
      if (ignoreInvalidLines) {
        return { hasValue: false };
      }
      throw new ValidationError(
        `Invalid NDJSON line: ${(error as Error).message}`,
        'ndjson',
        line.slice(0, 128)
      );
    }

    if (maxEvents !== undefined && eventCount >= maxEvents) {
      throw new SecurityError(
        `NDJSON stream exceeded maxEvents limit of ${maxEvents}`,
        'size'
      );
    }

    eventCount++;
    return { hasValue: true, value: parsed };
  };

  try {
    for (;;) {
      const { done, value } = await abortable.read();

      if (done) {
        finished = true;
        if (signal?.aborted) {
          throw createStreamAbortError(signal);
        }
        break;
      }

      if (!value || value.byteLength === 0) continue;

      let start = 0;
      const len = value.byteLength;

      for (let i = 0; i < len; i++) {
        const byte = value[i];
        if (skipNextLF) {
          skipNextLF = false;
          if (byte === BYTE_LF) {
            start = i + 1;
            continue;
          }
        }

        if (byte === BYTE_CR || byte === BYTE_LF) {
          if (i > start) {
            const slice = value.subarray(start, i);
            const nextLineBytes = lineBytes + slice.byteLength;
            if (nextLineBytes > maxLineBytes) {
              throw new SecurityError(
                `NDJSON line exceeded maxLineBytes limit of ${maxLineBytes} bytes`,
                'size'
              );
            }
            lineBuffer.push(slice);
            lineBytes = nextLineBytes;
          }

          if (byte === BYTE_CR) {
            skipNextLF = true;
          }
          start = i + 1;

          const result = parseCurrentLine();
          if (result.hasValue) {
            yield result.value as T;
          }
        }
      }

      if (start < len) {
        const slice = value.subarray(start, len);
        const nextLineBytes = lineBytes + slice.byteLength;
        if (nextLineBytes > maxLineBytes) {
          throw new SecurityError(
            `NDJSON line exceeded maxLineBytes limit of ${maxLineBytes} bytes`,
            'size'
          );
        }
        lineBuffer.push(slice);
        lineBytes = nextLineBytes;
      }
    }

    if (lineBytes > 0) {
      const result = parseCurrentLine();
      if (result.hasValue) {
        yield result.value as T;
      }
    }
  } finally {
    abortable.cleanup();
    if (!finished) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}
