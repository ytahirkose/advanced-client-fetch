/**
 * Signal utilities for Advanced Client Fetch
 */

import { TimeoutError } from "./errors";
import { setBackgroundTimer } from "./timers";
import type { AbortSignal } from "./types";

/**
 * Combine multiple abort signals into one and get a `cleanup()` that detaches every listener that
 * was added to the source signals. Always call `cleanup()` once the combined signal is no longer
 * needed, otherwise long-lived source signals keep a reference to it.
 */
export function combineSignalsWithCleanup(...signals: (AbortSignal | undefined)[]): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const validSignals = signals.filter((signal): signal is AbortSignal => !!signal);

  if (validSignals.length <= 1) {
    return { signal: validSignals[0] ?? new AbortController().signal, cleanup: () => {} };
  }

  const controller = new AbortController();
  const listeners: Array<[AbortSignal, () => void]> = [];
  const cleanup = () => {
    for (const [signal, listener] of listeners) {
      signal.removeEventListener("abort", listener);
    }
    listeners.length = 0;
  };

  for (const signal of validSignals) {
    if (signal.aborted) {
      cleanup();
      controller.abort(signal.reason);
      return { signal: controller.signal, cleanup };
    }
    const listener = () => {
      cleanup();
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", listener, { once: true });
    listeners.push([signal, listener]);
  }

  return { signal: controller.signal, cleanup };
}

/**
 * Combine multiple abort signals into one.
 *
 * Uses `AbortSignal.any` when available (listeners are garbage-collected with the combined
 * signal). Otherwise falls back to manual listeners which are removed as soon as any source
 * aborts; prefer {@link combineSignalsWithCleanup} for long-lived source signals on old runtimes.
 */
export function combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const validSignals = signals.filter((signal): signal is AbortSignal => !!signal);

  if (validSignals.length <= 1) {
    return validSignals[0] ?? new AbortController().signal;
  }

  const anyFn = (AbortSignal as any).any as ((s: AbortSignal[]) => AbortSignal) | undefined;
  if (typeof anyFn === "function") {
    return anyFn.call(AbortSignal, validSignals);
  }

  return combineSignalsWithCleanup(...validSignals).signal;
}

/**
 * Combine an optional caller signal with an optional timeout.
 *
 * `cleanup()` clears the timer AND detaches the listener from the caller's signal; call it once the
 * request (including any body you still read) is finished. `clearTimer()` only stops the timer.
 */
export function combineTimeoutAndSignal(
  signal?: AbortSignal,
  timeout?: number
): {
  signal: AbortSignal;
  cleanup: (() => void) | undefined;
  /** Stop the timeout timer only, keeping the link to the caller's signal (used for streamed bodies). */
  clearTimer?: () => void;
} {
  if (!timeout || timeout <= 0 || timeout === Infinity) {
    return { signal: signal || new AbortController().signal, cleanup: undefined };
  }

  const controller = new AbortController();
  const timeoutId = setBackgroundTimer(
    () => controller.abort(new TimeoutError(timeout, controller.signal)),
    timeout
  );

  let cleanup: (() => void) | undefined;

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      controller.abort(signal.reason);
    } else {
      const onAbort = () => {
        clearTimeout(timeoutId);
        controller.abort(signal.reason);
      };

      signal.addEventListener("abort", onAbort, { once: true });

      cleanup = () => {
        clearTimeout(timeoutId);
        signal.removeEventListener("abort", onAbort);
      };
    }
  } else {
    cleanup = () => clearTimeout(timeoutId);
  }

  return { signal: controller.signal, cleanup, clearTimer: () => clearTimeout(timeoutId) };
}

/**
 * Wait for `work`, but reject as soon as `signal` aborts. For work that cannot be cancelled itself,
 * such as a DNS lookup.
 */
export function untilAborted<T>(work: T | Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return Promise.resolve(work);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(work)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Create a timeout signal
 */
export function createTimeoutSignal(timeout: number): AbortSignal {
  const controller = new AbortController();
  if (timeout === Infinity) return controller.signal;
  setBackgroundTimer(() => controller.abort(new TimeoutError(timeout, controller.signal)), timeout);
  return controller.signal;
}

/**
 * Check if signal is aborted
 */
export function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted ?? false;
}

/**
 * Create a signal that aborts after a delay
 */
export function createDelayedSignal(delay: number): AbortSignal {
  const controller = new AbortController();
  if (delay === Infinity) return controller.signal;
  setBackgroundTimer(() => controller.abort(), delay);
  return controller.signal;
}

/**
 * Create a signal that aborts on the next tick (cross-platform)
 */
export function createNextTickSignal(): AbortSignal {
  const controller = new AbortController();
  const scheduleTick =
    typeof setImmediate === "function"
      ? (cb: () => void) => setImmediate(cb)
      : (cb: () => void) => setTimeout(cb, 0);
  scheduleTick(() => controller.abort());
  return controller.signal;
}

/**
 * Create a signal that never aborts
 */
export function createNeverAbortSignal(): AbortSignal {
  return new AbortController().signal;
}

/** The request a response (or its body stream) belongs to */
const requestOf = new WeakMap<object, Request>();

/** The unfinished requests of a signal */
const requestsOf = new WeakMap<AbortSignal, Set<Request>>();

/**
 * Node links `Request.signal` to the signal it was created with through a WeakRef. When nothing
 * else holds the Request (e.g. a custom transport whose body only settles on abort), garbage
 * collection drops that link, and a timeout or abort never arrives. The WeakMaps hold it (a
 * listener with an otherwise unused reference does not: minifiers drop the reference).
 */
export function createRequestPins(): {
  /** Keep `request` alive until `release()` */
  add(request: Request, signal: AbortSignal): void;
  /** Keep `request` alive as long as its response or body stream, which is read later */
  hold(responseOrBody: object, request: Request): void;
  release(): void;
} {
  const pins: [Set<Request>, Request][] = [];
  return {
    add(request, signal) {
      let requests = requestsOf.get(signal);
      if (!requests) {
        requests = new Set();
        requestsOf.set(signal, requests);
      }
      requests.add(request);
      pins.push([requests, request]);
    },
    hold(responseOrBody, request) {
      if (responseOrBody && typeof responseOrBody === "object")
        requestOf.set(responseOrBody, request);
    },
    release() {
      for (const [requests, request] of pins.splice(0)) requests.delete(request);
    }
  };
}
