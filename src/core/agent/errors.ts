import { isTimeoutError } from "../errors";
import type { SafeFetchToolErrorCode, SafeFetchToolErrorResult } from "./types";

/** Narrow a fetch tool result to the `returnErrors` failure shape. */
export function isSafeFetchToolError(value: unknown): value is SafeFetchToolErrorResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as any).error === "object" &&
    (value as any).error !== null &&
    typeof (value as any).error.code === "string"
  );
}

// Bounded (no nested unbounded quantifiers) so it stays linear on hostile messages
const IP_LIKE =
  /\[?(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?:\.\d{1,3}){0,3})\]?/gi;

/** Map any error to a stable code + a message without resolved addresses (no DNS oracle). */
export function toSafeFetchToolError(error: unknown, url: string): SafeFetchToolErrorResult {
  const err = error as any;
  let code: SafeFetchToolErrorCode = "fetch_failed";
  if (err?.name === "ValidationError") code = "invalid_input";
  else if (err?.name === "SecurityError") {
    code =
      err.type === "size"
        ? "too_large"
        : err.contentTypeRejected
          ? "unsupported_content_type"
          : "url_not_allowed";
  } else if (isTimeoutError(err) || err?.name === "TimeoutError") code = "timeout";
  else if (
    err?.name === "AbortError" ||
    err?.code === "ABORT_ERR" ||
    err?.name === "AdvancedClientFetchAbortError"
  ) {
    code = "aborted";
  }
  const messages: Record<SafeFetchToolErrorCode, string> = {
    invalid_input: "The url must be a non-empty absolute http(s) URL.",
    url_not_allowed:
      "This URL is not allowed (private, local or blocked address, or an unsafe redirect).",
    too_large: "The response is larger than the allowed size.",
    unsupported_content_type: "The response content type is not allowed.",
    timeout: "The request timed out.",
    aborted: "The request was cancelled.",
    fetch_failed: "The URL could not be fetched."
  };
  const detail =
    code === "fetch_failed" && typeof err?.message === "string"
      ? err.message.slice(0, 400).replace(IP_LIKE, "[address]").slice(0, 300)
      : "";
  return {
    url,
    error: {
      code,
      message: code === "fetch_failed" && detail ? `${messages[code]} ${detail}` : messages[code]
    }
  };
}
