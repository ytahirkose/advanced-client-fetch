/**
 * Header objects: axios-style method groups, removal markers and case-insensitive accessors.
 */

import type { AxiosRequestConfig } from "./types";

const METHOD_HEADER_KEYS = ["common", "get", "post", "put", "patch", "delete", "head", "options"];
const FORBIDDEN_HEADER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** `null`, `false` and `undefined` remove a header set by the defaults (axios behaviour). */
const headerValue = (value: unknown): string | null =>
  value === undefined || value === null || value === false ? null : String(value);

function findKey(headers: Record<string, any>, name: string): string | undefined {
  const lower = String(name).toLowerCase();
  return Object.keys(headers).find((key) => key.toLowerCase() === lower);
}

export function getHeader(headers: Record<string, any>, name: string): any {
  const key = findKey(headers, name);
  return key === undefined ? undefined : headers[key];
}

export function deleteHeader(headers: Record<string, any>, name: string): boolean {
  const key = findKey(headers, name);
  return key !== undefined && delete headers[key];
}

/** Set a header, replacing one that is spelled in another case. */
export function setHeader(headers: Record<string, any>, key: string, value: unknown): void {
  if (FORBIDDEN_HEADER_KEYS.has(key.toLowerCase())) return;
  const existing = findKey(headers, key);
  if (existing !== undefined && existing !== key) delete headers[existing];
  headers[key] = value;
}

function isGroup(key: string): boolean {
  return METHOD_HEADER_KEYS.includes(key.toLowerCase());
}

function headerEntries(source: unknown): [string, unknown][] {
  if (!source || typeof source !== "object") return [];
  return source instanceof Headers ? [...source.entries()] : Object.entries(source);
}

/** Deep copy of `base` with `override` on top; the method groups are merged one by one. */
export function mergeRawHeaders(
  base: AxiosRequestConfig["headers"],
  override: AxiosRequestConfig["headers"]
): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of [...headerEntries(base), ...headerEntries(override)]) {
    if (isGroup(key) && value && typeof value === "object") {
      const group = key.toLowerCase();
      out[group] = mergeRawHeaders(out[group], value);
    } else {
      // `null` is kept: it also removes the header from `common` / method groups when sending
      setHeader(out, key, headerValue(value));
    }
  }
  return out;
}

/** Create the axios groups, so `defaults.headers.common.X = ...` works. */
export function withHeaderGroups(headers: Record<string, any>): Record<string, any> {
  for (const group of METHOD_HEADER_KEYS) {
    if (!headers[group] || typeof headers[group] !== "object") headers[group] = {};
  }
  return headers;
}

/**
 * The headers of one request: `defaults` and `own` (both `{ common, get, post, ...flat }`) for the
 * method, without the removed ones.
 */
export function requestHeaders(
  method: string,
  defaults: AxiosRequestConfig["headers"],
  own: AxiosRequestConfig["headers"]
): Record<string, string> {
  const result: Record<string, any> = {};
  for (const source of [defaults, own]) {
    if (!source) continue;
    for (const part of [source.common, source[method.toLowerCase()], source]) {
      for (const [key, value] of headerEntries(part)) {
        if (!isGroup(key)) setHeader(result, key, headerValue(value));
      }
    }
  }
  for (const key of Object.keys(result)) {
    if (result[key] === null) delete result[key];
  }
  return withHeaderMethods(result);
}

/**
 * Add the common methods of axios' `AxiosHeaders` to a plain header object. They are
 * non-enumerable, so `Object.keys`, spreading and JSON output are unchanged, and always defined: a
 * server-sent header named `get` must not make `headers.get(...)` throw.
 */
export function withHeaderMethods<T extends Record<string, any>>(headers: T): T {
  const methods: Record<string, (...args: any[]) => unknown> = {
    get: (name: string) => getHeader(headers, name),
    has: (name: string) => getHeader(headers, name) !== undefined,
    set: (nameOrHeaders: unknown, value?: unknown) => {
      const entries =
        typeof nameOrHeaders === "string"
          ? [[nameOrHeaders, value] as const]
          : headerEntries(nameOrHeaders);
      for (const [name, item] of entries) {
        if (headerValue(item) === null) deleteHeader(headers, name);
        else setHeader(headers, name, String(item));
      }
      return headers;
    },
    delete: (names: string | string[]) =>
      [names].flat().filter((name) => deleteHeader(headers, name)).length > 0,
    getSetCookie: () => [getHeader(headers, "set-cookie") ?? []].flat(),
    toJSON: () => ({ ...headers })
  };
  for (const [name, value] of Object.entries(methods)) {
    Object.defineProperty(headers, name, {
      value,
      configurable: true,
      writable: true,
      enumerable: false
    });
  }
  return headers;
}
