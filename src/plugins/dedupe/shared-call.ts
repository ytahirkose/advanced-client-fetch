import { abortErrorFrom, linkBodyToCaller } from "./caller-body";

/**
 * Handed to a waiting caller instead of a response: the shared response sets cookies or varies on
 * a header this caller sent differently, so it sends its own (not deduplicated) request.
 */
export const OWN_REQUEST: unique symbol = Symbol("dedupe.ownRequest");

interface Waiter {
  /** The caller's request headers (compared for the headers in `Vary`) */
  headers: Headers;
  /** The caller's own signal (client timeout / user abort) */
  signal: AbortSignal | undefined;
  resolve(res: Response | typeof OWN_REQUEST): void;
  reject(error: unknown): void;
}

/** One network call and the callers (the leader included) that wait for its response. */
export class SharedCall {
  /** Exact credential headers of the leader; only requests with an equal tuple may join */
  readonly credentials: string;
  /** The leader's request headers; a copy, middleware further in may add headers to its request */
  readonly headers: Headers;
  private readonly controller = new AbortController();
  private readonly waiting = new Set<Waiter>();
  private readonly onAbandoned: () => void;

  /** @param onAbandoned called when every caller has aborted and the network call is aborted too */
  constructor(credentials: string, headers: Headers, onAbandoned: () => void) {
    this.credentials = credentials;
    this.headers = new Headers(headers);
    this.onAbandoned = onAbandoned;
  }

  /** Signal of the network call; aborts only when every caller has aborted. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Wait for the response as one caller. The caller's own abort/timeout rejects only this caller.
   */
  join(signal: AbortSignal | undefined, headers: Headers): Promise<Response | typeof OWN_REQUEST> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortErrorFrom(signal));
        return;
      }
      const settled = () => signal?.removeEventListener("abort", onAbort);
      const waiter: Waiter = {
        headers,
        signal,
        resolve: (res) => {
          settled();
          resolve(res);
        },
        reject: (error) => {
          settled();
          reject(error);
        }
      };
      const onAbort = () => {
        if (!this.waiting.delete(waiter)) return;
        reject(abortErrorFrom(signal!));
        if (this.waiting.size === 0) {
          this.controller.abort(signal!.reason);
          this.onAbandoned();
        }
      };
      this.waiting.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Hand the response to the callers `select` picks; the others send their own request. The original
   * goes to one caller and clones only to the others, so a single caller never pays for an unread
   * tee branch that buffers the whole body.
   */
  settle(res: Response, select: (callers: Waiter[]) => Waiter[]): void {
    const callers = this.takeWaiting();
    try {
      const receivers = select(callers);
      // Every caller keeps its own signal in charge of its body; once every body was aborted or
      // cancelled before it ended, the shared network call is aborted too.
      let abortedBodies = 0;
      const release = (aborted: boolean) => {
        if (aborted && ++abortedBodies === receivers.length) this.controller.abort();
      };
      const bodies = receivers.map((_, i) => (i === 0 ? res : res.clone()));
      for (const [i, caller] of receivers.entries()) {
        caller.resolve(linkBodyToCaller(bodies[i]!, caller.signal, release));
      }
      if (receivers.length === 0) res.body?.cancel().catch(() => {});
      const served = new Set(receivers);
      for (const caller of callers) if (!served.has(caller)) caller.resolve(OWN_REQUEST);
    } catch (error) {
      // e.g. a body already consumed further in cannot be cloned: no caller may be left hanging
      // (rejecting an already settled caller does nothing)
      for (const caller of callers) caller.reject(error);
    }
  }

  fail(error: unknown): void {
    for (const caller of this.takeWaiting()) caller.reject(error);
  }

  private takeWaiting(): Waiter[] {
    const callers = [...this.waiting];
    this.waiting.clear();
    return callers;
  }
}
