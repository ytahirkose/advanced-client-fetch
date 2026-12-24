import type { Response } from "../../core/index";
import { AdvancedClientFetchAbortError, BaseError, copyResponseMeta } from "../../core/index";

/**
 * Keep one caller's signal in charge of its own body after the headers were handed out: its abort
 * or timeout errors that caller's body read (and cancels its branch). `release(aborted)` runs once,
 * when the body ends, is cancelled, or the caller aborts.
 */
export function linkBodyToCaller(
  res: Response,
  signal: AbortSignal | undefined,
  release: (aborted: boolean) => void
): Response {
  if (!res.body || res.bodyUsed || !signal) {
    release(false);
    return res;
  }
  const reader = res.body.getReader();
  let released = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const finish = (aborted: boolean) => {
    if (released) return;
    released = true;
    signal.removeEventListener("abort", onAbort);
    release(aborted);
  };
  const onAbort = () => {
    if (released) return;
    try {
      controllerRef?.error(abortErrorFrom(signal));
    } catch {
      // already closed
    }
    reader.cancel(signal.reason).catch(() => {});
    finish(true);
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controllerRef = controller;
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      },
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            finish(false);
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          try {
            controller.error(signal.aborted ? abortErrorFrom(signal) : error);
          } catch {
            // already errored
          }
          finish(signal.aborted);
        }
      },
      cancel(reason) {
        finish(true);
        return reader.cancel(reason);
      }
    },
    { highWaterMark: 0 }
  );
  return copyResponseMeta(
    new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }),
    res
  );
}

export function abortErrorFrom(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof BaseError) return reason;
  const isTimeout = (reason as Error | undefined)?.name === "TimeoutError";
  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : "Request aborted";
  return new AdvancedClientFetchAbortError(message, isTimeout ? "timeout" : "aborted", signal);
}
