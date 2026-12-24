/**
 * Core HTTP client implementation
 */

import { compose } from "./compose";
import { createCookieJar } from "./cookies/jar";
import { createCookieMiddleware } from "./cookies/middleware";
import { createStatusError, NetworkError, ValidationError } from "./errors";
import {
  CLIENT_SENSITIVE_HEADERS,
  mergeHeaders,
  normalizeHeaderNames,
  RETURN_REDIRECT_RESPONSE
} from "./headers";
import {
  cloneRequest,
  getBodySize,
  isReadableStream,
  normalizeBody,
  registerRequestBody
} from "./request-body";
import { attachResponseCleanup, attachStreamCleanup } from "./response";
import { handleResponse, readErrorBody, validateWithSchema } from "./response-body";
import { combineTimeoutAndSignal, createRequestPins } from "./signal";
import { createStreamMethods } from "./stream-methods";
import {
  defaultTransport,
  mergeFetchOptions,
  normalizeTransportError,
  transformError
} from "./transport";
import type {
  Client,
  ClientOptions,
  ClientResponse,
  Context,
  HttpMethod,
  Middleware,
  RequestOptions,
  ResponseType
} from "./types";
import { buildURL } from "./url";
import { generateRequestId } from "./utils";
import { DEFAULT_USER_AGENT } from "./version";

/**
 * Create a new HTTP client
 */
export function createClient(options: ClientOptions = {}): Client {
  const {
    baseURL,
    headers: defaultHeaders = {},
    transport = defaultTransport,
    plugins = [],
    timeout = 0,
    signal,
    paramsSerializer,
    validateStatus = defaultValidateStatus,
    withCredentials = false,
    interceptors = {},
    maxRedirects: clientMaxRedirects,
    cookies,
    allowAbsoluteUrls: clientAllowAbsoluteUrls = true,
    fetchOptions: clientFetchOptions,
    sensitiveHeaders: clientSensitiveHeaders
  } = options;
  // Validated once, here: an invalid name is a ConfigurationError at creation, never per request
  const extraSensitiveHeaders = Object.freeze(
    normalizeHeaderNames(clientSensitiveHeaders, "sensitiveHeaders")
  );

  const allMiddleware: Middleware[] = [...plugins];
  if (cookies) {
    const jar = cookies === true ? createCookieJar() : cookies;
    allMiddleware.push(createCookieMiddleware(jar));
  }
  const run = compose(allMiddleware);

  async function request<T = any>(requestOptions: RequestOptions): Promise<ClientResponse<T>> {
    const requestId = generateRequestId();
    let req: Request | undefined;
    const pins = createRequestPins();
    let cleanup: (() => void) | undefined;
    let clearTimer: (() => void) | undefined;

    try {
      let url: string;
      try {
        url = buildURL(
          baseURL,
          requestOptions.url,
          requestOptions.query,
          paramsSerializer,
          requestOptions.allowAbsoluteUrls ?? clientAllowAbsoluteUrls
        );
      } catch (error) {
        throw new ValidationError((error as Error).message, "url", requestOptions.url);
      }

      const method = (requestOptions.method || "GET").toUpperCase();
      const headers = mergeHeaders(defaultHeaders, requestOptions.headers);
      const body = normalizeBody(requestOptions.body, headers);

      if (requestOptions.maxBodyLength !== undefined && requestOptions.maxBodyLength >= 0) {
        const size = getBodySize(body);
        if (size !== undefined && size > requestOptions.maxBodyLength) {
          throw new ValidationError(
            `Request body size ${size} exceeds maxBodyLength of ${requestOptions.maxBodyLength} bytes`,
            "maxBodyLength",
            size
          );
        }
      }

      const combined = combineTimeoutAndSignal(
        requestOptions.signal || signal,
        requestOptions.timeout ?? timeout
      );
      cleanup = combined.cleanup;
      clearTimer = combined.clearTimer;
      const combinedSignal = combined.signal;

      const useCredentials = requestOptions.withCredentials ?? withCredentials;
      const maxRedirects = requestOptions.maxRedirects ?? clientMaxRedirects;

      const init: RequestInit & { duplex?: "half" } = {
        method,
        headers,
        body,
        signal: combinedSignal,
        ...(useCredentials ? { credentials: "include" as RequestCredentials } : {}),
        ...(maxRedirects === 0 ? { redirect: "manual" as RequestRedirect } : {})
      };
      if (isReadableStream(body)) {
        // Required by Node/undici (and the Fetch spec) for streaming request bodies
        init.duplex = "half";
      }

      try {
        req = new Request(url, init);
      } catch (error) {
        throw new ValidationError(`Invalid request: ${(error as Error).message}`, "url", url);
      }
      registerRequestBody(req, body);

      if (interceptors.request) {
        for (const interceptor of interceptors.request) {
          req = await interceptor(req);
        }
      }
      const initialReq: Request = req;
      const fetchOptions = mergeFetchOptions(clientFetchOptions, requestOptions.fetchOptions);

      const startTime = performance.now();
      const meta = createContextMeta(requestOptions, extraSensitiveHeaders);
      const context: Context = {
        request: initialReq,
        response: undefined,
        error: undefined,
        retryCount: 0,
        startTime,
        metadata: { requestId, ...meta },
        req: initialReq,
        res: undefined,
        signal: combinedSignal,
        meta: {
          requestId,
          startTime,
          ...meta,
          // Same names on a channel a request's `meta` cannot override (plugins union both)
          ...(extraSensitiveHeaders.length > 0
            ? { [CLIENT_SENSITIVE_HEADERS]: extraSensitiveHeaders }
            : {}),
          ...(maxRedirects === 0 ? { [RETURN_REDIRECT_RESPONSE]: true } : {})
        },
        state: {}
      };

      // The terminal handler receives the context it was dispatched with: plugins may fork the
      // context (dedupe, SWR revalidation) so shared/background calls never touch the caller's.
      await run(context, async (forked?: Context) => {
        const c = forked ?? context;
        try {
          let activeReq = c.req !== initialReq ? c.req : c.request;
          if (c.signal && activeReq.signal !== c.signal) {
            activeReq = cloneRequest(activeReq, { signal: c.signal });
          }
          c.req = activeReq;
          c.request = activeReq;

          pins.add(activeReq, c.signal ?? combinedSignal);
          try {
            const res = fetchOptions
              ? await transport(activeReq, fetchOptions)
              : await transport(activeReq);
            pins.hold(res, activeReq);
            c.res = res;
            c.response = res;
          } catch (error) {
            // Anything the transport throws is a transport-level failure: keep typed errors,
            // map aborts to abort errors and everything else to NetworkError (with `cause`).
            throw normalizeTransportError(error, activeReq);
          }
        } catch (error) {
          c.error = error as Error;
          throw error;
        }
      });

      const finalRequest = context.req !== initialReq ? context.req : context.request;
      context.req = finalRequest;
      context.request = finalRequest;
      req = finalRequest;

      const finalResponse = context.res ?? context.response;
      if (!finalResponse) {
        throw new NetworkError(
          "No response from transport",
          finalRequest,
          undefined,
          undefined,
          requestId
        );
      }
      context.res = finalResponse;
      context.response = finalResponse;

      if (!validateStatus(finalResponse.status)) {
        const status = finalResponse.status;
        // Streamed / raw responses: do not read the error body here (an endless error stream,
        // e.g. an SSE keep-alive on a 5xx, would hang); it stays readable on `error.response`.
        const errorData =
          requestOptions.responseType === "stream" || requestOptions.responseType === "document"
            ? undefined
            : await readErrorBody(finalResponse, requestOptions.maxContentLength);

        throw createStatusError(status, finalRequest, finalResponse, errorData, requestId);
      }

      let data: T = await handleResponse<T>(
        finalResponse,
        finalRequest,
        requestOptions.responseType,
        requestOptions.maxContentLength,
        combinedSignal
      );

      if (requestOptions.schema) {
        data = (await validateWithSchema(requestOptions.schema, data)) as T;
      }

      if (isReadableStream(data)) pins.hold(data, finalRequest);

      // The body of a streamed/raw response is read after this function returns. Keep the caller's
      // AbortSignal linked to the underlying fetch until the body is finished (otherwise aborting
      // after the headers arrived would no longer cancel the download). The timeout itself only
      // covers the time until the response headers, as before.
      if (cleanup) {
        if (isReadableStream(data)) {
          clearTimer?.();
          data = attachStreamCleanup(data as unknown as ReadableStream<Uint8Array>, cleanup) as T;
          cleanup = undefined;
        } else if (data instanceof Response && data.body && !data.bodyUsed) {
          // Raw Response: keep the caller's signal linked until its body is read or cancelled,
          // then detach (a long-lived client signal must not collect one listener per request).
          clearTimer?.();
          data = attachResponseCleanup(data, cleanup) as T;
          cleanup = undefined;
        }
      }
      const endTime = performance.now();
      const duration = endTime - startTime;

      let response: any = {
        data,
        status: finalResponse.status,
        statusText: finalResponse.statusText,
        headers: headersToRecord(finalResponse.headers),
        config: finalRequest,
        request: finalRequest,
        meta: {
          ...context.meta,
          duration,
          startTime,
          endTime
        }
      };

      if (interceptors.response) {
        for (const interceptor of interceptors.response) {
          response = await interceptor(response);
        }
      }

      requestOptions.onResponse?.(finalResponse);

      return response as ClientResponse<T>;
    } catch (error) {
      const finalError = transformError(error, req, requestId);
      try {
        requestOptions.onError?.(finalError);
      } catch {
        // never let a faulty onError callback mask the original error
      }
      throw finalError;
    } finally {
      cleanup?.();
      pins.release();
    }
  }

  const createMethod = (method: HttpMethod) => {
    return <T = any>(
      url: string,
      options: Omit<RequestOptions, "url" | "method"> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, method });
    };
  };

  const createMethodWithBody = (method: HttpMethod) => {
    return <T = any>(
      url: string,
      data?: unknown,
      options: Omit<RequestOptions, "url" | "method" | "body"> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, method, body: data as RequestOptions["body"] });
    };
  };

  const createResponseHelper = (responseType: ResponseType) => {
    return <T = any>(
      url: string,
      options: Omit<RequestOptions, "url" | "responseType"> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, responseType });
    };
  };

  return Object.assign(request, {
    request,
    get: createMethod("GET"),
    post: createMethodWithBody("POST"),
    put: createMethodWithBody("PUT"),
    patch: createMethodWithBody("PATCH"),
    delete: createMethod("DELETE"),
    head: createMethod("HEAD"),
    options: createMethod("OPTIONS"),
    json: createResponseHelper("json"),
    text: createResponseHelper("text"),
    blob: createResponseHelper("blob"),
    arrayBuffer: createResponseHelper("arrayBuffer"),
    stream: createResponseHelper("stream"),
    ...createStreamMethods(request, signal)
  }) as Client;
}

/** Request options that plugins read from `ctx.meta`. */
const META_OPTIONS = [
  "responseType",
  "retry",
  "cache",
  "onUploadProgress",
  "onDownloadProgress",
  "xsrfCookieName",
  "xsrfHeaderName"
] as const;

function createContextMeta(
  options: RequestOptions,
  clientSensitiveHeaders: readonly string[]
): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  for (const key of META_OPTIONS) {
    if (options[key] !== undefined) meta[key] = options[key];
  }
  Object.assign(meta, options.meta);
  // The client's list is a floor: a request's `meta.sensitiveHeaders` (array or string) can only
  // add names
  const sensitiveHeaders = new Set([
    ...clientSensitiveHeaders,
    ...normalizeHeaderNames(options.meta?.sensitiveHeaders, "meta.sensitiveHeaders", true)
  ]);
  if (sensitiveHeaders.size > 0) meta.sensitiveHeaders = [...sensitiveHeaders];
  return meta;
}

/** Plain object of the headers; several `Set-Cookie` headers are joined instead of losing all but one. */
function headersToRecord(headers: Headers): Record<string, string> {
  const record = Object.fromEntries(headers.entries());
  if ("set-cookie" in record) record["set-cookie"] = headers.get("set-cookie") ?? "";
  return record;
}

/**
 * Default status validator
 */
const defaultValidateStatus = (status: number): boolean => {
  return status >= 200 && status < 300;
};

/**
 * Create a client with default configuration
 */
export function createDefaultClient(): Client {
  return createClient({
    headers: {
      "User-Agent": DEFAULT_USER_AGENT
    }
  });
}

/**
 * Create a client for a specific base URL
 */
export function createClientFor(
  baseURL: string,
  options: Omit<ClientOptions, "baseURL"> = {}
): Client {
  return createClient({
    ...options,
    baseURL
  });
}

export type { Client, ClientOptions } from "./types";
