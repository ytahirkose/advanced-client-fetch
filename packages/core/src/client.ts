/**
 * Core HTTP client implementation
 */

import type {
  Client,
  ClientOptions,
  ClientResponse,
  RequestOptions,
  Context,
  Transport,
  ResponseType,
  HttpMethod,
  Middleware,
  SSERequestOptions,
  NDJSONRequestOptions,
  FetchOptions,
  StandardSchemaV1
} from './types';
import { parseSSEStream, parseNDJSONStream, type SSEEvent } from './streaming';
import { compose } from './compose';
import {
  buildURL,
  attachStreamCleanup,
  attachResponseCleanup,
  copyResponseMeta,
  mergeHeaders,
  normalizeBody,
  generateRequestId,
  getBodySize,
  isReadableStream,
  registerRequestBody,
  cloneRequest,
  normalizeHeaderNames,
  CLIENT_SENSITIVE_HEADERS
} from './utils';
import { combineTimeoutAndSignal } from './signal';
import {
  AdvancedClientFetchError,
  AdvancedClientFetchAbortError,
  NetworkError,
  ClientError,
  ServerError,
  BaseError,
  BaseAbortError,
  TimeoutError,
  ValidationError,
  SecurityError
} from './errors';
import { createCookieJar, createCookieMiddleware } from './cookie-manager';
import { DEFAULT_USER_AGENT } from './version';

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
    paramsSerializer = defaultParamsSerializer,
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
  const extraSensitiveHeaders = Object.freeze(normalizeHeaderNames(clientSensitiveHeaders, 'sensitiveHeaders'));

  const allMiddleware: Middleware[] = [...plugins];
  if (cookies) {
    const jar = cookies === true ? createCookieJar() : cookies;
    allMiddleware.push(createCookieMiddleware(jar));
  }
  const run = compose(allMiddleware);

  async function request<T = any>(requestOptions: RequestOptions): Promise<ClientResponse<T>> {
    const requestId = generateRequestId();
    let req: Request | undefined;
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
        throw new ValidationError((error as Error).message, 'url', requestOptions.url);
      }

      const method = (requestOptions.method || 'GET').toUpperCase();
      const headers = mergeHeaders(defaultHeaders, requestOptions.headers);
      const body = normalizeBody(requestOptions.body, headers);

      if (requestOptions.maxBodyLength !== undefined && requestOptions.maxBodyLength >= 0) {
        const size = getBodySize(body);
        if (size !== undefined && size > requestOptions.maxBodyLength) {
          throw new ValidationError(
            `Request body size ${size} exceeds maxBodyLength of ${requestOptions.maxBodyLength} bytes`,
            'maxBodyLength',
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

      const init: RequestInit & { duplex?: 'half' } = {
        method,
        headers,
        body,
        signal: combinedSignal,
        ...(useCredentials ? { credentials: 'include' as RequestCredentials } : {}),
        ...(maxRedirects === 0 ? { redirect: 'manual' as RequestRedirect } : {})
      };
      if (isReadableStream(body)) {
        // Required by Node/undici (and the Fetch spec) for streaming request bodies
        init.duplex = 'half';
      }

      try {
        req = new Request(url, init);
      } catch (error) {
        throw new ValidationError(
          `Invalid request: ${(error as Error).message}`,
          'url',
          url
        );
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
      const perRequestMeta: Record<string, any> = {};
      // The client's list is a floor: a request's `meta.sensitiveHeaders` (array or string) can
      // only add names (merged below, after `requestOptions.meta`)
      const sensitiveHeaderNames = [
        ...new Set([
          ...extraSensitiveHeaders,
          ...normalizeHeaderNames(requestOptions.meta?.sensitiveHeaders, 'meta.sensitiveHeaders', true)
        ])
      ];
      if (requestOptions.responseType) perRequestMeta.responseType = requestOptions.responseType;
      if (requestOptions.retry !== undefined) perRequestMeta.retry = requestOptions.retry;
      if (requestOptions.cache !== undefined) perRequestMeta.cache = requestOptions.cache;
      if (requestOptions.onUploadProgress) {
        perRequestMeta.onUploadProgress = requestOptions.onUploadProgress;
      }
      if (requestOptions.onDownloadProgress) {
        perRequestMeta.onDownloadProgress = requestOptions.onDownloadProgress;
      }
      if (requestOptions.xsrfCookieName) perRequestMeta.xsrfCookieName = requestOptions.xsrfCookieName;
      if (requestOptions.xsrfHeaderName) perRequestMeta.xsrfHeaderName = requestOptions.xsrfHeaderName;

      const context: Context = {
        request: initialReq,
        response: undefined,
        error: undefined,
        retryCount: 0,
        startTime,
        metadata: {
          requestId,
          ...perRequestMeta,
          ...requestOptions.meta,
          ...(sensitiveHeaderNames.length > 0 ? { sensitiveHeaders: [...sensitiveHeaderNames] } : {})
        },
        req: initialReq,
        res: undefined,
        signal: combinedSignal,
        meta: {
          requestId,
          startTime,
          ...perRequestMeta,
          ...requestOptions.meta,
          ...(sensitiveHeaderNames.length > 0 ? { sensitiveHeaders: [...sensitiveHeaderNames] } : {}),
          // Same names on a channel a request's `meta` cannot override (plugins union both)
          ...(extraSensitiveHeaders.length > 0 ? { [CLIENT_SENSITIVE_HEADERS]: extraSensitiveHeaders } : {})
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

          // Node 20's undici links `Request.signal` to the init signal through a WeakRef. When
          // nothing else holds the Request (e.g. a custom transport that only settles on abort),
          // GC can drop that link and a timeout/abort never reaches the transport. Pin the Request
          // to its source signal for the duration of the call.
          const sourceSignal = c.signal ?? combinedSignal;
          const pinnedReq = activeReq;
          const pin = () => void pinnedReq;
          sourceSignal.addEventListener('abort', pin, { once: true });
          try {
            const res = fetchOptions
              ? await transport(activeReq, fetchOptions)
              : await transport(activeReq);
            c.res = res;
            c.response = res;
          } catch (error) {
            // Anything the transport throws is a transport-level failure: keep typed errors,
            // map aborts to abort errors and everything else to NetworkError (with `cause`).
            throw normalizeTransportError(error, activeReq);
          } finally {
            sourceSignal.removeEventListener('abort', pin);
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
        throw new NetworkError('No response from transport', finalRequest, undefined, undefined, requestId);
      }
      context.res = finalResponse;
      context.response = finalResponse;

      if (!validateStatus(finalResponse.status)) {
        const status = finalResponse.status;
        const message = `Request failed with status ${status}`;
        // Streamed / raw responses: do not read the error body here (an endless error stream,
        // e.g. an SSE keep-alive on a 5xx, would hang); it stays readable on `error.response`.
        const errorData =
          requestOptions.responseType === 'stream' || requestOptions.responseType === 'document'
            ? undefined
            : await readErrorBody(finalResponse, requestOptions.maxContentLength);

        if (status >= 400 && status < 500) {
          throw new ClientError(message, status, finalRequest, finalResponse, errorData, requestId);
        } else if (status >= 500) {
          throw new ServerError(message, status, finalRequest, finalResponse, errorData, requestId);
        } else {
          throw new AdvancedClientFetchError(
            message,
            status,
            finalRequest,
            finalResponse,
            errorData,
            requestId
          );
        }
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
        headers: Object.fromEntries(finalResponse.headers.entries()),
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
    }
  }

  const createMethod = (method: HttpMethod) => {
    return <T = any>(
      url: string,
      options: Omit<RequestOptions, 'url' | 'method'> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, method });
    };
  };

  const createMethodWithBody = (method: HttpMethod) => {
    return <T = any>(
      url: string,
      data?: unknown,
      options: Omit<RequestOptions, 'url' | 'method' | 'body'> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, method, body: data as RequestOptions['body'] });
    };
  };

  const createResponseHelper = (responseType: ResponseType) => {
    return <T = any>(
      url: string,
      options: Omit<RequestOptions, 'url' | 'responseType'> = {}
    ): Promise<ClientResponse<T>> => {
      return request<T>({ ...options, url, responseType });
    };
  };

  const createStreamError = (res: ClientResponse<any>): Error => {
    const status = res.status;
    const message = `Request failed with status ${status}`;
    const requestId = res.meta?.requestId as string | undefined;
    if (status >= 400 && status < 500) {
      return new ClientError(message, status, res.request, undefined, undefined, requestId);
    }
    if (status >= 500) {
      return new ServerError(message, status, res.request, undefined, undefined, requestId);
    }
    return new AdvancedClientFetchError(
      message,
      status,
      res.request,
      undefined,
      undefined,
      requestId
    );
  };

  async function* sse(url: string, sseOptions: SSERequestOptions = {}): AsyncGenerator<SSEEvent> {
    const { maxEventBytes, maxEvents, stopOnDone, signal: reqSignal, ...rest } = sseOptions;
    const effectiveSignal = reqSignal ?? signal;
    const res = await request<ReadableStream<Uint8Array> | null>({
      ...rest,
      url,
      headers: mergeHeaders({ Accept: 'text/event-stream' }, rest.headers),
      responseType: 'stream',
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });

    if (res.status < 200 || res.status >= 300) {
      await res.data?.cancel().catch(() => {});
      throw createStreamError(res);
    }

    if (!res.data) {
      return;
    }

    yield* parseSSEStream(res.data, {
      ...(maxEventBytes !== undefined ? { maxEventBytes } : {}),
      ...(maxEvents !== undefined ? { maxEvents } : {}),
      ...(stopOnDone !== undefined ? { stopOnDone } : {}),
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });
  }

  async function* ndjson<T = unknown>(
    url: string,
    ndjsonOptions: NDJSONRequestOptions = {}
  ): AsyncGenerator<T> {
    const { maxLineBytes, maxEvents, ignoreInvalidLines, signal: reqSignal, ...rest } = ndjsonOptions;
    const effectiveSignal = reqSignal ?? signal;
    const res = await request<ReadableStream<Uint8Array> | null>({
      ...rest,
      url,
      headers: mergeHeaders({ Accept: 'application/x-ndjson' }, rest.headers),
      responseType: 'stream',
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });

    if (res.status < 200 || res.status >= 300) {
      await res.data?.cancel().catch(() => {});
      throw createStreamError(res);
    }

    if (!res.data) {
      return;
    }

    yield* parseNDJSONStream<T>(res.data, {
      ...(maxLineBytes !== undefined ? { maxLineBytes } : {}),
      ...(maxEvents !== undefined ? { maxEvents } : {}),
      ...(ignoreInvalidLines !== undefined ? { ignoreInvalidLines } : {}),
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });
  }

  return Object.assign(request, {
    request,
    get: createMethod('GET'),
    post: createMethodWithBody('POST'),
    put: createMethodWithBody('PUT'),
    patch: createMethodWithBody('PATCH'),
    delete: createMethod('DELETE'),
    head: createMethod('HEAD'),
    options: createMethod('OPTIONS'),
    json: createResponseHelper('json'),
    text: createResponseHelper('text'),
    blob: createResponseHelper('blob'),
    arrayBuffer: createResponseHelper('arrayBuffer'),
    stream: createResponseHelper('stream'),
    sse,
    ndjson
  }) as Client;
}

const CONTROLLED_FETCH_KEYS = ['method', 'headers', 'body', 'signal', 'redirect'];

/**
 * Shallow-merge client and request `fetchOptions`, dropping keys the client controls itself.
 */
function mergeFetchOptions(
  base: FetchOptions | undefined,
  override: FetchOptions | undefined
): FetchOptions | undefined {
  if (!base && !override) return undefined;
  const merged: Record<string, unknown> = { ...base, ...override };
  for (const key of CONTROLLED_FETCH_KEYS) delete merged[key];
  return Object.keys(merged).length > 0 ? (merged as FetchOptions) : undefined;
}

/**
 * Run a Standard Schema v1 validator and return its output value, or throw a ValidationError
 * describing the issues.
 */
async function validateWithSchema(schema: StandardSchemaV1, value: unknown): Promise<unknown> {
  const standard = schema?.['~standard'];
  if (!standard || typeof standard.validate !== 'function') {
    throw new ValidationError(
      'schema must implement the Standard Schema v1 interface (`~standard.validate`)',
      'schema',
      undefined
    );
  }
  const result = await standard.validate(value);
  if (result.issues) {
    const summary = result.issues
      .slice(0, 5)
      .map((issue) => {
        const path = (issue.path ?? [])
          .map((p) => String(typeof p === 'object' && p !== null ? (p as { key: PropertyKey }).key : p))
          .join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join('; ');
    throw new ValidationError(
      `Response failed schema validation: ${summary}`,
      'schema',
      result.issues
    );
  }
  return (result as { value: unknown }).value;
}

/**
 * Error the stream with a ValidationError (and cancel the source) once more than `maxBytes` bytes
 * have been read.
 */
function limitStreamBytes(stream: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          total += value.byteLength;
          if (total > maxBytes) {
            reader.cancel().catch(() => {});
            controller.error(
              new ValidationError(
                `Response size exceeds maxContentLength of ${maxBytes} bytes`,
                'maxContentLength',
                total
              )
            );
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      }
    },
    { highWaterMark: 0 }
  );
}

/**
 * Convert an aborted signal / AbortError into a typed abort error.
 * Timeouts are detected from the signal's reason (TimeoutError), never from message text.
 */
function toAbortError(signal: AbortSignal | undefined, error?: any): BaseAbortError {
  const reason = signal?.reason;
  if (reason instanceof BaseAbortError && !(reason instanceof TimeoutError)) {
    return reason;
  }
  const isTimeout =
    reason instanceof TimeoutError ||
    reason?.name === 'TimeoutError' ||
    error?.name === 'TimeoutError';
  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : error?.message || 'Request aborted';
  return new AdvancedClientFetchAbortError(message, isTimeout ? 'timeout' : 'aborted', signal);
}

/** Find an `ESSRF` error (thrown by `createSafeLookup`) in an error's `cause` chain. */
function findSSRFCause(error: unknown): (Error & { address?: string }) | undefined {
  let current: any = error;
  for (let depth = 0; current && depth < 5; depth++) {
    if (current.code === 'ESSRF') return current;
    current = current.cause;
  }
  return undefined;
}

function normalizeTransportError(error: unknown, request: Request): Error {
  if (error instanceof BaseError) return error;
  const err = error as Error;
  if (request.signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return toAbortError(request.signal, err);
  }
  const ssrf = findSSRFCause(error);
  if (ssrf) {
    // Connection refused by the connect-time guard (createSafeLookup): surface it as a typed
    // SecurityError instead of a generic "fetch failed" NetworkError.
    const securityError = new SecurityError(ssrf.message, 'ssrf', request.url);
    try {
      Object.defineProperty(securityError, 'cause', { value: error, configurable: true, writable: true });
    } catch {
      // ignore
    }
    return securityError;
  }
  const networkError = new NetworkError(
    `Network error: ${err?.message || String(error) || 'Unknown network error'}`,
    request
  );
  try {
    Object.defineProperty(networkError, 'cause', { value: error, configurable: true, writable: true });
  } catch {
    // ignore
  }
  return networkError;
}

/**
 * Default transport function
 */
const defaultTransport: Transport = async (
  request: Request,
  fetchOptions?: FetchOptions
): Promise<Response> => {
  try {
    return await (fetchOptions ? fetch(request, fetchOptions as RequestInit) : fetch(request));
  } catch (error) {
    const err = error as Error;
    if (request.signal?.aborted || err?.name === 'AbortError') {
      throw toAbortError(request.signal, err);
    }
    throw normalizeTransportError(err, request);
  }
};

/**
 * Default query parameter serializer
 */
const defaultParamsSerializer = (params: Record<string, any>): string => {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      if (Array.isArray(value)) {
        value.forEach((v) => searchParams.append(key, String(v)));
      } else {
        searchParams.set(key, String(value));
      }
    }
  });

  return searchParams.toString();
};

/**
 * Default status validator
 */
const defaultValidateStatus = (status: number): boolean => {
  return status >= 200 && status < 300;
};

/**
 * Read a response body while enforcing a byte limit
 */
async function readLimitedBody(response: Response, maxBytes: number): Promise<Response> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new ValidationError(
        `Response size ${contentLength} exceeds maxContentLength of ${maxBytes} bytes`,
        'maxContentLength',
        parsed
      );
    }
  }
  if (!response.body) return response;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ValidationError(
        `Response size exceeds maxContentLength of ${maxBytes} bytes`,
        'maxContentLength',
        total
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(bytes, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

/**
 * Best-effort read of an error response body (JSON when declared, otherwise text).
 * Reads from a clone so `error.response` stays readable.
 */
async function readErrorBody(response: Response, maxBytes?: number): Promise<unknown> {
  if (!response.body || response.bodyUsed) return undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const clone = response.clone();
    const contentLength = clone.headers.get('content-length');
    const limit = maxBytes !== undefined && maxBytes >= 0 ? maxBytes : 1024 * 1024;
    if (contentLength) {
      const parsed = parseInt(contentLength, 10);
      if (Number.isFinite(parsed) && parsed > limit) {
        // Do not await tee-branch cancel: it stays pending until error.response.body is consumed/cancelled.
        clone.body?.cancel().catch(() => {});
        return undefined;
      }
    }
    if (!clone.body) return undefined;
    reader = clone.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        // Do not await tee-branch cancel: it waits for the original response branch.
        reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
    if (total === 0) return undefined;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    if (!text) return undefined;
    const contentType = (clone.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('json')) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }
    return text;
  } catch {
    reader?.cancel().catch(() => {});
    return undefined;
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // ignore
    }
  }
}

/**
 * Handle response based on response type
 */
async function handleResponse<T>(
  response: Response,
  request: Request,
  responseType?: ResponseType,
  maxContentLength?: number,
  signal?: AbortSignal
): Promise<T> {
  if (response.status === 204 || response.status === 205 || response.status === 304) {
    return undefined as T;
  }

  if (maxContentLength !== undefined && maxContentLength >= 0) {
    if (responseType === 'stream' || responseType === 'document') {
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        const parsed = parseInt(contentLength, 10);
        if (Number.isFinite(parsed) && parsed > maxContentLength) {
          await response.body?.cancel().catch(() => {});
          throw new ValidationError(
            `Response size ${contentLength} exceeds maxContentLength of ${maxContentLength} bytes`,
            'maxContentLength',
            parsed
          );
        }
      }
      if (response.body) {
        // No (or a lying) Content-Length: enforce the limit while the caller reads the stream
        const limited = limitStreamBytes(response.body, maxContentLength);
        const original = response;
        response = new Response(limited, {
          status: original.status,
          statusText: original.statusText,
          headers: original.headers
        });
        copyResponseMeta(response, original);
      }
    } else {
      response = await readLimitedBody(response, maxContentLength);
    }
  }

  try {
    switch (responseType) {
      case 'json': {
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      case 'text':
        return (await response.text()) as T;
      case 'blob':
        return (await response.blob()) as T;
      case 'arrayBuffer':
        return (await response.arrayBuffer()) as T;
      case 'stream':
        return response.body as T;
      case 'document':
        return response as T;
      default: {
        const contentType = response.headers.get('content-type')?.toLowerCase();
        if (contentType?.includes('application/json') || contentType?.includes('+json')) {
          const text = await response.text();
          return (text ? JSON.parse(text) : undefined) as T;
        }
        if (contentType?.includes('text/')) {
          return (await response.text()) as T;
        }
        return response as T;
      }
    }
  } catch (error) {
    // Typed errors raised while reading the body (e.g. SecurityError from a size limit) win
    if (error instanceof BaseError) throw error;
    // A timeout / user abort while the body is read is an abort, not a parse failure
    const abortSignal = signal ?? request.signal;
    const name = (error as Error | undefined)?.name;
    if (abortSignal?.aborted || name === 'AbortError' || name === 'TimeoutError') {
      throw toAbortError(abortSignal, error);
    }
    throw new AdvancedClientFetchError(
      `Failed to parse response: ${(error as Error).message}`,
      response.status,
      request,
      response,
      error
    );
  }
}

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
function transformError(error: unknown, request: Request | undefined, requestId?: string): Error {
  if (error instanceof BaseError) {
    return error;
  }

  const err: Error =
    error instanceof Error ? error : new Error(typeof error === 'string' ? error : String(error));

  if (err.name === 'AbortError' || err.name === 'TimeoutError' || request?.signal?.aborted) {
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

/**
 * Create a client with default configuration
 */
export function createDefaultClient(): Client {
  return createClient({
    headers: {
      'User-Agent': DEFAULT_USER_AGENT
    }
  });
}

/**
 * Create a client for a specific base URL
 */
export function createClientFor(
  baseURL: string,
  options: Omit<ClientOptions, 'baseURL'> = {}
): Client {
  return createClient({
    ...options,
    baseURL
  });
}

export type { Client, ClientOptions } from './types';
