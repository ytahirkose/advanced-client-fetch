/**
 * Timers that keep neither the process nor an abort listener alive, and that accept any delay.
 */

import { TimeoutError } from "./errors";

/** Longest delay `setTimeout` supports (about 24.8 days); a larger one would fire at once. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/**
 * `ms` limited to what `setTimeout` supports.
 * @internal
 */
export function toTimerDelay(ms: number): number {
  return Math.min(Math.max(0, ms), MAX_TIMER_DELAY);
}

/**
 * `setTimeout` for any delay whose timer does not keep a Node.js process running.
 * @internal
 */
export function setBackgroundTimer(
  callback: () => void,
  ms: number
): ReturnType<typeof setTimeout> {
  const timer = setTimeout(callback, toTimerDelay(ms));
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * Sleep utility. Rejects with the signal's reason (or an AbortError) when aborted and always
 * removes its abort listener.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, toTimerDelay(ms));

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" ? reason : "Aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Create attempt-specific abort signal: linked to `originalSignal` (which is never mutated) and, for
 * a positive `timeoutMs`, aborted with a TimeoutError after it.
 *
 * The returned signal carries a `cleanup()` function (also exposed as `signal.cleanup`) that clears
 * the timer and detaches the listener from `originalSignal`; call it when the attempt finishes.
 */
export function createAttemptSignal(
  originalSignal: AbortSignal | undefined,
  timeoutMs: number
): AbortSignal & {
  cleanup: () => void;
  clearTimer: () => void;
  rearm: (ms: number, reason?: unknown) => void;
} {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => clearTimeout(timer);
  const cleanup = () => {
    clearTimer();
    originalSignal?.removeEventListener("abort", onParentAbort);
  };
  /** Replace the timer: abort after `ms` with `reason` (default: a TimeoutError of `ms`). */
  const rearm = (ms: number, reason?: unknown) => {
    clearTimer();
    if (controller.signal.aborted) return;
    timer = setBackgroundTimer(() => {
      cleanup();
      // Typed, so a timeout that fires while the body is read surfaces as a timeout
      controller.abort(reason ?? new TimeoutError(ms, controller.signal));
    }, ms);
  };
  function onParentAbort() {
    clearTimer();
    controller.abort(originalSignal?.reason);
  }

  if (originalSignal?.aborted) {
    controller.abort(originalSignal.reason);
  } else {
    originalSignal?.addEventListener("abort", onParentAbort, { once: true });
    if (timeoutMs > 0) rearm(timeoutMs);
  }

  return Object.assign(controller.signal, { cleanup, clearTimer, rearm });
}
