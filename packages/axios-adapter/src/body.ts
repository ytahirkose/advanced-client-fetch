/**
 * Request bodies that depend on the `Content-Type` header.
 */

import { deleteHeader, getHeader, setHeader } from "./headers";

function isPlainData(body: unknown): body is object {
  if (body === null || typeof body !== "object") return false;
  const proto = Object.getPrototypeOf(body);
  return Array.isArray(body) || proto === Object.prototype || proto === null;
}

/** Append `{ a: 1, b: { c: 2 }, list: [3] }` as `a=1&b[c]=2&list[]=3`, like axios (which numbers deeper arrays). */
function appendFields<T extends URLSearchParams | FormData>(target: T, body: object): T {
  const ancestors = new Set<unknown>();
  const append = (path: string, value: any): void => {
    if (value === undefined || value === null) return;
    if (value instanceof Date) target.append(path, value.toISOString());
    else if (value instanceof Blob && target instanceof FormData) target.append(path, value);
    else if (typeof value !== "object") target.append(path, String(value));
    else {
      if (ancestors.has(value)) throw new TypeError(`Circular reference detected in ${path}`);
      ancestors.add(value);
      const flat =
        !path.includes("[") &&
        Array.isArray(value) &&
        !value.some((v) => v !== null && typeof v === "object" && !(v instanceof Blob));
      for (const [key, v] of Object.entries(value)) {
        append(path ? `${path}[${flat ? "" : key}]` : key, v);
      }
      ancestors.delete(value);
    }
  };
  append("", body);
  return target;
}

const JSON_TYPE = /^\s*application\/(?:[\w.-]+\+)?json\b/i;

/** JSON text stays as it is; any other string becomes a JSON string (`hi` -> `"hi"`). */
function toJSONText(text: string): string {
  try {
    JSON.parse(text);
    return text;
  } catch {
    return JSON.stringify(text);
  }
}

/**
 * Encode the body as its `Content-Type` announces, with the axios defaults where there is none; may
 * change that header. `transformed`: the caller's own `transformRequest` has produced the body.
 */
export function encodeBody(
  body: unknown,
  headers: Record<string, any>,
  method: string,
  transformed: boolean
): unknown {
  const contentType = String(getHeader(headers, "content-type") ?? "");
  let form = body;
  if (isPlainData(body)) {
    if (/^\s*application\/x-www-form-urlencoded\b/i.test(contentType)) {
      return appendFields(new URLSearchParams(), body).toString();
    }
    if (/^\s*multipart\/form-data\b/i.test(contentType)) form = appendFields(new FormData(), body);
  }
  if (form instanceof FormData) {
    // Only fetch knows the boundary; a header without it makes the body unreadable
    deleteHeader(headers, "content-type");
  }
  if (form instanceof Date) {
    if (!contentType) setHeader(headers, "Content-Type", "application/json");
    return JSON.stringify(form);
  }
  if (typeof form === "string" && form !== "") {
    if (!contentType && /^(?:post|put|patch)$/i.test(method)) {
      // `api.post(url, "a=1&b=2")`: fetch would call it text/plain
      setHeader(headers, "Content-Type", "application/x-www-form-urlencoded");
    } else if (!transformed && JSON_TYPE.test(contentType)) {
      return toJSONText(form);
    }
  }
  return form;
}
