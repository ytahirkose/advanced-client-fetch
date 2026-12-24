/**
 * Axios-compatible types for Advanced Client Fetch
 */

import type { Request } from "advanced-client-fetch";

export type AxiosRequestTransformer = (
  this: AxiosRequestConfig,
  data: any,
  headers: Record<string, any>
) => unknown;

export type AxiosResponseTransformer = (
  this: AxiosRequestConfig,
  data: any,
  headers: Record<string, any>,
  status: number
) => unknown;

export interface AxiosInterceptorOptions {
  /** Skip the interceptor for requests this returns `false` for */
  runWhen?: ((config: AxiosRequestConfig) => boolean) | null;
}

// Axios-compatible request config
export interface AxiosRequestConfig {
  url?: string;
  method?: string;
  baseURL?: string;
  /**
   * When `false`, `url` is always appended to `baseURL` even if it is absolute or protocol-relative
   * (axios >= 1.8 option). Use it when `url` can come from user input. Default: `true`.
   */
  allowAbsoluteUrls?: boolean;
  /**
   * Flat headers, optionally with axios-style `common` / per-method (`get`, `post`, ...) groups.
   * In interceptors and `transformRequest` the object also has the `AxiosHeaders` methods `get`,
   * `set`, `has` and `delete` (case-insensitive).
   */
  headers?: Record<string, any>;
  /** Query parameters (`URLSearchParams` are sent as they are) */
  params?: Record<string, any>;
  data?: unknown;
  timeout?: number;
  /** Message of the timeout error instead of `timeout of <n>ms exceeded` */
  timeoutErrorMessage?: string;
  signal?: AbortSignal;
  validateStatus?: ((status: number) => boolean) | null;
  /** One function or a list; `this` is the request config */
  transformRequest?: AxiosRequestTransformer | AxiosRequestTransformer[];
  /** One function or a list, called with the parsed body; `this` is the request config */
  transformResponse?: AxiosResponseTransformer | AxiosResponseTransformer[];
  paramsSerializer?:
    | ((params: Record<string, any>) => string)
    | { serialize?: (params: Record<string, any>) => string };
  maxRedirects?: number;
  withCredentials?: boolean;
  responseType?: "json" | "text" | "blob" | "arraybuffer" | "stream" | "document";
  maxContentLength?: number;
  maxBodyLength?: number;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  proxy?: {
    host: string;
    port: number;
    auth?: {
      username: string;
      password: string;
    };
  };
  auth?: {
    username: string;
    password: string;
  };
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  xsrfCookieName?: string;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  xsrfHeaderName?: string;
  /** Requires the `progress()` plugin in the adapter's `plugins` option */
  onUploadProgress?: (progressEvent: any) => void;
  /** Requires the `progress()` plugin in the adapter's `plugins` option */
  onDownloadProgress?: (progressEvent: any) => void;
  cancelToken?: any;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  adapter?: any;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  decompress?: boolean;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  socketPath?: string;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  httpAgent?: any;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  httpsAgent?: any;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  family?: 4 | 6;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  lookup?: any;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  beforeRedirect?: (options: any, responseDetails: any) => void;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  transitional?: {
    silentJSONParsing?: boolean;
    forcedJSONParsing?: boolean;
    clarifyTimeoutError?: boolean;
  };
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  env?: {
    FormData?: any;
  };
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  formSerializer?: {
    visitor?: (value: any, key: string, path: string, helpers: any) => any;
    dots?: boolean;
    metaTokens?: boolean;
    indexes?: boolean;
  };
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  maxRate?: number | [number, number];
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  onRateLimit?: (retryAfter: number, options: any) => void;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  onRedirect?: (options: any, responseDetails: any) => void;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  onResponse?: (response: AxiosResponse) => void;
  /** @deprecated Not supported by the fetch-based adapter; has no effect. */
  onError?: (error: AxiosError) => void;
}

// Axios-compatible response
export interface AxiosResponse<T = any> {
  data: T;
  status: number;
  statusText: string;
  /**
   * Lower-case names; `set-cookie` is an array. Also has the case-insensitive methods `get`, `has`
   * and `getSetCookie`.
   */
  headers: Record<string, any>;
  config: AxiosRequestConfig;
  request: Request;
}

// Axios-compatible error
export interface AxiosError<T = any> extends Error {
  config: AxiosRequestConfig;
  code?: string;
  status?: number;
  request?: Request;
  response?: AxiosResponse<T>;
  isAxiosError: boolean;
  toJSON(): object;
}

// Axios instance interface
export interface AxiosInstance {
  <T = any>(config: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  <T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;

  request<T = any>(config: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  request<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  get<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  head<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  options<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  post<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  put<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  patch<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>>;

  defaults: AxiosRequestConfig;
  interceptors: {
    request: AxiosInterceptorManager<AxiosRequestConfig>;
    response: AxiosInterceptorManager<AxiosResponse>;
  };

  create(config?: AxiosRequestConfig): AxiosInstance;
  getUri(config?: AxiosRequestConfig): string;
  CancelToken: any;
  isCancel(value: any): boolean;
  all<T>(values: (T | Promise<T>)[]): Promise<T[]>;
  spread<T, R>(callback: (...args: T[]) => R): (array: T[]) => R;
  isAxiosError(payload: any): payload is AxiosError;
}

// Interceptor manager interface
export interface AxiosInterceptorManager<V> {
  use<T = V>(
    onFulfilled?: (value: V) => T | Promise<T>,
    onRejected?: (error: any) => any,
    options?: AxiosInterceptorOptions
  ): number;
  eject(id: number): void;
  clear(): void;
}

// Cancel token interface
export interface CancelToken {
  promise: Promise<Cancel>;
  reason?: Cancel;
  throwIfRequested(): void;
}

export interface Cancel {
  message?: string;
}

export type Canceler = (message?: string) => void;

export interface CancelTokenSource {
  token: CancelToken;
  cancel: Canceler;
}

export interface CancelTokenStatic {
  new (executor: (cancel: Canceler) => void): CancelToken;
  source(): CancelTokenSource;
}

// Static properties
export interface AxiosStatic extends AxiosInstance {
  create(config?: AxiosRequestConfig): AxiosInstance;
  Cancel: any;
  CancelToken: CancelTokenStatic;
  isCancel(value: any): boolean;
  all<T>(values: (T | Promise<T>)[]): Promise<T[]>;
  spread<T, R>(callback: (...args: T[]) => R): (array: T[]) => R;
  isAxiosError(payload: any): payload is AxiosError;
}
