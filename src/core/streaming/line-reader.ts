/**
 * Splits byte chunks into lines (`\n`, `\r\n` or `\r`, also when `\r\n` is split across chunks).
 */

import { ValidationError } from "../errors";

const BYTE_CR = 0x0d;
const BYTE_LF = 0x0a;
const EMPTY = new Uint8Array(0);

/** Default limit of one SSE event / NDJSON line: 1 MiB */
export const DEFAULT_MAX_BYTES: number = 1024 * 1024;

export function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new ValidationError(`Invalid stream limit: ${value}`, "limit", value);
  }
  return Math.floor(value);
}

/**
 * Usage: `push(chunk)`, then call `next()` until it returns `undefined`; what is left of the chunk is
 * the start of a line (`pendingBytes`) and continues with the next chunk.
 *
 * A line within one chunk is returned as a view of it; only a line that spans chunks is copied, so
 * tiny trickled chunks cannot pin their backing buffers. A returned line is valid until the next
 * `push()`. A byte order mark at the start of the stream is dropped.
 */
export class LineReader {
  private chunk: Uint8Array = EMPTY;
  private position = 0;
  /** Next CR in the chunk, looked up only once it has been passed (keeps the scan linear) */
  private nextCR = 0;
  private skipLF = false;
  private isFirstLine = true;

  /** Start of the current line from earlier chunks */
  private partial: Uint8Array = EMPTY;
  /** Growable copy behind `partial` once it consists of more than one piece */
  private copy: Uint8Array = EMPTY;

  push(chunk: Uint8Array): void {
    this.chunk = chunk;
    this.position = 0;
    this.nextCR = this.indexOf(BYTE_CR);
    if (this.skipLF) {
      this.skipLF = false;
      if (chunk[0] === BYTE_LF) this.position = 1;
    }
  }

  next(): Uint8Array | undefined {
    const { chunk, position } = this;
    if (this.nextCR < position) this.nextCR = this.indexOf(BYTE_CR);
    // Only up to the CR: with CR line endings a search for LF would run to the end every time
    const lf = this.indexOf(BYTE_LF, this.nextCR);
    const end = lf === -1 ? this.nextCR : lf;

    if (end >= chunk.byteLength) {
      if (position < chunk.byteLength) this.keep(chunk.subarray(position));
      this.chunk = EMPTY;
      this.position = 0;
      this.nextCR = 0;
      return undefined;
    }

    this.position = end + 1;
    if (end === this.nextCR) {
      if (end + 1 === chunk.byteLength) this.skipLF = true;
      else if (chunk[end + 1] === BYTE_LF) this.position++;
    }
    if (this.partial.byteLength === 0) return this.finish(chunk.subarray(position, end));
    this.keep(chunk.subarray(position, end));
    return this.finish(this.partial);
  }

  /** Length of the unfinished line */
  get pendingBytes(): number {
    return this.partial.byteLength;
  }

  /** First byte of the unfinished line */
  get pendingFirstByte(): number | undefined {
    return this.partial[0];
  }

  /** The unfinished line at the end of the stream */
  flush(): Uint8Array {
    return this.finish(this.partial);
  }

  /** Position of `byte` in the rest of the chunk; the chunk length (or -1 before `limit`) if absent */
  private indexOf(byte: number, limit?: number): number {
    if (limit !== undefined) {
      for (let i = this.position; i < limit; i++) if (this.chunk[i] === byte) return i;
      return -1;
    }
    const index = this.chunk.indexOf(byte, this.position);
    return index === -1 ? this.chunk.byteLength : index;
  }

  private keep(bytes: Uint8Array): void {
    const length = this.partial.byteLength;
    if (length === 0) {
      this.partial = bytes;
      return;
    }
    const needed = length + bytes.byteLength;
    if (this.partial.buffer !== this.copy.buffer || needed > this.copy.byteLength) {
      const grown = new Uint8Array(Math.max(needed, length * 2, 256));
      grown.set(this.partial);
      this.copy = grown;
    }
    this.copy.set(bytes, length);
    this.partial = this.copy.subarray(0, needed);
  }

  private finish(line: Uint8Array): Uint8Array {
    this.partial = EMPTY;
    this.copy = EMPTY;
    if (!this.isFirstLine) return line;
    this.isFirstLine = false;
    const hasBOM = line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf;
    return hasBOM ? line.subarray(3) : line;
  }
}
