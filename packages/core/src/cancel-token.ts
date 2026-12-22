/**
 * Advanced Cancel Token implementation
 */

export interface CancelTokenSource {
  token: CancelToken;
  cancel: (message?: string) => void;
}

export interface CancelTokenStatic {
  new (executor: (cancel: (message?: string) => void) => void): CancelToken;
  source(): CancelTokenSource;
  race(requests: Array<{ cancelToken?: CancelToken }>): CancelToken;
}

export interface CancelToken {
  throwIfRequested(): void;
  subscribe(listener: (reason: CancelError) => void): () => void;
}

export class CancelError extends Error {
  readonly name = 'CancelError';
  readonly message: string;
  readonly isCanceled = true;

  constructor(message: string = 'Request canceled') {
    super(message);
    this.message = message;
  }
}

/**
 * Advanced Cancel Token implementation
 */
export class CancelToken implements CancelToken {
  private _reason?: CancelError;
  private _listeners: Set<(reason: CancelError) => void> = new Set();

  constructor(executor: (cancel: (message?: string) => void) => void) {
    executor((message?: string) => {
      if (this._reason) {
        return; // Already canceled
      }
      
      this._reason = new CancelError(message);
      this._notifyListeners();
    });
  }

  get reason(): CancelError | undefined {
    return this._reason;
  }

  throwIfRequested(): void {
    if (this._reason) {
      throw this._reason;
    }
  }

  subscribe(listener: (reason: CancelError) => void): () => void {
    // Already cancelled: notify immediately and keep nothing (listeners would never be released)
    if (this._reason) {
      listener(this._reason);
      return () => {};
    }
    this._listeners.add(listener);
    
    // Return unsubscribe function
    return () => {
      this._listeners.delete(listener);
    };
  }

  private _notifyListeners(): void {
    if (!this._reason) return;
    
    const listeners = [...this._listeners];
    // A token cancels once: release listeners so long-lived references do not keep them alive
    this._listeners.clear();
    listeners.forEach(listener => {
      try {
        listener(this._reason!);
      } catch (error) {
        console.error('Cancel token listener error:', error);
      }
    });
  }

  static source(): CancelTokenSource {
    let cancel: (message?: string) => void;
    const token = new CancelToken((c) => {
      cancel = c;
    });
    
    return {
      token,
      cancel: (message?: string) => cancel(message)
    };
  }

  static race(requests: Array<{ cancelToken?: CancelToken }>): CancelToken {
    return raceTokens(
      requests.map((r) => r.cancelToken).filter((t): t is CancelToken => !!t)
    );
  }
}

/**
 * Check if value is a CancelError
 */
export function isCancel(value: any): value is CancelError {
  return value && value.isCanceled === true;
}

/**
 * Create a cancel token that cancels when any of the provided tokens cancel
 */
export function raceCancelTokens(...tokens: CancelToken[]): CancelToken {
  return raceTokens(tokens);
}

/**
 * Cancel when the first token cancels and unsubscribe from all others (also when one of the tokens
 * is already cancelled, in which case later tokens are never subscribed).
 */
function raceTokens(tokens: CancelToken[]): CancelToken {
  return new CancelToken((cancel) => {
    const unsubs: Array<() => void> = [];
    let done = false;
    const onCancel = (reason: CancelError) => {
      if (done) return;
      done = true;
      for (const unsub of unsubs) unsub();
      unsubs.length = 0;
      cancel(reason.message);
    };
    for (const token of tokens) {
      const unsub = token.subscribe(onCancel);
      if (done) {
        unsub();
        break;
      }
      unsubs.push(unsub);
    }
  });
}

/**
 * Create a cancel token that cancels after a timeout
 */
export function timeoutCancelToken(timeout: number): CancelToken {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const token = new CancelToken((cancel) => {
    timer = setTimeout(() => {
      cancel(`Request timeout after ${timeout}ms`);
    }, timeout);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
  });
  token.subscribe(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
  return token;
}

export default CancelToken;
