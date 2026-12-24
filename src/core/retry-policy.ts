import { parseHttpDate } from "./http-date";
import { abortReason, sleep } from "./timers";
import type { Response } from "./types";

/**
 * Calculate exponential backoff delay
 */
export function calculateBackoffDelay(
  attempt: number,
  minDelay: number = 100,
  maxDelay: number = 2000,
  factor: number = 2,
  jitter: boolean = true
): number {
  const baseDelay = Math.min(minDelay * factor ** (attempt - 1), maxDelay);

  if (jitter) {
    // Full jitter: random value between 0 and baseDelay
    return Math.random() * baseDelay;
  }

  return baseDelay;
}

/**
 * Parse Retry-After header
 */
export function parseRetryAfter(retryAfter: string): number {
  const trimmed = retryAfter.trim();
  // Only treat plain non-negative numbers as delay-seconds (avoids misparsing ISO dates like "2026-...")
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const value = Number(trimmed);
    if (Number.isFinite(value) && value >= 0) {
      return value * 1000;
    }
  }

  // Reject negative numeric delays before falling through to Date parsing (V8 parses "-5" as a year).
  if (/^-\d/.test(trimmed)) {
    return 1000;
  }

  // HTTP-date (RFC 9110 §5.6.7) only: V8's lenient Date parser turns garbage such as "+5" or
  // "x 2030" into dates (0 ms or years of delay)
  const time = parseHttpDate(trimmed);
  if (!Number.isNaN(time)) {
    return Math.max(0, time - Date.now());
  }

  // Default to 1 second
  return 1000;
}

/**
 * Calculate retry delay with exponential backoff and jitter
 */
export function calculateRetryDelay(
  attempt: number,
  response: Response | undefined,
  config: {
    minDelay: number;
    maxDelay: number;
    factor: number;
    jitter: boolean;
    respectRetryAfter: boolean;
    retryAfterCap: number;
  }
): number {
  // Check for Retry-After header
  if (response && config.respectRetryAfter) {
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter) {
      const delay = parseRetryAfter(retryAfter);
      return Math.min(delay, config.retryAfterCap);
    }
  }

  // Calculate exponential backoff
  return calculateBackoffDelay(
    attempt,
    config.minDelay,
    config.maxDelay,
    config.factor,
    config.jitter
  );
}

/**
 * Wait for retry with abort signal support (listener is always removed)
 */
export async function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  if (delay <= 0) {
    if (signal?.aborted) throw abortReason(signal);
    return;
  }
  return sleep(delay, signal);
}

/**
 * Check if error is retryable
 */
export function isRetryableError(error: any): boolean {
  if (!error) return false;

  // Network errors are retryable
  if (error.name === "NetworkError" || error.name === "TypeError") {
    return true;
  }

  // Timeout errors are retryable
  if (
    error.name === "TimeoutError" ||
    error.reason === "timeout" ||
    error.code === "TIMEOUT_ERROR"
  ) {
    return true;
  }

  // HTTP 5xx errors are retryable
  if (error.status >= 500 && error.status < 600) {
    return true;
  }

  // HTTP 429 (Too Many Requests) is retryable
  if (error.status === 429) {
    return true;
  }

  // HTTP 4xx errors (except 429) are not retryable
  if (error.status >= 400 && error.status < 500) {
    return false;
  }

  // Abort errors (except timeout) are not retryable
  if (error.name === "AbortError" && error.reason !== "timeout") {
    return false;
  }

  return false;
}

/**
 * Check if response is retryable
 */
export function isRetryableResponse(response: Response): boolean {
  if (!response) return false;

  // 5xx responses are retryable
  if (response.status >= 500 && response.status < 600) {
    return true;
  }

  // 429 (Too Many Requests) is retryable
  if (response.status === 429) {
    return true;
  }

  // 2xx responses are not retryable
  if (response.status >= 200 && response.status < 300) {
    return false;
  }

  // 4xx responses (except 429) are not retryable
  if (response.status >= 400 && response.status < 500) {
    return false;
  }

  return false;
}
