/**
 * String interning for performance optimization
 */

// String interning cache
const stringCache = new Map<string, string>();
const MAX_CACHE_SIZE = 10000;

/**
 * Intern a string to reduce memory usage and improve comparison performance
 */
export function intern(str: string): string {
  if (str.length === 0) return str;

  // Check if string is already interned
  const cached = stringCache.get(str);
  if (cached) {
    return cached;
  }

  // Cache is full, clear some entries
  if (stringCache.size >= MAX_CACHE_SIZE) {
    // Remove 20% of entries (oldest first)
    let toRemove = MAX_CACHE_SIZE * 0.2;
    for (const key of stringCache.keys()) {
      if (toRemove-- <= 0) break;
      stringCache.delete(key);
    }
  }

  // Cache the string
  stringCache.set(str, str);
  return str;
}

/**
 * Intern multiple strings at once
 */
export function internStrings(strings: string[]): string[] {
  return strings.map(intern);
}

/**
 * Intern object keys
 */
export function internObjectKeys<T extends Record<string, any>>(obj: T): T {
  // fromEntries defines own properties: an own `__proto__` key must not set the prototype
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [intern(key), value])) as T;
}

/**
 * Intern header NAMES of a Headers object. Values are never interned: they may hold credentials
 * (Authorization, Cookie) and would otherwise be retained in a process-wide cache.
 */
export function internHeaders(headers: Headers): Headers {
  const result = new Headers();
  for (const [key, value] of headers.entries()) {
    result.set(intern(key), value);
  }
  return result;
}

/**
 * Clear string cache
 */
export function clearStringCache(): void {
  stringCache.clear();
}

/**
 * Get cache statistics
 */
export function getStringCacheStats(): { size: number; maxSize: number } {
  return {
    size: stringCache.size,
    maxSize: MAX_CACHE_SIZE
  };
}

/** `{ GET: "GET", ... }` with interned values */
function internTable<K extends string>(...names: K[]): Readonly<Record<K, string>> {
  return Object.fromEntries(names.map((name) => [name, intern(name)])) as Record<K, string>;
}

/** Common HTTP methods, pre-interned */
export const HTTP_METHODS: Readonly<
  Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS", string>
> = /* @__PURE__ */ internTable("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS");

/** Common headers, pre-interned */
export const COMMON_HEADERS: Readonly<
  Record<
    | "Content-Type"
    | "Authorization"
    | "User-Agent"
    | "Accept"
    | "Accept-Encoding"
    | "Accept-Language"
    | "Cache-Control"
    | "Connection"
    | "Host"
    | "Referer"
    | "X-Requested-With"
    | "X-CSRF-Token"
    | "X-XSRF-Token",
    string
  >
> = /* @__PURE__ */ internTable(
  "Content-Type",
  "Authorization",
  "User-Agent",
  "Accept",
  "Accept-Encoding",
  "Accept-Language",
  "Cache-Control",
  "Connection",
  "Host",
  "Referer",
  "X-Requested-With",
  "X-CSRF-Token",
  "X-XSRF-Token"
);

/** Common content types, pre-interned */
export const CONTENT_TYPES: Readonly<
  Record<
    | "application/json"
    | "application/x-www-form-urlencoded"
    | "multipart/form-data"
    | "text/plain"
    | "text/html"
    | "text/xml"
    | "application/xml"
    | "application/octet-stream",
    string
  >
> = /* @__PURE__ */ internTable(
  "application/json",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
  "text/html",
  "text/xml",
  "application/xml",
  "application/octet-stream"
);

/** Common response types, pre-interned */
export const RESPONSE_TYPES: Readonly<
  Record<"json" | "text" | "blob" | "arrayBuffer" | "stream" | "document", string>
> = /* @__PURE__ */ internTable("json", "text", "blob", "arrayBuffer", "stream", "document");
