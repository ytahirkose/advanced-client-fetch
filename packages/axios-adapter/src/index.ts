/**
 * Axios adapter for Advanced Client Fetch
 * Provides Axios-compatible interface
 */

import {
  BaseHttpError,
  isAbortError,
  isTimeoutError,
  isNetworkError,
  createClient,
  type ClientOptions,
  type RequestOptions
} from 'advanced-client-fetch';
import type {
  AxiosRequestConfig,
  AxiosResponse,
  AxiosError,
  AxiosInstance,
  AxiosInterceptorManager
} from './types';
import { AxiosErrorFactory, BaseAxiosError } from './errors';

export interface AxiosAdapterOptions extends ClientOptions {
  baseURL?: string;
  timeout?: number;
  headers?: Record<string, string>;
  validateStatus?: (status: number) => boolean;
  transformRequest?: ((data: unknown, headers?: Record<string, string>) => unknown)[];
  transformResponse?: ((data: unknown) => unknown)[];
  paramsSerializer?: (params: Record<string, unknown>) => string;
  maxRedirects?: number;
  withCredentials?: boolean;
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer' | 'stream' | 'document';
}

export interface AxiosAdapterInstance extends AxiosInstance {
  defaults: AxiosRequestConfig;
  interceptors: {
    request: AxiosInterceptorManager<AxiosRequestConfig>;
    response: AxiosInterceptorManager<AxiosResponse>;
  };
  VERSION: string;
}

/**
 * Create Axios-compatible adapter
 */
export function createAxiosAdapter(options: AxiosAdapterOptions = {}): AxiosAdapterInstance {
  const client = createClient({
    baseURL: options.baseURL,
    timeout: options.timeout,
    headers: options.headers,
    validateStatus: options.validateStatus,
    paramsSerializer: options.paramsSerializer,
    maxRedirects: options.maxRedirects,
    withCredentials: options.withCredentials,
    ...options
  });

  const requestInterceptors: Array<{
    id: number;
    onFulfilled?: (
      config: AxiosRequestConfig
    ) => AxiosRequestConfig | Promise<AxiosRequestConfig>;
    onRejected?: (error: AxiosError) => AxiosError | Promise<AxiosError>;
  }> = [];

  const responseInterceptors: Array<{
    id: number;
    onFulfilled?: (response: AxiosResponse) => AxiosResponse | Promise<AxiosResponse>;
    onRejected?: (error: AxiosError) => AxiosError | Promise<AxiosError>;
  }> = [];

  let interceptorId = 0;

  const defaultTransformsRequest = options.transformRequest ?? [];
  const defaultTransformsResponse = options.transformResponse ?? [];

  function runRequestTransforms(
    data: unknown,
    headers: Record<string, string> | undefined,
    transforms?: ((data: unknown, headers?: Record<string, string>) => unknown)[]
  ): unknown {
    const fns = transforms && transforms.length > 0 ? transforms : defaultTransformsRequest;
    let current = data;
    for (const fn of fns) {
      current = fn(current, headers);
    }
    return current;
  }

  function runResponseTransforms(
    data: unknown,
    transforms?: ((data: unknown) => unknown)[]
  ): unknown {
    const fns = transforms && transforms.length > 0 ? transforms : defaultTransformsResponse;
    let current = data;
    for (const fn of fns) {
      current = fn(current);
    }
    return current;
  }

  function convertResponse(response: any, config: AxiosRequestConfig): AxiosResponse {
    const transformedData = runResponseTransforms(response.data, config.transformResponse);
    return {
      data: transformedData,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers || {},
      config,
      request: response.request
    };
  }

  function convertConfig(config: AxiosRequestConfig): Omit<RequestOptions, 'url'> {
    const transformedBody =
      config.data !== undefined
        ? runRequestTransforms(config.data, config.headers, config.transformRequest)
        : undefined;

    const signal =
      config.signal ??
      (config.cancelToken && typeof (config.cancelToken as any).signal !== 'undefined'
        ? (config.cancelToken as any).signal
        : config.cancelToken instanceof AbortSignal
          ? config.cancelToken
          : undefined);

    const mappedResponseType =
      config.responseType === 'arraybuffer' ? 'arrayBuffer' : config.responseType;

    return {
      method: config.method?.toUpperCase() as any,
      headers: config.headers,
      body: transformedBody as any,
      timeout: config.timeout,
      signal,
      query: config.params,
      responseType: mappedResponseType,
      withCredentials: config.withCredentials
    };
  }

  async function applyRequestInterceptors(config: AxiosRequestConfig): Promise<AxiosRequestConfig> {
    let processedConfig = config;
    for (const interceptor of requestInterceptors) {
      if (interceptor.onFulfilled) {
        processedConfig = await interceptor.onFulfilled(processedConfig);
      }
    }
    return processedConfig;
  }

  async function applyResponseInterceptors(response: AxiosResponse): Promise<AxiosResponse> {
    let processedResponse = response;
    for (const interceptor of responseInterceptors) {
      if (interceptor.onFulfilled) {
        processedResponse = await interceptor.onFulfilled(processedResponse);
      }
    }
    return processedResponse;
  }

  async function applyErrorInterceptors(error: AxiosError): Promise<AxiosError> {
    let processedError = error;
    for (const interceptor of responseInterceptors) {
      if (interceptor.onRejected) {
        processedError = await interceptor.onRejected(processedError);
      }
    }
    return processedError;
  }

  async function executeRequest(config: AxiosRequestConfig): Promise<AxiosResponse> {
    try {
      const processedConfig = await applyRequestInterceptors(config);
      const targetUrl = processedConfig.url!;
      const response = await client.request({
        ...convertConfig(processedConfig),
        url: targetUrl,
        method: (processedConfig.method?.toUpperCase() || 'GET') as any
      });
      const axiosResponse = convertResponse(response, processedConfig);
      return await applyResponseInterceptors(axiosResponse);
    } catch (error) {
      throw await applyErrorInterceptors(transformError(error as Error, config));
    }
  }

  const adapter: AxiosAdapterInstance = {
    get: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'GET', url }),

    post: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'POST', url, data }),

    put: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'PUT', url, data }),

    patch: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'PATCH', url, data }),

    delete: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'DELETE', url }),

    head: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'HEAD', url }),

    options: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'OPTIONS', url }),

    request: (config: AxiosRequestConfig) => executeRequest(config),

    interceptors: {
      request: {
        use: (onFulfilled?: (config: any) => any, onRejected?: (error: any) => any) => {
          const id = ++interceptorId;
          requestInterceptors.push({ id, onFulfilled, onRejected });
          return id;
        },
        eject: (id: number) => {
          const index = requestInterceptors.findIndex((i) => i.id === id);
          if (index !== -1) {
            requestInterceptors.splice(index, 1);
          }
        },
        clear: () => {
          requestInterceptors.length = 0;
        }
      },
      response: {
        use: (onFulfilled?: (response: any) => any, onRejected?: (error: any) => any) => {
          const id = ++interceptorId;
          responseInterceptors.push({ id, onFulfilled, onRejected });
          return id;
        },
        eject: (id: number) => {
          const index = responseInterceptors.findIndex((i) => i.id === id);
          if (index !== -1) {
            responseInterceptors.splice(index, 1);
          }
        },
        clear: () => {
          responseInterceptors.length = 0;
        }
      }
    },

    defaults: {
      headers: options.headers || {},
      timeout: options.timeout || 0,
      baseURL: options.baseURL,
      validateStatus: options.validateStatus || ((status: number) => status >= 200 && status < 300),
      transformRequest: options.transformRequest || [],
      transformResponse: options.transformResponse || [],
      paramsSerializer: options.paramsSerializer,
      maxRedirects: options.maxRedirects || 5,
      withCredentials: options.withCredentials || false,
      responseType: options.responseType || 'json'
    },

    create: (config?: AxiosAdapterOptions) => createAxiosAdapter({ ...options, ...config }),

    CancelToken: {
      source: () => {
        const controller = new AbortController();
        return {
          token: controller.signal,
          cancel: (message?: string) => {
            controller.abort(message ? new Error(message) : undefined);
          }
        };
      }
    },

    isCancel: (value: unknown) =>
      isAbortError(value) || (value instanceof Error && value.name === 'AbortError'),

    isAxiosError: (payload: unknown): payload is AxiosError =>
      Boolean((payload as any)?.isAxiosError),

    VERSION: '1.2.0'
  } as any;

  return adapter;
}

/**
 * Transform error to Axios-compatible error
 */
function transformError(error: Error, config: AxiosRequestConfig): AxiosError {
  if (error instanceof BaseAxiosError) {
    return error;
  }

  if (isTimeoutError(error) || error.message.toLowerCase().includes('timeout')) {
    return AxiosErrorFactory.createTimeoutError(error.message, config);
  }

  if (isAbortError(error) || error.name === 'AbortError') {
    return AxiosErrorFactory.createAbortError(error.message, config);
  }

  if (isNetworkError(error)) {
    return AxiosErrorFactory.createNetworkError(error.message, config, error.request);
  }

  if (error instanceof BaseHttpError) {
    const axiosResponse: AxiosResponse | undefined = error.response
      ? {
          data: error.data,
          status: error.status,
          statusText: error.response.statusText,
          headers: Object.fromEntries(error.response.headers.entries()),
          config,
          request: error.request
        }
      : undefined;

    return AxiosErrorFactory.createHttpError(
      error.message,
      config,
      error.code,
      error.request,
      axiosResponse
    );
  }

  return new BaseAxiosError(error.message, config);
}

export { createAxiosAdapter as createAdapter };
export { createAxiosAdapter as createAxiosInstance };
export type { AxiosRequestConfig, AxiosResponse, AxiosError, AxiosInstance } from './types';
