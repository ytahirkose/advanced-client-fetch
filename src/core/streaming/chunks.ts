/**
 * Reading a byte stream chunk by chunk with an abort signal.
 */

import { AdvancedClientFetchAbortError } from "../errors";

function createStreamAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new AdvancedClientFetchAbortError(
    typeof reason === "string" ? reason : "Stream aborted",
    "aborted",
    signal
  );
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
    abortError = createStreamAbortError(signal);
    // Reject before cancelling, so the abort error wins over reader.read() resolving with
    // { done: true } on cancellation.
    rejectRead?.(abortError);
    rejectRead = undefined;
    reader.cancel(abortError).catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    read: () =>
      new Promise((resolve, reject) => {
        if (abortError) {
          reject(abortError);
          return;
        }
        rejectRead = reject;
        reader.read().then(resolve, reject);
      }),
    cleanup: () => signal.removeEventListener("abort", onAbort)
  };
}

/**
 * Non-empty chunks of `stream`. The reader is cancelled and the abort listener removed on abort,
 * early `break` or error.
 */
export async function* readChunks(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<Uint8Array, void, undefined> {
  if (signal?.aborted) {
    const error = createStreamAbortError(signal);
    await stream.cancel(error).catch(() => {});
    throw error;
  }

  const reader = stream.getReader();
  const abortable = createAbortableReader(reader, signal);
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await abortable.read();
      if (done) {
        finished = true;
        if (signal?.aborted) throw createStreamAbortError(signal);
        return;
      }
      if (value.byteLength > 0) yield value;
    }
  } finally {
    abortable.cleanup();
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
