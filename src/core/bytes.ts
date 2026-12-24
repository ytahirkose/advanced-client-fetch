/**
 * Reading byte streams with a limit.
 */

/** Concatenate chunks whose total length is already known. */
export function concatChunks(
  chunks: readonly Uint8Array[],
  total: number
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Read a stream to its end. Above `maxBytes` the source is cancelled and `undefined` is returned.
 * The cancellation is not awaited: a tee branch only settles once its sibling is finished too.
 */
export async function readUpTo(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concatChunks(chunks, total);
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(value);
  }
}

/** The declared `Content-Length` of a message, or `undefined` when absent or not a plain number. */
export function declaredLength(headers: Headers): number | undefined {
  const value = headers.get("content-length")?.trim();
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

/**
 * Pass a stream through until more than `maxBytes` were read; then cancel the source and error the
 * stream with `tooLarge(total)`.
 */
export function limitStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  tooLarge: (total: number) => Error
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          reader.cancel().catch(() => {});
          throw tooLarge(total);
        }
        controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason)
    },
    { highWaterMark: 0 }
  );
}
