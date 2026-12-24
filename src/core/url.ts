const URL_PLACEHOLDER_BASE = "http://base.invalid";

/**
 * `true` when `url` resolves to the same origin as `baseURL` and to its path or below it (after
 * WHATWG dot-segment normalisation, so `../` and `%2e%2e/` are taken into account). Relative
 * `baseURL`s (e.g. `/api` in a browser) are compared as paths.
 */
export function isWithinBaseURL(url: string, baseURL: string): boolean {
  let target: URL;
  let base: URL;
  try {
    base = new URL(baseURL, URL_PLACEHOLDER_BASE);
    target = new URL(url, base);
  } catch {
    return false;
  }
  if (target.origin !== base.origin) return false;
  if (hasEncodedDotSegment(target.pathname)) return false;
  const basePath = stripTrailingSlashes(base.pathname);
  return (
    target.pathname === basePath || target.pathname.startsWith(`${basePath}/`) || basePath === ""
  );
}

/** `path` without trailing slashes, in linear time (`/\/+$/` is quadratic on `////…x`). */
function stripTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end--;
  return path.slice(0, end);
}

/** Overlong UTF-8 / IIS `%uXXXX` spellings of `.`, `/` and `\` that some servers still decode. */
const NONSTANDARD_SEPARATORS: [RegExp, string][] = [
  [/%c0%ae|%e0%80%ae|%c0%2e/gi, "."],
  [/%c0%af|%e0%80%af|%c0%2f/gi, "/"],
  [/%c1%9c|%c0%5c|%e0%81%9c/gi, "\\"]
];

function decodeSegmentOnce(value: string): string {
  let out = value;
  for (const [pattern, replacement] of NONSTANDARD_SEPARATORS)
    out = out.replace(pattern, replacement);
  out = out.replace(/%u([0-9a-f]{4})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  try {
    out = decodeURIComponent(out);
  } catch {
    // malformed sequences elsewhere: decode the ASCII escapes only
    out = out.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }
  // fullwidth `．` `／` `＼` (normalised to ASCII by some stacks)
  return out
    .replace(/\uff0e/g, ".")
    .replace(/\uff0f/g, "/")
    .replace(/\uff3c/g, "\\");
}

/** `..`, also with a `;param` suffix (Tomcat/Spring) or surrounding whitespace/control characters. */
function isDotDotPart(part: string): boolean {
  const withoutParams = part.split(";")[0];
  return withoutParams!.replace(/[\u0000-\u0020]/g, "") === "..";
}

/**
 * True when a path segment is a `..` segment in disguise: `..;` path parameters, or a form that
 * percent-decodes (repeatedly, until stable, at most 5 rounds) to one, including encoded `/` `\`,
 * double encoding, overlong UTF-8 (`%c0%ae`), IIS `%u002e` and fullwidth separators. Encoded slashes
 * that do not form a dot segment (`group%2Fproject`, `a%2F..b`) are fine.
 */
function hasEncodedDotSegment(pathname: string): boolean {
  for (const segment of pathname.split("/")) {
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

/**
 * Build the request URL from `baseURL`, `url` and `query`.
 *
 * By default an absolute `url` (`https://...`, or another scheme) replaces `baseURL`; a
 * protocol-relative `//host/...` is passed through unchanged (browsers resolve it against the page
 * origin; Node's `Request` rejects it). With `allowAbsoluteUrls = false` it is treated as a path
 * below `baseURL` (`//users` -> `<baseURL>/users`), like any absolute URL. Pass
 * `allowAbsoluteUrls = false` to always resolve `url` below `baseURL`, path included (`../` is
 * rejected); use this when the path can come from user/LLM input, so default headers such as
 * `Authorization` can never be sent to another host or another part of the API.
 */
export function buildURL(
  baseURL?: string,
  url?: string | URL,
  query?: Record<string, any>,
  paramsSerializer?: (params: Record<string, any>) => string,
  allowAbsoluteUrls: boolean = true
): string {
  if (!url) {
    throw new Error("URL is required");
  }

  let fullURL: string;

  if (baseURL && !allowAbsoluteUrls) {
    // Untrusted paths can never escape baseURL (absolute / protocol-relative / other-scheme URLs
    // are treated as a path below baseURL, as axios does with `allowAbsoluteUrls: false`).
    const raw = typeof url === "string" ? url : url.toString();
    fullURL = joinBaseAndPath(baseURL, raw);
    // Dot segments (`../`, `%2e%2e/`) must not climb out of the baseURL path either.
    if (!isWithinBaseURL(fullURL, baseURL)) {
      throw new Error(`URL ${raw} resolves outside baseURL ${baseURL} (allowAbsoluteUrls: false)`);
    }
  } else if (typeof url === "string") {
    // Check if URL is absolute (including non-http schemes so SSRF guards see them as schemes, not relative paths)
    if (
      isAbsoluteURL(url) ||
      /^(?:[a-z][a-z0-9+.-]*:\/\/|data:|javascript:|vbscript:|blob:|about:|file:)/i.test(url)
    ) {
      fullURL = url;
    } else if (baseURL) {
      // Combine base URL with relative path
      fullURL = joinBaseAndPath(baseURL, url);
    } else {
      fullURL = url;
    }
  } else {
    fullURL = url.toString();
  }

  // Add query parameters
  if (query && Object.keys(query).length > 0) {
    const serializer = paramsSerializer || defaultParamsSerializer;
    const queryString = serializer(query);
    if (queryString) {
      // Query parameters go before a `#fragment` (after it they would never be sent)
      const hashIndex = fullURL.indexOf("#");
      const target = hashIndex === -1 ? fullURL : fullURL.slice(0, hashIndex);
      const hash = hashIndex === -1 ? "" : fullURL.slice(hashIndex);
      const separator = target.includes("?") ? "&" : "?";
      fullURL = `${target}${separator}${queryString}${hash}`;
    }
  }

  return fullURL;
}

/** Dates as ISO 8601, plain objects as JSON (instead of a local date string / `[object Object]`). */
function serializeQueryValue(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  if (value !== null && typeof value === "object") {
    // URL, URLSearchParams, Decimal, ObjectId, moment, … have a text form of their own
    if (!Array.isArray(value) && typeof value.toString === "function") {
      const text = String(value);
      if (!text.startsWith("[object ")) return text;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Join a base URL and a path, keeping a query string that is part of the base after the path. */
function joinBaseAndPath(baseURL: string, path: string): string {
  const queryIndex = baseURL.indexOf("?");
  const basePath = queryIndex === -1 ? baseURL : baseURL.slice(0, queryIndex);
  const baseQuery = queryIndex === -1 ? "" : baseURL.slice(queryIndex);
  const base = basePath.endsWith("/") ? basePath.slice(0, -1) : basePath;
  const joined = `${base}/${path.replace(/^\/+/, "")}`;
  if (!baseQuery) return joined;
  const hashIndex = joined.indexOf("#");
  const target = hashIndex === -1 ? joined : joined.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : joined.slice(hashIndex);
  return `${target}${target.includes("?") ? `&${baseQuery.slice(1)}` : baseQuery}${hash}`;
}

/**
 * Default query parameter serializer
 */
function defaultParamsSerializer(params: Record<string, any>): string {
  const searchParams = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      searchParams.append(key, serializeQueryValue(item));
    }
  }

  return searchParams.toString();
}

/**
 * Check if URL is absolute
 */
export function isAbsoluteURL(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://") || url.startsWith("//");
}
