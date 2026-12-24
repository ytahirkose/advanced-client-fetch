/**
 * Bounded newline-delimited JSON parser
 */

import { SecurityError, ValidationError } from "../errors";
import { readChunks } from "./chunks";
import { DEFAULT_MAX_BYTES, LineReader, normalizeLimit } from "./line-reader";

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

/** Marks a line without a record (a record itself may be `null`). */
const NO_RECORD = Symbol("no record");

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
  const maxEvents = normalizeLimit(options.maxEvents, Number.MAX_SAFE_INTEGER);

  const lines = new LineReader();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let recordCount = 0;

  const assertWithinLimit = (lineBytes: number) => {
    if (lineBytes > maxLineBytes) {
      throw new SecurityError(
        `NDJSON line exceeded maxLineBytes limit of ${maxLineBytes} bytes`,
        "size"
      );
    }
  };

  const parseLine = (bytes: Uint8Array): T | typeof NO_RECORD => {
    assertWithinLimit(bytes.byteLength);
    const line = decoder.decode(bytes).trim();
    if (line.length === 0) return NO_RECORD;

    let record: T;
    try {
      record = JSON.parse(line) as T;
    } catch (error) {
      if (options.ignoreInvalidLines === true) return NO_RECORD;
      throw new ValidationError(
        `Invalid NDJSON line: ${(error as Error).message}`,
        "ndjson",
        line.slice(0, 128)
      );
    }
    if (recordCount >= maxEvents) {
      throw new SecurityError(`NDJSON stream exceeded maxEvents limit of ${maxEvents}`, "size");
    }
    recordCount++;
    return record;
  };

  for await (const chunk of readChunks(stream, options.signal)) {
    lines.push(chunk);
    for (let line = lines.next(); line; line = lines.next()) {
      const record = parseLine(line);
      if (record !== NO_RECORD) yield record as T;
    }
    assertWithinLimit(lines.pendingBytes);
  }

  const last = parseLine(lines.flush());
  if (last !== NO_RECORD) yield last as T;
}
