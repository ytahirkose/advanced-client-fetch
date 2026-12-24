/**
 * Cancellation: `CancelToken`, `signal`, and tokens of axios itself.
 */

import { combineSignalsWithCleanup } from "advanced-client-fetch";
import { AXIOS_ERROR_CODES } from "./errors";
import type { AxiosRequestConfig } from "./types";

interface CancelReason {
  message?: string;
}

function createCancelError(message = "canceled"): Error {
  return Object.assign(new Error(message), {
    name: "CanceledError",
    code: AXIOS_ERROR_CODES.ERR_CANCELED
  });
}

/**
 * axios-style `CancelToken` (deprecated in axios itself; prefer `signal`). Supports both
 * `new CancelToken((cancel) => ...)` and `CancelToken.source()`. Each token exposes `signal`, so
 * the adapter aborts the underlying request when it is cancelled.
 */
export class AdapterCancelToken {
  readonly promise: Promise<CancelReason>;
  reason?: CancelReason;
  readonly signal: AbortSignal;

  constructor(executor: (cancel: (message?: string) => void) => void) {
    if (typeof executor !== "function") {
      throw new TypeError("executor must be a function.");
    }
    const controller = new AbortController();
    this.signal = controller.signal;
    let resolvePromise!: (reason: CancelReason) => void;
    this.promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    executor((message?: string) => {
      if (this.reason) return;
      this.reason = { message: message ?? "canceled" };
      controller.abort(createCancelError(message));
      resolvePromise(this.reason);
    });
  }

  throwIfRequested(): void {
    if (this.reason) throw createCancelError(this.reason.message);
  }

  static source(): { token: AdapterCancelToken; cancel: (message?: string) => void } {
    let cancel!: (message?: string) => void;
    const token = new AdapterCancelToken((c) => {
      cancel = c;
    });
    return { token, cancel };
  }
}

/** Signal of a token that is not ours (`axios.CancelToken`), which only has a promise. */
function signalOfForeignToken(token: any): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onCancel = (reason: CancelReason | undefined) =>
    controller.abort(createCancelError(reason?.message));
  if (token.reason) onCancel(token.reason);
  else if (typeof token.subscribe === "function") token.subscribe(onCancel);
  else token.promise?.then(onCancel, () => {});
  // `subscribe` matters for a token shared by many requests: a promise never lets go of a callback
  return { signal: controller.signal, cleanup: () => token.unsubscribe?.(onCancel) };
}

/** One signal for `config.signal` and `config.cancelToken`; call `cleanup()` after the request. */
export function resolveSignal(config: AxiosRequestConfig): {
  signal: AbortSignal | undefined;
  cleanup: () => void;
} {
  const cleanups: (() => void)[] = [];
  // A token is accepted as `signal` too, and an AbortSignal as `cancelToken`
  const signals = [config.signal, config.cancelToken].map((source: any) => {
    if (!source) return undefined;
    if (source instanceof AbortSignal) return source;
    if (source.signal) return source.signal as AbortSignal;
    if (typeof source.addEventListener === "function") return source as AbortSignal;
    const foreign = signalOfForeignToken(source);
    cleanups.push(foreign.cleanup);
    return foreign.signal;
  });
  if (!signals[0] && !signals[1]) return { signal: undefined, cleanup: () => {} };
  const combined = combineSignalsWithCleanup(...signals);
  return {
    signal: combined.signal,
    cleanup: () => {
      combined.cleanup();
      for (const cleanup of cleanups) cleanup();
    }
  };
}
