import {
  AdvancedClientFetchAbortError,
  BaseAbortError,
  BaseError,
  NetworkError,
  SecurityError,
  TimeoutError
} from "./errors";
import type { FetchOptions, Transport } from "./types";

const CONTROLLED_FETCH_KEYS = ["method", "headers", "body", "signal", "redirect"];

/**
 * Shallow-merge client and request `fetchOptions`, dropping keys the client controls itself.
 */
export function mergeFetchOptions(
  base: FetchOptions | undefined,
  override: FetchOptions | undefined
): FetchOptions | undefined {
  if (!base && !override) return undefined;
  const merged: Record<string, unknown> = { ...base, ...override };
  for (const key of CONTROLLED_FETCH_KEYS) delete merged[key];
  return Object.keys(merged).length > 0 ? (merged as FetchOptions) : undefined;
}

/**
 * Convert an aborted signal / AbortError into a typed abort error.
 * Timeouts are detected from the signal's reason (TimeoutError), never from message text.
 */
export function toAbortError(signal: AbortSignal | undefined, error?: any): BaseAbortError {
  const reason = signal?.reason;
  if (reason instanceof BaseAbortError && !(reason instanceof TimeoutError)) {
    return reason;
  }
  const isTimeout =
    reason instanceof TimeoutError ||
    reason?.name === "TimeoutError" ||
    error?.name === "TimeoutError";
  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : error?.message || "Request aborted";
  return new AdvancedClientFetchAbortError(message, isTimeout ? "timeout" : "aborted", signal);
}

/** Find an `ESSRF` error (thrown by `createSafeLookup`) in an error's `cause` chain. */
function findSSRFCause(error: unknown): (Error & { address?: string }) | undefined {
  let current: any = error;
  for (let depth = 0; current && depth < 5; depth++) {
    if (current.code === "ESSRF") return current;
    current = current.cause;
  }
  return undefined;
}

function withCause<T extends Error>(error: T, cause: unknown): T {
  return Object.defineProperty(error, "cause", {
    value: cause,
    configurable: true,
    writable: true
  });
}

export function normalizeTransportError(error: unknown, request: Request): Error {
  if (error instanceof BaseError) return error;
  const err = error as Error;
  if (request.signal?.aborted || err?.name === "AbortError" || err?.name === "TimeoutError") {
    return toAbortError(request.signal, err);
  }
  const ssrf = findSSRFCause(error);
  if (ssrf) {
    // Connection refused by the connect-time guard (createSafeLookup): surface it as a typed
    // SecurityError instead of a generic "fetch failed" NetworkError.
    const securityError = new SecurityError(ssrf.message, "ssrf", request.url);
    return withCause(securityError, error);
  }
  return withCause(
    new NetworkError(
      `Network error: ${err?.message || String(error) || "Unknown network error"}`,
      request
    ),
    error
  );
}

/**
 * Default transport function
 */
export const defaultTransport: Transport = async (
  request: Request,
  fetchOptions?: FetchOptions
): Promise<Response> => {
  try {
    return await (fetchOptions ? fetch(request, fetchOptions as RequestInit) : fetch(request));
  } catch (error) {
    throw normalizeTransportError(error, request);
  }
};

/**
 * Transform an arbitrary thrown value into the error surfaced to callers.
 *
 * - Every library error (any `BaseError` subclass: HTTP, abort, timeout, security, rate limit,
 *   circuit breaker, validation, ...) is returned unchanged.
 * - AbortError / TimeoutError (DOMException or plain) become typed abort errors.
 * - Anything else thrown while the request signal is aborted becomes a typed abort error.
 * - All other errors are returned as-is (no message-based re-classification) with `requestId`
 *   attached when possible.
 */
export function transformError(
  error: unknown,
  request: Request | undefined,
  requestId?: string
): Error {
  if (error instanceof BaseError) {
    return error;
  }

  const err: Error =
    error instanceof Error ? error : new Error(typeof error === "string" ? error : String(error));

  if (err.name === "AbortError" || err.name === "TimeoutError" || request?.signal?.aborted) {
    return toAbortError(request?.signal, err);
  }

  if (requestId && (err as any).requestId === undefined) {
    try {
      (err as any).requestId = requestId;
    } catch {
      // frozen/non-extensible error
    }
  }
  return err;
}
