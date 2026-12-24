/**
 * Axios adapter for Advanced Client Fetch
 * Provides an Axios-compatible interface on top of the fetch-based core client.
 */

import {
  BaseError,
  BaseHttpError,
  isAbortError,
  isTimeoutError,
  isNetworkError,
  createClient,
  type ClientOptions,
  type RequestOptions,
  type ResponseType
} from 'advanced-client-fetch';
import type {
  AxiosRequestConfig,
  AxiosResponse,
  AxiosError,
  AxiosInstance,
  AxiosInterceptorManager
} from './types';
import {
  AxiosErrorFactory,
  BaseAxiosError,
  AxiosHttpError,
  AXIOS_ERROR_CODES
} from './errors';

declare const __ADAPTER_VERSION__: string | undefined;

/** Adapter version (injected from package.json at build time) */
export const VERSION: string =
  typeof __ADAPTER_VERSION__ !== 'undefined' && __ADAPTER_VERSION__
    ? __ADAPTER_VERSION__
    : '0.0.0-dev';

export interface AxiosAdapterOptions extends Omit<ClientOptions, 'headers' | 'paramsSerializer' | 'validateStatus'> {
  baseURL?: string;
  /** See {@link AxiosRequestConfig.allowAbsoluteUrls} (default: true) */
  allowAbsoluteUrls?: boolean;
  timeout?: number;
  headers?: AxiosRequestConfig['headers'];
  validateStatus?: ((status: number) => boolean) | null;
  transformRequest?: ((data: unknown, headers?: Record<string, string>) => unknown)[];
  transformResponse?: ((data: unknown) => unknown)[];
  paramsSerializer?: AxiosRequestConfig['paramsSerializer'];
  maxRedirects?: number;
  withCredentials?: boolean;
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer' | 'stream' | 'document';
  auth?: AxiosRequestConfig['auth'];
  params?: Record<string, any>;
  maxContentLength?: number;
  maxBodyLength?: number;
}

export interface AxiosAdapterInstance extends AxiosInstance {
  defaults: AxiosRequestConfig;
  interceptors: {
    request: AxiosInterceptorManager<AxiosRequestConfig>;
    response: AxiosInterceptorManager<AxiosResponse>;
  };
  create(config?: AxiosAdapterOptions): AxiosAdapterInstance;
  VERSION: string;
}

interface InterceptorEntry<V> {
  id: number;
  onFulfilled?: (value: V) => any;
  onRejected?: (error: any) => any;
}

const METHOD_HEADER_KEYS = ['common', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const FORBIDDEN_HEADER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** `null`, `false` and `undefined` remove a header set by the defaults (axios behaviour). */
const isRemovedHeader = (value: unknown): boolean => value === undefined || value === null || value === false;

function setHeaderCaseInsensitive(target: Record<string, any>, key: string, value: string | null): void {
  const lower = key.toLowerCase();
  if (FORBIDDEN_HEADER_KEYS.has(lower)) return;
  for (const existing of Object.keys(target)) {
    if (existing.toLowerCase() === lower && existing !== key) {
      delete target[existing];
    }
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

function mergeRawHeaders(
  base: AxiosRequestConfig['headers'],
  override: AxiosRequestConfig['headers']
): Record<string, any> {
  const out: Record<string, any> = {};
  const apply = (src: any) => {
    if (!src || typeof src !== 'object') return;
    if (typeof Headers !== 'undefined' && src instanceof Headers) {
      src.forEach((value, key) => setHeaderCaseInsensitive(out, key, value));
      return;
    }
    for (const [key, value] of Object.entries(src)) {
      const lower = key.toLowerCase();
      if (FORBIDDEN_HEADER_KEYS.has(lower)) continue;
      if (METHOD_HEADER_KEYS.includes(lower) && value && typeof value === 'object') {
        const prev = out[lower] && typeof out[lower] === 'object' ? out[lower] : {};
        out[lower] = mergeRawHeaders(prev, value as Record<string, any>);
      } else {
        // `null` is kept: it also removes the header from `common` / method groups when sending
        setHeaderCaseInsensitive(out, key, isRemovedHeader(value) ? null : String(value));
      }
    }
  };
  apply(base);
  apply(override);
  return out;
}

/**
 * Add axios `AxiosHeaders`-style, case-insensitive `get(name)` / `has(name)` methods to a plain
 * response header object. They are non-enumerable, so `Object.keys`, spreading and JSON output are
 * unchanged.
 */
function withHeaderAccessors<T extends Record<string, any>>(headers: T): T {
  const find = (name: string) => {
    const lower = String(name).toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) return headers[key];
    }
    return undefined;
  };
  try {
    // Always define them (a server-sent header literally named `get`/`has` must not replace the
    // methods with a string and make `headers.get(...)` throw).
    Object.defineProperty(headers, 'get', { value: (name: string) => find(name), configurable: true, writable: true, enumerable: false });
    Object.defineProperty(headers, 'has', { value: (name: string) => find(name) !== undefined, configurable: true, writable: true, enumerable: false });
  } catch {
    // frozen object: leave it as is
  }
  return headers;
}

/**
 * axios-style `CancelToken` (deprecated in axios itself; prefer `signal`). Supports both
 * `new CancelToken((cancel) => ...)` and `CancelToken.source()`. Each token exposes `signal`, so
 * the adapter aborts the underlying request when it is cancelled.
 */
class AdapterCancelToken {
  readonly promise: Promise<{ message?: string }>;
  reason?: { message?: string };
  readonly signal: AbortSignal;

  constructor(executor: (cancel: (message?: string) => void) => void) {
    if (typeof executor !== 'function') {
      throw new TypeError('executor must be a function.');
    }
    const controller = new AbortController();
    this.signal = controller.signal;
    let resolvePromise!: (reason: { message?: string }) => void;
    this.promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    executor((message?: string) => {
      if (this.reason) return;
      this.reason = { message: message ?? 'canceled' };
      const error = new Error(this.reason.message);
      error.name = 'CanceledError';
      (error as any).code = AXIOS_ERROR_CODES.ERR_CANCELED;
      controller.abort(error);
      resolvePromise(this.reason);
    });
  }

  throwIfRequested(): void {
    if (this.reason) {
      const error = new Error(this.reason.message);
      error.name = 'CanceledError';
      (error as any).code = AXIOS_ERROR_CODES.ERR_CANCELED;
      throw error;
    }
  }

  static source(): { token: AdapterCancelToken; cancel: (message?: string) => void } {
    let cancel!: (message?: string) => void;
    const token = new AdapterCancelToken((c) => {
      cancel = c;
    });
    return { token, cancel };
  }
}

function withHeaderGroups(headers: Record<string, any>): Record<string, any> {
  for (const group of METHOD_HEADER_KEYS) {
    if (!headers[group] || typeof headers[group] !== 'object') headers[group] = {};
  }
  return headers;
}

/** Flatten axios-style headers ({ common, get, post, ...flat }) for one method; `null` = removed */
function flattenHeaders(headers: any, method: string): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  if (!headers) return result;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, key) => {
      setHeaderCaseInsensitive(result, key, value);
    });
    return result;
  }
  const assign = (source: any) => {
    if (!source || typeof source !== 'object') return;
    for (const [key, value] of Object.entries(source)) {
      const lower = key.toLowerCase();
      if (FORBIDDEN_HEADER_KEYS.has(lower) || METHOD_HEADER_KEYS.includes(lower)) continue;
      setHeaderCaseInsensitive(result, key, isRemovedHeader(value) ? null : String(value));
    }
  };
  assign(headers.common);
  assign(headers[method.toLowerCase()]);
  assign(headers);
  return result;
}

function withoutRemoved(headers: Record<string, string | null>): Record<string, string> {
  for (const key of Object.keys(headers)) {
    if (headers[key] === null) delete headers[key];
  }
  return headers as Record<string, string>;
}

/**
 * `{ timeout: undefined }` means "not set" and must not replace a default (axios behaviour), least
 * of all `allowAbsoluteUrls: false` or a size limit. Only `validateStatus: undefined` has a meaning
 * of its own: accept every status.
 */
function definedConfig<T extends object>(config: T): T {
  return Object.fromEntries(
    Object.entries(config).filter(([key, value]) => value !== undefined || key === 'validateStatus')
  ) as T;
}

function mergeConfig(defaults: AxiosRequestConfig, config: AxiosRequestConfig): AxiosRequestConfig {
  const method = (config.method || defaults.method || 'get').toLowerCase();
  const headers = flattenHeaders(defaults.headers, method);
  const configHeaders = flattenHeaders(config.headers, method);
  for (const [key, value] of Object.entries(configHeaders)) {
    setHeaderCaseInsensitive(headers, key, value);
  }
  return {
    ...defaults,
    ...definedConfig(config),
    method,
    headers: withoutRemoved(headers),
    params:
      config.params !== null && (defaults.params || config.params) ? { ...defaults.params, ...config.params } : undefined
  };
}

function isAbsolute(url: string): boolean {
  return /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url);
}

function combineURL(
  baseURL: string | undefined,
  url: string | undefined,
  allowAbsoluteUrls = true
): string {
  const target = url ?? '';
  if (!baseURL || (allowAbsoluteUrls && isAbsolute(target))) return target;
  if (!target) return baseURL;
  return `${baseURL.replace(/\/+$/, '')}/${target.replace(/^\/+/, '')}`;
}

function defaultParamsSerializer(params: Record<string, any>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) search.append(key, v instanceof Date ? v.toISOString() : String(v));
    } else if (value instanceof Date) {
      search.append(key, value.toISOString());
    } else if (typeof value === 'object') {
      search.append(key, JSON.stringify(value));
    } else {
      search.append(key, String(value));
    }
  }
  return search.toString();
}

function serializeParams(
  params: Record<string, any> | undefined,
  serializer: AxiosRequestConfig['paramsSerializer']
): string {
  if (!params || Object.keys(params).length === 0) return '';
  if (typeof serializer === 'function') return serializer(params);
  if (serializer && typeof serializer === 'object' && typeof serializer.serialize === 'function') {
    return serializer.serialize(params);
  }
  return defaultParamsSerializer(params);
}

const URL_PLACEHOLDER_BASE = 'http://base.invalid';

/** Same origin as `baseURL` and at or below its path after dot-segment normalisation. */
/** Overlong UTF-8 / IIS `%uXXXX` spellings of `.`, `/` and `\` that some servers still decode. */
const NONSTANDARD_SEPARATORS: [RegExp, string][] = [
  [/%c0%ae|%e0%80%ae|%c0%2e/gi, '.'],
  [/%c0%af|%e0%80%af|%c0%2f/gi, '/'],
  [/%c1%9c|%c0%5c|%e0%81%9c/gi, '\\']
];

function decodeSegmentOnce(value: string): string {
  let out = value;
  for (const [pattern, replacement] of NONSTANDARD_SEPARATORS) out = out.replace(pattern, replacement);
  out = out.replace(/%u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  try {
    out = decodeURIComponent(out);
  } catch {
    // malformed sequences elsewhere: decode the ASCII escapes only
    out = out.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  // fullwidth `．` `／` `＼` (normalised to ASCII by some stacks)
  return out.replace(/\uff0e/g, '.').replace(/\uff0f/g, '/').replace(/\uff3c/g, '\\');
}

/** `..`, also with a `;param` suffix (Tomcat/Spring) or surrounding whitespace/control characters. */
function isDotDotPart(part: string): boolean {
  const withoutParams = part.split(';')[0];
  return withoutParams.replace(/[\u0000-\u0020]/g, '') === '..';
}

/**
 * True when a path segment is a `..` segment in disguise: `..;` path parameters, or a form that
 * percent-decodes (repeatedly, until stable, at most 5 rounds) to one, including encoded `/` `\`,
 * double encoding, overlong UTF-8 (`%c0%ae`), IIS `%u002e` and fullwidth separators. Encoded slashes
 * that do not form a dot segment (`group%2Fproject`, `a%2F..b`) are fine.
 */
function hasEncodedDotSegment(pathname: string): boolean {
  for (const segment of pathname.split('/')) {
    let value = segment;
    for (let round = 0; round <= 5; round++) {
      if (value.split(/[\\/]/).some(isDotDotPart)) return true;
      if (!/%|\uff0e|\uff0f|\uff3c/i.test(value)) break;
      const next = decodeSegmentOnce(value);
      if (next === value) break;
      value = next;
    }
  }
  return false;
}

function isWithinBaseURL(url: string, baseURL: string): boolean {
  try {
    const base = new URL(baseURL, URL_PLACEHOLDER_BASE);
    const target = new URL(url, base);
    if (target.origin !== base.origin) return false;
    if (hasEncodedDotSegment(target.pathname)) return false;
    const basePath = base.pathname.replace(/\/+$/, '');
    return basePath === '' || target.pathname === basePath || target.pathname.startsWith(`${basePath}/`);
  } catch {
    return false;
  }
}

/** Build the final URL (baseURL + url + params), as axios getUri does */
function buildFullURL(config: AxiosRequestConfig): string {
  const url = combineURL(config.baseURL, config.url, config.allowAbsoluteUrls !== false);
  if (config.allowAbsoluteUrls === false && config.baseURL && !isWithinBaseURL(url, config.baseURL)) {
    // `../` / `%2e%2e/` segments would otherwise climb out of the baseURL path
    throw new BaseAxiosError(
      `URL ${config.url} resolves outside baseURL ${config.baseURL} (allowAbsoluteUrls: false)`,
      config,
      AXIOS_ERROR_CODES.ERR_INVALID_URL
    );
  }
  const query = serializeParams(config.params, config.paramsSerializer);
  if (!query) return url;
  const hashIndex = url.indexOf('#');
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  return `${base}${base.includes('?') ? '&' : '?'}${query}`;
}

function encodeBasicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

/** Plain object with `Content-Type: application/x-www-form-urlencoded`: `a=1&b[c]=2&list[]=3` like axios. */
function encodeFormBody(body: unknown, headers: Record<string, any>): unknown {
  if (body === null || typeof body !== 'object') return body;
  const proto = Object.getPrototypeOf(body);
  if (!Array.isArray(body) && proto !== Object.prototype && proto !== null) return body;
  const typeKey = Object.keys(headers).find((key) => key.toLowerCase() === 'content-type');
  if (!typeKey || !/^\s*application\/x-www-form-urlencoded\b/i.test(String(headers[typeKey]))) return body;

  const out = new URLSearchParams();
  const ancestors = new Set<unknown>();
  const append = (path: string, value: any): void => {
    if (value === undefined || value === null) return;
    if (value instanceof Date) out.append(path, value.toISOString());
    else if (typeof value !== 'object') out.append(path, String(value));
    else {
      if (ancestors.has(value)) throw new TypeError(`Circular reference detected in ${path}`);
      ancestors.add(value);
      const flat = Array.isArray(value) && !value.some((v) => v !== null && typeof v === 'object');
      for (const [key, v] of Object.entries(value)) {
        append(path ? `${path}[${flat ? '' : key}]` : key, v);
      }
      ancestors.delete(value);
    }
  };
  append('', body);
  return out.toString();
}

function mapResponseType(responseType: AxiosRequestConfig['responseType']): ResponseType {
  switch (responseType) {
    case 'arraybuffer':
      return 'arrayBuffer';
    case 'blob':
      return 'blob';
    case 'stream':
      return 'stream';
    default:
      // 'json' (axios default), 'text' and 'document' are read as text; JSON is parsed leniently
      return 'text';
  }
}

/**
 * Create Axios-compatible adapter
 */
export function createAxiosAdapter(options: AxiosAdapterOptions = {}): AxiosAdapterInstance {
  const {
    baseURL,
    allowAbsoluteUrls,
    timeout,
    headers,
    validateStatus,
    transformRequest,
    transformResponse,
    paramsSerializer,
    maxRedirects,
    withCredentials,
    responseType,
    auth,
    params,
    maxContentLength,
    maxBodyLength,
    ...clientOptions
  } = options;

  // URL resolution, params, status validation and auth are handled per request by the adapter so
  // that per-request config and mutated `defaults` are honoured.
  const client = createClient({
    ...clientOptions,
    validateStatus: () => true
  });

  const requestInterceptors: InterceptorEntry<AxiosRequestConfig>[] = [];
  const responseInterceptors: InterceptorEntry<AxiosResponse>[] = [];
  let interceptorId = 0;

  const defaults: AxiosRequestConfig = {
    // Deep copy (method groups included) so instances created from one config object never share
    // header objects, and pre-create the axios groups (`defaults.headers.common.X = ...`).
    headers: withHeaderGroups(mergeRawHeaders({}, headers)),
    timeout: timeout ?? 0,
    baseURL,
    ...(allowAbsoluteUrls !== undefined ? { allowAbsoluteUrls } : {}),
    validateStatus:
      validateStatus === undefined
        ? (status: number) => status >= 200 && status < 300
        : validateStatus,
    transformRequest: transformRequest ?? [],
    transformResponse: transformResponse ?? [],
    paramsSerializer,
    maxRedirects: maxRedirects ?? 5,
    withCredentials: withCredentials ?? false,
    responseType: responseType ?? 'json',
    ...(auth ? { auth } : {}),
    ...(params ? { params } : {}),
    ...(maxContentLength !== undefined ? { maxContentLength } : {}),
    ...(maxBodyLength !== undefined ? { maxBodyLength } : {})
  };

  function runTransforms(data: unknown, fns: any[] | undefined, headersArg?: any): unknown {
    let current = data;
    for (const fn of fns ?? []) {
      current = fn(current, headersArg);
    }
    return current;
  }

  function resolveSignal(config: AxiosRequestConfig): AbortSignal | undefined {
    if (config.signal) {
      // `source().token` used to be an AbortSignal; accept a token passed as `signal` too
      const sig: any = config.signal;
      return typeof AbortSignal !== 'undefined' && !(sig instanceof AbortSignal) && sig.signal ? sig.signal : sig;
    }
    const token = config.cancelToken;
    if (!token) return undefined;
    if (typeof AbortSignal !== 'undefined' && token instanceof AbortSignal) return token;
    if (token.signal) return token.signal;
    return undefined;
  }

  async function dispatchRequest(config: AxiosRequestConfig): Promise<AxiosResponse> {
    const method = (config.method || 'get').toUpperCase();
    const requestHeaders = withoutRemoved(flattenHeaders(config.headers, method));

    if (config.auth) {
      setHeaderCaseInsensitive(
        requestHeaders,
        'Authorization',
        encodeBasicAuth(config.auth.username ?? '', config.auth.password ?? '')
      );
    }

    const body =
      config.data !== undefined
        ? runTransforms(config.data, config.transformRequest, requestHeaders)
        : undefined;

    const requestOptions: RequestOptions = {
      url: buildFullURL(config),
      method: method as any,
      headers: requestHeaders,
      body: encodeFormBody(body, requestHeaders) as any,
      timeout: config.timeout,
      signal: resolveSignal(config),
      responseType: mapResponseType(config.responseType),
      withCredentials: config.withCredentials,
      maxRedirects: config.maxRedirects,
      maxContentLength:
        config.maxContentLength !== undefined && config.maxContentLength >= 0
          ? config.maxContentLength
          : undefined,
      maxBodyLength:
        config.maxBodyLength !== undefined && config.maxBodyLength >= 0
          ? config.maxBodyLength
          : undefined,
      onUploadProgress: config.onUploadProgress,
      onDownloadProgress: config.onDownloadProgress
    };

    let response;
    try {
      response = await client.request(requestOptions);
    } catch (error) {
      throw transformError(error as Error, config);
    }

    let data: unknown = response.data;
    const wantsJson = !config.responseType || config.responseType === 'json';
    if (wantsJson && typeof data === 'string' && data.length > 0) {
      try {
        data = JSON.parse(data);
      } catch {
        // axios (silentJSONParsing) keeps the raw string when the body is not JSON
      }
    }

    const axiosResponse: AxiosResponse = {
      data: runTransforms(data, config.transformResponse),
      status: response.status,
      statusText: response.statusText,
      headers: withHeaderAccessors(response.headers || {}),
      config,
      request: response.request
    };

    const validate = config.validateStatus;
    if (validate && !validate(axiosResponse.status)) {
      const code =
        axiosResponse.status >= 500
          ? AXIOS_ERROR_CODES.ERR_BAD_RESPONSE
          : AXIOS_ERROR_CODES.ERR_BAD_REQUEST;
      throw new AxiosHttpError(
        `Request failed with status code ${axiosResponse.status}`,
        config,
        code,
        response.request,
        axiosResponse
      );
    }

    return axiosResponse;
  }

  function executeRequest(config: AxiosRequestConfig): Promise<AxiosResponse> {
    let merged: AxiosRequestConfig;
    try {
      merged = mergeConfig(instance.defaults, config);
    } catch (error) {
      return Promise.reject(error);
    }

    // Axios semantics: request interceptors run in reverse insertion order (last added runs
    // first), response interceptors in insertion order; rejected handlers may recover.
    let promise: Promise<any> = Promise.resolve(merged);
    for (let i = requestInterceptors.length - 1; i >= 0; i--) {
      const { onFulfilled, onRejected } = requestInterceptors[i];
      promise = promise.then(onFulfilled, onRejected);
    }
    promise = promise.then((finalConfig: AxiosRequestConfig) =>
      dispatchRequest(mergeConfig({}, finalConfig ?? merged))
    );
    for (const { onFulfilled, onRejected } of responseInterceptors) {
      promise = promise.then(onFulfilled, onRejected);
    }
    return promise;
  }

  function createManager<V>(list: InterceptorEntry<V>[]): AxiosInterceptorManager<V> {
    return {
      use: (onFulfilled?: (value: V) => any, onRejected?: (error: any) => any) => {
        const id = ++interceptorId;
        list.push({ id, onFulfilled, onRejected });
        return id;
      },
      eject: (id: number) => {
        const index = list.findIndex((i) => i.id === id);
        if (index !== -1) {
          list.splice(index, 1);
        }
      },
      clear: () => {
        list.length = 0;
      }
    };
  }

  const instance = function axiosInstance(
    configOrUrl: string | AxiosRequestConfig,
    config?: AxiosRequestConfig
  ) {
    if (typeof configOrUrl === 'string') {
      return executeRequest({ ...config, url: configOrUrl });
    }
    return executeRequest(configOrUrl ?? {});
  } as unknown as AxiosAdapterInstance;

  Object.assign(instance, {
    request: (configOrUrl: string | AxiosRequestConfig, config?: AxiosRequestConfig) =>
      typeof configOrUrl === 'string'
        ? executeRequest({ ...config, url: configOrUrl })
        : executeRequest(configOrUrl),

    get: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'get', url }),

    post: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'post', url, data }),

    put: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'put', url, data }),

    patch: (url: string, data?: unknown, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'patch', url, data }),

    delete: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'delete', url }),

    head: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'head', url }),

    options: (url: string, config?: AxiosRequestConfig) =>
      executeRequest({ ...config, method: 'options', url }),

    getUri: (config: AxiosRequestConfig = {}) =>
      buildFullURL(mergeConfig(instance.defaults, config)),

    interceptors: {
      request: createManager(requestInterceptors),
      response: createManager(responseInterceptors)
    },

    defaults,

    create: (config?: AxiosAdapterOptions) => {
      // Start from the instance's *current* defaults (axios semantics: changes made through
      // `instance.defaults.*` after creation are inherited), then the creation-only options.
      const current = instance.defaults;
      const currentParams = current.params ?? options.params;
      const mergedParams =
        currentParams || config?.params ? { ...currentParams, ...config?.params } : undefined;
      return createAxiosAdapter({
        ...options,
        timeout: current.timeout,
        baseURL: current.baseURL,
        ...(current.allowAbsoluteUrls !== undefined ? { allowAbsoluteUrls: current.allowAbsoluteUrls } : {}),
        validateStatus: current.validateStatus,
        transformRequest: current.transformRequest,
        transformResponse: current.transformResponse,
        paramsSerializer: current.paramsSerializer,
        maxRedirects: current.maxRedirects,
        withCredentials: current.withCredentials,
        responseType: current.responseType,
        ...(current.auth ? { auth: current.auth } : {}),
        ...(current.maxContentLength !== undefined ? { maxContentLength: current.maxContentLength } : {}),
        ...(current.maxBodyLength !== undefined ? { maxBodyLength: current.maxBodyLength } : {}),
        ...(config ? definedConfig(config) : {}),
        headers: mergeRawHeaders(current.headers, config?.headers),
        ...(mergedParams ? { params: mergedParams } : {})
      } as AxiosAdapterOptions);
    },

    CancelToken: AdapterCancelToken,

    isCancel: (value: unknown) =>
      isAbortError(value) ||
      (value instanceof Error && value.name === 'AbortError') ||
      (value as any)?.code === AXIOS_ERROR_CODES.ERR_CANCELED,

    isAxiosError: (payload: unknown): payload is AxiosError =>
      Boolean((payload as any)?.isAxiosError),

    all: <T>(values: (T | Promise<T>)[]) => Promise.all(values),

    spread:
      <T, R>(callback: (...args: T[]) => R) =>
      (array: T[]) =>
        callback(...array),

    VERSION
  });

  return instance;
}

/**
 * Transform error to Axios-compatible error
 */
function transformError(error: Error, config: AxiosRequestConfig): AxiosError {
  if (error instanceof BaseAxiosError) {
    return error;
  }

  if (isTimeoutError(error)) {
    return AxiosErrorFactory.createTimeoutError(
      config.timeout ? `timeout of ${config.timeout}ms exceeded` : error.message,
      config,
      undefined,
      error
    );
  }

  if (isAbortError(error)) {
    return AxiosErrorFactory.createAbortError(error.message || 'canceled', config, undefined, error);
  }

  if (isNetworkError(error)) {
    return AxiosErrorFactory.createNetworkError(error.message, config, error.request, error);
  }

  if (error instanceof BaseHttpError && error.response) {
    const axiosResponse: AxiosResponse = {
      data: error.data,
      status: error.status,
      statusText: error.response.statusText,
      headers: withHeaderAccessors(Object.fromEntries(error.response.headers.entries())),
      config,
      request: error.request
    };

    return AxiosErrorFactory.createHttpError(
      error.message,
      config,
      error.status >= 500 ? AXIOS_ERROR_CODES.ERR_BAD_RESPONSE : AXIOS_ERROR_CODES.ERR_BAD_REQUEST,
      error.request,
      axiosResponse,
      error
    );
  }

  const wrapped = new BaseAxiosError(
    error.message,
    config,
    error instanceof BaseError ? error.code : undefined,
    (error as any)?.request
  );
  wrapped.cause = error;
  return wrapped;
}

export { createAxiosAdapter as createAdapter };
export { createAxiosAdapter as createAxiosInstance };
export { AXIOS_ERROR_CODES } from './errors';
export type { AxiosRequestConfig, AxiosResponse, AxiosError, AxiosInstance } from './types';
