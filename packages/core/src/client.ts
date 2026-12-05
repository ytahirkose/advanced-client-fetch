/**
 * Core HTTP client implementation
 */

import type {
  Client,
  ClientOptions,
  RequestOptions,
  Context,
  Transport,
  ResponseType,
  HttpMethod
} from './types';
import { compose } from './compose';
import { buildURL, mergeHeaders, normalizeBody, generateRequestId } from './utils';
import { combineTimeoutAndSignal } from './signal';
import {
  AdvancedClientFetchError,
  AdvancedClientFetchAbortError,
  NetworkError,
  ClientError,
  ServerError,
  BaseHttpError
} from './errors';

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
    interceptors = {}
  } = options;

  const allMiddleware = [...plugins];
  const run = compose(allMiddleware);

  async function request<T = any>(requestOptions: RequestOptions): Promise<T> {
    const url = buildURL(baseURL, requestOptions.url, requestOptions.query, paramsSerializer);
    const headers = mergeHeaders(defaultHeaders, requestOptions.headers);
    const body = normalizeBody(requestOptions.body, headers);

    const { signal: combinedSignal, cleanup } = combineTimeoutAndSignal(
      requestOptions.signal || signal,
      requestOptions.timeout || timeout
    );

    const requestId = generateRequestId();
    const useCredentials = requestOptions.withCredentials ?? withCredentials;

    let req = new Request(url, {
      method: requestOptions.method || 'GET',
      headers,
      body,
      signal: combinedSignal,
      ...(useCredentials ? { credentials: 'include' as RequestCredentials } : {})
    });

    try {
      if (interceptors.request) {
        for (const interceptor of interceptors.request) {
          req = await interceptor(req);
        }
      }

      const startTime = performance.now();
      const context: Context = {
        request: req,
        response: undefined,
        error: undefined,
        retryCount: 0,
        startTime,
        metadata: {
          requestId,
          ...requestOptions.meta
        },
        req,
        res: undefined,
        signal: combinedSignal,
        meta: {
          requestId,
          startTime,
          ...requestOptions.meta
        },
        state: {}
      };

      await run(context, async () => {
        try {
          let activeReq = context.req !== req ? context.req : context.request;
          if (context.signal && activeReq.signal !== context.signal) {
            activeReq = new Request(activeReq, { signal: context.signal });
          }
          context.req = activeReq;
          context.request = activeReq;

          const res = await transport(activeReq);
          context.res = res;
          context.response = res;
        } catch (error) {
          context.error = error as Error;
          throw error;
        }
      });

      const finalResponse = context.res ?? context.response;
      if (!finalResponse) {
        throw new Error('No response from transport');
      }
      context.res = finalResponse;
      context.response = finalResponse;

      const finalRequest = context.req !== req ? context.req : context.request;
      context.req = finalRequest;
      context.request = finalRequest;

      if (!validateStatus(finalResponse.status)) {
        const status = finalResponse.status;
        const message = `Request failed with status ${status}`;

        if (status >= 400 && status < 500) {
          throw new ClientError(message, status, finalRequest, finalResponse, undefined, requestId);
        } else if (status >= 500) {
          throw new ServerError(message, status, finalRequest, finalResponse, undefined, requestId);
        } else {
          throw new AdvancedClientFetchError(
            message,
            status,
            finalRequest,
            finalResponse,
            undefined,
            requestId
          );
        }
      }

      const data = await handleResponse<T>(finalResponse, finalRequest, requestOptions.responseType);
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

      return response as T;
    } catch (error) {
      throw transformError(error as Error, req, requestId);
    } finally {
      cleanup?.();
    }
  }

  const createMethod = (method: HttpMethod) => {
    return <T = any>(
      url: string,
      options: Omit<RequestOptions, 'url' | 'method'> = {}
    ): Promise<T> => {
      return request<T>({ ...options, url, method });
    };
  };

  const createMethodWithBody = (method: HttpMethod) => {
    return <
      T = unknown,
      D extends BodyInit | string | number | boolean | object | null =
        | BodyInit
        | string
        | number
        | boolean
        | object
        | null
    >(
      url: string,
      data?: D,
      options: Omit<RequestOptions, 'url' | 'method' | 'body'> = {}
    ): Promise<T> => {
      return request<T>({ ...options, url, method, body: data });
    };
  };

  const createResponseHelper = (responseType: ResponseType) => {
    return <T = any>(url: string, options: Omit<RequestOptions, 'url'> = {}): Promise<T> => {
      return request<T>({ ...options, url, responseType });
    };
  };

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
    stream: createResponseHelper('stream')
  });
}

/**
 * Default transport function
 */
const defaultTransport: Transport = async (request: Request): Promise<Response> => {
  try {
    return await fetch(request);
  } catch (error) {
    const err = error as Error;
    if (err?.name === 'AbortError' || request.signal?.aborted) {
      const reason = request.signal?.reason;
      const reasonMsg =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : err?.message || 'Request aborted';
      const isTimeout = reasonMsg.toLowerCase().includes('timeout');
      throw new AdvancedClientFetchAbortError(
        reasonMsg,
        isTimeout ? 'timeout' : 'aborted',
        request.signal
      );
    }
    throw new NetworkError(
      `Network error: ${err?.message || 'Unknown network error'}`,
      request
    );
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
 * Handle response based on response type
 */
async function handleResponse<T>(
  response: Response,
  request: Request,
  responseType?: ResponseType
): Promise<T> {
  if (response.status === 204 || response.status === 205 || response.status === 304) {
    return undefined as T;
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
        const contentType = response.headers.get('content-type');
        if (contentType?.includes('application/json')) {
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
 * Transform error to appropriate type
 */
function transformError(error: Error, request: Request, requestId?: string): Error {
  if (
    error instanceof BaseHttpError ||
    error instanceof AdvancedClientFetchAbortError ||
    error instanceof NetworkError
  ) {
    return error;
  }

  if (error.name === 'AbortError') {
    return new AdvancedClientFetchAbortError(error.message, 'aborted', request.signal);
  }

  if (error.message.includes('timeout') || error.message.includes('timed out')) {
    return new AdvancedClientFetchAbortError(error.message, 'timeout', request.signal);
  }

  if (
    error.message.includes('fetch') ||
    error.message.includes('network') ||
    error.message.includes('connection') ||
    error.message.includes('ECONN') ||
    error.message.includes('ENOTFOUND') ||
    error.message.includes('ETIMEDOUT')
  ) {
    return new NetworkError(`Network error: ${error.message}`, request);
  }

  const genericError = new Error(`Request failed: ${error.message}`);
  if (requestId) {
    (genericError as any).requestId = requestId;
  }
  return genericError;
}

/**
 * Create a client with default configuration
 */
export function createDefaultClient(): Client {
  return createClient({
    headers: {
      'User-Agent': 'advanced-client-fetch/1.3.0'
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
