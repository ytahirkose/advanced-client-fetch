/**
 * Signal utilities for Advanced Client Fetch
 */

import type { AbortSignal } from './types';
import { TimeoutError } from './errors';

/** Longest delay `setTimeout` supports (about 24.8 days); a larger one would fire at once. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

function toTimerDelay(ms: number): number {
  return Math.min(ms, MAX_TIMER_DELAY);
}

/**
 * Combine multiple abort signals into one and get a `cleanup()` that detaches every listener that
 * was added to the source signals. Always call `cleanup()` once the combined signal is no longer
 * needed, otherwise long-lived source signals keep a reference to it.
 */
export function combineSignalsWithCleanup(
  ...signals: (AbortSignal | undefined)[]
): { signal: AbortSignal; cleanup: () => void } {
  const validSignals = signals.filter((signal): signal is AbortSignal => !!signal);

  if (validSignals.length === 0) {
    return { signal: new AbortController().signal, cleanup: () => {} };
  }

  if (validSignals.length === 1) {
    return { signal: validSignals[0], cleanup: () => {} };
  }

  const controller = new AbortController();
  const listeners: Array<[AbortSignal, () => void]> = [];
  const cleanup = () => {
    for (const [signal, listener] of listeners) {
      signal.removeEventListener('abort', listener);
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
    signal.addEventListener('abort', listener, { once: true });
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

  if (validSignals.length === 0) {
    return new AbortController().signal;
  }

  if (validSignals.length === 1) {
    return validSignals[0];
  }

  const anyFn = (AbortSignal as any).any as ((s: AbortSignal[]) => AbortSignal) | undefined;
  if (typeof anyFn === 'function') {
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
  const timeoutId = setTimeout(
    () => controller.abort(new TimeoutError(timeout, controller.signal)),
    toTimerDelay(timeout)
  );
  if (typeof (timeoutId as any).unref === 'function') {
    (timeoutId as any).unref();
  }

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

      signal.addEventListener('abort', onAbort, { once: true });

      cleanup = () => {
        clearTimeout(timeoutId);
        signal.removeEventListener('abort', onAbort);
      };
    }
  } else {
    cleanup = () => clearTimeout(timeoutId);
  }

  return { signal: controller.signal, cleanup, clearTimer: () => clearTimeout(timeoutId) };
}

/**
 * Create a timeout signal
 */
export function createTimeoutSignal(timeout: number): AbortSignal {
  const controller = new AbortController();
  if (timeout === Infinity) return controller.signal;
  const id = setTimeout(
    () => controller.abort(new TimeoutError(timeout, controller.signal)),
    toTimerDelay(timeout)
  );
  if (typeof (id as any).unref === 'function') {
    (id as any).unref();
  }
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
  const id = setTimeout(() => controller.abort(), toTimerDelay(delay));
  if (typeof (id as any).unref === 'function') {
    (id as any).unref();
  }
  return controller.signal;
}

/**
 * Create a signal that aborts on the next tick (cross-platform)
 */
export function createNextTickSignal(): AbortSignal {
  const controller = new AbortController();
  const scheduleTick =
    typeof setImmediate === 'function'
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
