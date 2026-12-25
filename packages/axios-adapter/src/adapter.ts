/**
 * The axios-compatible instance on top of the fetch-based core client.
 */

import type {
  ClientOptions,
  ClientResponse,
  Middleware,
  ResponseType
} from "advanced-client-fetch";
import { createClient, getSetCookies, isAbortError } from "advanced-client-fetch";
import { encodeBody } from "./body";
import { AdapterCancelToken, resolveSignal } from "./cancel";
import { AXIOS_ERROR_CODES, AxiosHttpError } from "./errors";
import {
  mergeRawHeaders,
  requestHeaders,
  setHeader,
  withHeaderGroups,
  withHeaderMethods
} from "./headers";
import { InterceptorList } from "./interceptors";
import { transformError } from "./transform-error";
import type {
  AxiosError,
  AxiosInstance,
  AxiosInterceptorManager,
  AxiosRequestConfig,
  AxiosResponse
} from "./types";
import { buildFullURL, mergeParams, splitURLCredentials } from "./url";

declare const __ADAPTER_VERSION__: string | undefined;

/** Adapter version (injected from package.json at build time) */
export const VERSION: string =
  typeof __ADAPTER_VERSION__ !== "undefined" && __ADAPTER_VERSION__
    ? __ADAPTER_VERSION__
    : "0.0.0-dev";

export interface AxiosAdapterOptions
  extends Omit<ClientOptions, "headers" | "paramsSerializer" | "validateStatus"> {
  baseURL?: string;
  /** See {@link AxiosRequestConfig.allowAbsoluteUrls} (default: true) */
  allowAbsoluteUrls?: boolean;
  timeout?: number;
  timeoutErrorMessage?: string;
  headers?: AxiosRequestConfig["headers"];
  validateStatus?: ((status: number) => boolean) | null;
  transformRequest?: AxiosRequestConfig["transformRequest"];
  transformResponse?: AxiosRequestConfig["transformResponse"];
  paramsSerializer?: AxiosRequestConfig["paramsSerializer"];
  maxRedirects?: number;
  withCredentials?: boolean;
  responseType?: "json" | "text" | "blob" | "arraybuffer" | "stream" | "document";
  auth?: AxiosRequestConfig["auth"];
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

/** Options that are request defaults (mutable through `instance.defaults`), not client options. */
const DEFAULT_KEYS = [
  "baseURL",
  "allowAbsoluteUrls",
  "timeout",
  "timeoutErrorMessage",
  "validateStatus",
  "transformRequest",
  "transformResponse",
  "paramsSerializer",
  "maxRedirects",
  "withCredentials",
  "responseType",
  "auth",
  "params",
  "maxContentLength",
  "maxBodyLength"
] as const satisfies (keyof AxiosAdapterOptions & keyof AxiosRequestConfig)[];

/** The axios default: servers that negotiate (Laravel, Rails) answer a bare wildcard with HTML. */
const DEFAULT_ACCEPT = "application/json, text/plain, */*";

const RESPONSE_TYPES: Record<string, ResponseType> = {
  arraybuffer: "arrayBuffer",
  blob: "blob",
  stream: "stream"
  // 'json' (axios default), 'text' and 'document' are read as text; JSON is parsed leniently
};

/** `ctx.meta` key: called with the request, so that errors without a response carry it too */
const ON_REQUEST = Symbol("advanced-client-fetch-axios-adapter.onRequest");

const reportRequest: Middleware = (ctx, next) => {
  (ctx.meta as Record<symbol, ((request: Request) => void) | undefined>)[ON_REQUEST]?.(ctx.req);
  return next();
};

/**
 * `{ timeout: undefined }` means "not set" and must not replace a default (axios behaviour), least
 * of all `allowAbsoluteUrls: false` or a size limit. Only `validateStatus: undefined` has a meaning
 * of its own: accept every status.
 */
function definedConfig<T extends object>(config: T): T {
  return Object.fromEntries(
    Object.entries(config).filter(([key, value]) => value !== undefined || key === "validateStatus")
  ) as T;
}

function mergeConfig(defaults: AxiosRequestConfig, config: AxiosRequestConfig): AxiosRequestConfig {
  const method = (config.method || defaults.method || "get").toLowerCase();
  return {
    ...defaults,
    ...definedConfig(config),
    method,
    headers: requestHeaders(method, defaults.headers, config.headers),
    params: mergeParams(defaults.params, config.params)
  };
}

/** Run one transform or a list, each with the config as `this` */
function runTransforms(
  config: AxiosRequestConfig,
  transforms: AxiosRequestConfig["transformRequest"] | AxiosRequestConfig["transformResponse"],
  data: unknown,
  ...args: unknown[]
): unknown {
  return [transforms ?? []]
    .flat()
    .reduce<unknown>(
      (current, transform) =>
        (transform as (...a: unknown[]) => unknown).call(config, current, ...args),
      data
    );
}

function encodeBasicAuth({ username, password }: { username?: string; password?: string }): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(`${username ?? ""}:${password ?? ""}`)) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

/** Add the axios fields to the events of the core `progress()` plugin. */
function withAxiosProgress(
  callback: ((event: any) => void) | undefined,
  direction: "upload" | "download"
): ((event: any) => void) | undefined {
  if (!callback) return undefined;
  let previous = 0;
  return (event: { loaded: number; total: number }) => {
    const bytes = event.loaded - previous;
    previous = event.loaded;
    callback({
      ...event,
      progress: event.total > 0 ? event.loaded / event.total : undefined,
      bytes,
      [direction]: true
    });
  };
}

/** A negative limit means "no limit" in axios */
const limit = (value: number | undefined) =>
  value !== undefined && value >= 0 ? value : undefined;

function responseHeaders(headers: Headers): Record<string, any> {
  const record: Record<string, any> = Object.fromEntries(headers.entries());
  if ("set-cookie" in record) record["set-cookie"] = getSetCookies(headers);
  return withHeaderMethods(record);
}

/**
 * Create Axios-compatible adapter
 */
export function createAxiosAdapter(options: AxiosAdapterOptions = {}): AxiosAdapterInstance {
  const clientOptions: AxiosAdapterOptions = { ...options };
  const given: AxiosRequestConfig = {};
  for (const key of DEFAULT_KEYS) {
    if (options[key] !== undefined) Object.assign(given, { [key]: options[key] });
    delete clientOptions[key];
  }
  delete clientOptions.headers;

  // URL resolution, params, status validation and auth are handled per request by the adapter so
  // that per-request config and mutated `defaults` are honoured.
  const client = createClient({
    ...(clientOptions as ClientOptions),
    plugins: [reportRequest, ...(clientOptions.plugins ?? [])],
    validateStatus: () => true
  });

  const requestInterceptors = new InterceptorList<AxiosRequestConfig>();
  const responseInterceptors = new InterceptorList<AxiosResponse>();

  const defaults: AxiosRequestConfig = {
    timeout: 0,
    validateStatus: (status: number) => status >= 200 && status < 300,
    transformRequest: [],
    transformResponse: [],
    maxRedirects: 5,
    withCredentials: false,
    responseType: "json",
    ...given,
    // Deep copy (method groups included), so instances created from one config object never share
    // header objects
    headers: withHeaderGroups(
      mergeRawHeaders({ common: { Accept: DEFAULT_ACCEPT } }, options.headers)
    )
  };

  async function dispatchRequest(config: AxiosRequestConfig): Promise<AxiosResponse> {
    const method = (config.method || "get").toUpperCase();
    const headers = config.headers as Record<string, any>;
    const { url, auth: urlAuth } = splitURLCredentials(buildFullURL(config));
    const auth = config.auth ?? urlAuth;
    if (auth) setHeader(headers, "Authorization", encodeBasicAuth(auth));

    let body = encodeBody(
      runTransforms(config, config.transformRequest, config.data, headers),
      headers,
      method,
      [config.transformRequest ?? []].flat().length > 0
    );
    // fetch rejects even an empty body here
    if (body === "" && (method === "GET" || method === "HEAD")) body = undefined;

    const { signal, cleanup } = resolveSignal(config);
    let request: Request | undefined;
    let raw: Response | undefined;
    let response: ClientResponse;
    try {
      response = await client.request({
        url,
        method: method as any,
        headers,
        body: body as any,
        timeout: config.timeout,
        signal,
        responseType: RESPONSE_TYPES[config.responseType ?? "json"] ?? "text",
        withCredentials: config.withCredentials,
        maxRedirects: config.maxRedirects,
        maxContentLength: limit(config.maxContentLength),
        maxBodyLength: limit(config.maxBodyLength),
        onUploadProgress: withAxiosProgress(config.onUploadProgress, "upload"),
        onDownloadProgress: withAxiosProgress(config.onDownloadProgress, "download"),
        meta: {
          [ON_REQUEST]: (sent: Request) => {
            request = sent;
          }
        },
        onResponse: (res) => {
          raw = res;
        }
      });
    } catch (error) {
      cleanup();
      throw transformError(error as Error, config, request);
    }
    // A stream is read later: keep the signal linked until it ends, errors, or is cancelled,
    // and always clean up if `settle()` rejects (e.g. `validateStatus` fails).
    const isStream =
      config.responseType === "stream" &&
      response.data !== null &&
      typeof response.data === "object" &&
      typeof (response.data as ReadableStream<Uint8Array>).getReader === "function";
    if (!isStream) {
      cleanup();
      return settle(
        config,
        response,
        responseHeaders(raw?.headers ?? new Headers(response.headers))
      );
    }
    const stream = response.data as ReadableStream<Uint8Array>;
    const reader = stream.getReader();
    let finished = false;
    const finish = () => {
      if (!finished) {
        finished = true;
        cleanup();
      }
    };
    const wrapped = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              finish();
              controller.close();
              return;
            }
            controller.enqueue(value);
          } catch (error) {
            finish();
            controller.error(error);
          }
        },
        cancel(reason) {
          finish();
          return reader.cancel(reason);
        }
      },
      { highWaterMark: 0 }
    );
    try {
      return settle(
        config,
        { ...response, data: wrapped },
        responseHeaders(raw?.headers ?? new Headers(response.headers))
      );
    } catch (error) {
      finish();
      void reader.cancel(error).catch(() => {});
      throw error;
    }
  }

  /** The axios response, or the error for a status that `validateStatus` rejects */
  function settle(
    config: AxiosRequestConfig,
    response: ClientResponse,
    headers: Record<string, any>
  ): AxiosResponse {
    const { status, statusText, request } = response;
    let data = response.data;
    if ((config.responseType ?? "json") === "json" && typeof data === "string" && data !== "") {
      try {
        data = JSON.parse(data);
      } catch {
        // axios (silentJSONParsing) keeps the raw string when the body is not JSON
      }
    }
    const axiosResponse: AxiosResponse = {
      data: runTransforms(config, config.transformResponse, data, headers, status),
      status,
      statusText,
      headers,
      config,
      request
    };
    if (config.validateStatus && !config.validateStatus(status)) {
      throw new AxiosHttpError(
        `Request failed with status code ${status}`,
        config,
        status >= 400 && status < 500
          ? AXIOS_ERROR_CODES.ERR_BAD_REQUEST
          : AXIOS_ERROR_CODES.ERR_BAD_RESPONSE,
        request,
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
    for (const { onFulfilled, onRejected } of requestInterceptors.for(merged).reverse()) {
      promise = promise.then(onFulfilled, onRejected);
    }
    promise = promise.then((finalConfig: AxiosRequestConfig) =>
      dispatchRequest(mergeConfig({}, finalConfig ?? merged))
    );
    for (const { onFulfilled, onRejected } of responseInterceptors.for(merged)) {
      promise = promise.then(onFulfilled, onRejected);
    }
    return promise;
  }

  const request = (
    configOrUrl: string | AxiosRequestConfig,
    config?: AxiosRequestConfig
  ): Promise<AxiosResponse> =>
    executeRequest(
      typeof configOrUrl === "string" ? { ...config, url: configOrUrl } : (configOrUrl ?? {})
    );
  const withoutData = (method: string) => (url: string, config?: AxiosRequestConfig) =>
    executeRequest({ ...config, method, url });
  const withData = (method: string) => (url: string, data?: unknown, config?: AxiosRequestConfig) =>
    executeRequest({ ...config, method, url, data });

  const instance: AxiosAdapterInstance = Object.assign(
    ((configOrUrl, config) => request(configOrUrl, config)) as AxiosAdapterInstance,
    {
      request,
      get: withoutData("get"),
      delete: withoutData("delete"),
      head: withoutData("head"),
      options: withoutData("options"),
      post: withData("post"),
      put: withData("put"),
      patch: withData("patch"),

      getUri: (config: AxiosRequestConfig = {}) =>
        buildFullURL(mergeConfig(instance.defaults, config)),

      interceptors: { request: requestInterceptors, response: responseInterceptors },

      defaults,

      create: (config: AxiosAdapterOptions = {}) => {
        // Start from the instance's *current* defaults (axios semantics: changes made through
        // `instance.defaults.*` after creation are inherited), then the creation-only options.
        const current: AxiosAdapterOptions = {};
        for (const key of DEFAULT_KEYS) {
          Object.assign(current, { [key]: instance.defaults[key] });
        }
        return createAxiosAdapter({
          ...options,
          ...current,
          ...definedConfig(config),
          headers: mergeRawHeaders(instance.defaults.headers, config.headers),
          params: mergeParams(current.params, config.params)
        });
      },

      CancelToken: AdapterCancelToken,

      isCancel: (value: unknown) =>
        isAbortError(value) ||
        (value instanceof Error && value.name === "AbortError") ||
        (value as any)?.code === AXIOS_ERROR_CODES.ERR_CANCELED,

      isAxiosError: (payload: unknown): payload is AxiosError =>
        Boolean((payload as any)?.isAxiosError),

      all: <T>(values: (T | Promise<T>)[]) => Promise.all(values),

      spread:
        <T, R>(callback: (...args: T[]) => R) =>
        (array: T[]) =>
          callback(...array),

      VERSION
    }
  );

  return instance;
}
