import {
  BaseError,
  BaseHttpError,
  isAbortError,
  isNetworkError,
  isTimeoutError,
  ValidationError
} from "advanced-client-fetch";
import {
  AXIOS_ERROR_CODES,
  AxiosAbortError,
  AxiosHttpError,
  AxiosNetworkError,
  AxiosTimeoutError,
  BaseAxiosError
} from "./errors";
import { withHeaderMethods } from "./headers";
import type { AxiosError, AxiosRequestConfig, AxiosResponse } from "./types";
import { buildFullURL } from "./url";

/** The limits of the core client in axios' words */
const SIZE_LIMITS: Record<string, { code: string; message: string }> = {
  maxContentLength: {
    code: AXIOS_ERROR_CODES.ERR_BAD_RESPONSE,
    message: "maxContentLength size exceeded"
  },
  maxBodyLength: {
    code: AXIOS_ERROR_CODES.ERR_BAD_REQUEST,
    message: "Request body larger than maxBodyLength limit"
  }
};

function withCause(error: BaseAxiosError, cause: Error): BaseAxiosError {
  error.cause = cause;
  return error;
}

function isParsableURL(url: string): boolean {
  try {
    // Relative URLs are fine where there is a page to resolve them against
    new URL(url, globalThis.location?.href);
    return true;
  } catch {
    return false;
  }
}

/** A bare `controller.abort()`: its DOMException text differs per runtime, axios says "canceled" */
function isDefaultAbortReason(reason: unknown): boolean {
  return reason instanceof DOMException && reason.name === "AbortError";
}

/**
 * Transform error to Axios-compatible error
 */
export function transformError(
  error: Error,
  config: AxiosRequestConfig,
  request?: Request
): AxiosError {
  if (error instanceof BaseAxiosError) return error;

  if (isTimeoutError(error)) {
    const message =
      config.timeoutErrorMessage ??
      (config.timeout ? `timeout of ${config.timeout}ms exceeded` : error.message);
    return withCause(new AxiosTimeoutError(message, config, request), error);
  }

  if (isAbortError(error)) {
    const { signal } = error as { signal?: AbortSignal };
    const message = isDefaultAbortReason(signal?.reason) ? "canceled" : error.message || "canceled";
    return withCause(new AxiosAbortError(message, config, request), error);
  }

  if (isNetworkError(error)) {
    return withCause(new AxiosNetworkError(error.message, config, error.request), error);
  }

  // e.g. a RateLimitError of a plugin that saw the response
  if (error instanceof BaseHttpError && error.response) {
    const code =
      error.status >= 500 ? AXIOS_ERROR_CODES.ERR_BAD_RESPONSE : AXIOS_ERROR_CODES.ERR_BAD_REQUEST;
    const response: AxiosResponse = {
      data: error.data,
      status: error.status,
      statusText: error.response.statusText,
      headers: withHeaderMethods(Object.fromEntries(error.response.headers.entries())),
      config,
      request: error.request
    };
    return withCause(
      new AxiosHttpError(error.message, config, code, error.request, response),
      error
    );
  }

  if (error instanceof ValidationError && !isParsableURL(buildFullURL(config))) {
    return withCause(
      new BaseAxiosError(error.message, config, AXIOS_ERROR_CODES.ERR_INVALID_URL),
      error
    );
  }

  const sizeLimit = error instanceof ValidationError && SIZE_LIMITS[error.field ?? ""];
  const wrapped = new BaseAxiosError(
    sizeLimit ? `${sizeLimit.message}: ${error.message}` : error.message,
    config,
    sizeLimit ? sizeLimit.code : error instanceof BaseError ? error.code : undefined,
    (error as { request?: Request }).request ?? request
  );
  return withCause(wrapped, error);
}
