/**
 * Request URL: baseURL + url + params.
 */

import { isWithinBaseURL } from "advanced-client-fetch";
import { AXIOS_ERROR_CODES, BaseAxiosError } from "./errors";
import type { AxiosRequestConfig } from "./types";

function combineURL(
  baseURL: string | undefined,
  url: string | undefined,
  allowAbsoluteUrls: boolean
): string {
  const target = url ?? "";
  const isAbsolute = /^([a-z][a-z\d+\-.]*:)?\/\//i.test(target);
  if (!baseURL || (allowAbsoluteUrls && isAbsolute)) return target;
  if (!target) return baseURL;
  const queryIndex = baseURL.indexOf("?");
  const basePath = queryIndex === -1 ? baseURL : baseURL.slice(0, queryIndex);
  const baseQuery = queryIndex === -1 ? "" : baseURL.slice(queryIndex);
  // A loop: `/\/+$/` takes quadratic time on a long run of slashes inside the string
  let end = basePath.length;
  while (basePath[end - 1] === "/") end--;
  const joined = `${basePath.slice(0, end)}/${target.replace(/^\/+/, "")}`;
  if (!baseQuery) return joined;
  const hashIndex = joined.indexOf("#");
  const withoutHash = hashIndex === -1 ? joined : joined.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : joined.slice(hashIndex);
  return `${withoutHash}${withoutHash.includes("?") ? `&${baseQuery.slice(1)}` : baseQuery}${hash}`;
}

/** Text form of a parameter or form field that is not an object */
const toText = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);

function defaultParamsSerializer(params: Record<string, any>): string {
  if (params instanceof URLSearchParams) return params.toString();
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, toText(item));
    } else if (typeof value === "object" && !(value instanceof Date)) {
      search.append(key, JSON.stringify(value));
    } else {
      search.append(key, toText(value));
    }
  }
  return search.toString();
}

function serializeParams({ params, paramsSerializer }: AxiosRequestConfig): string {
  if (!params) return "";
  if (!(params instanceof URLSearchParams) && Object.keys(params).length === 0) return "";
  const serialize =
    typeof paramsSerializer === "function" ? paramsSerializer : paramsSerializer?.serialize;
  return (serialize ?? defaultParamsSerializer)(params);
}

/** `config.params` on top of the default ones. `URLSearchParams` are used as they are. */
export function mergeParams(
  defaults: AxiosRequestConfig["params"],
  params: AxiosRequestConfig["params"] | null
): AxiosRequestConfig["params"] {
  if (params === null) return undefined;
  if (params instanceof URLSearchParams) return params;
  if (defaults instanceof URLSearchParams) {
    return params && Object.keys(params).length > 0 ? params : defaults;
  }
  return defaults || params ? { ...defaults, ...params } : undefined;
}

/** Build the final URL, as axios getUri does */
export function buildFullURL(config: AxiosRequestConfig): string {
  const { baseURL } = config;
  const allowAbsoluteUrls = config.allowAbsoluteUrls !== false;
  const url = combineURL(baseURL, config.url, allowAbsoluteUrls);
  if (!allowAbsoluteUrls && baseURL && !isWithinBaseURL(url, baseURL)) {
    // `../` / `%2e%2e/` segments would otherwise climb out of the baseURL path
    throw new BaseAxiosError(
      `URL ${config.url} resolves outside baseURL ${baseURL} (allowAbsoluteUrls: false)`,
      config,
      AXIOS_ERROR_CODES.ERR_INVALID_URL
    );
  }
  const query = serializeParams(config);
  if (!query) return url;
  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  return `${base}${base.includes("?") ? "&" : "?"}${query}`;
}

/**
 * Split `https://user:pass@host/` into the URL without credentials (fetch rejects them) and the
 * credentials, which axios sends as basic auth.
 */
export function splitURLCredentials(url: string): {
  url: string;
  auth?: { username: string; password: string };
} {
  if (!/^https?:\/\/[^/?#\\]*@/i.test(url)) return { url };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url };
  }
  const auth = { username: decode(parsed.username), password: decode(parsed.password) };
  parsed.username = "";
  parsed.password = "";
  return { url: parsed.href, auth };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
