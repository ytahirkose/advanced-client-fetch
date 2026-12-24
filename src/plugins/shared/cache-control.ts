import { HEADER_NAME_TOKEN } from "../../core/headers";

// Case-insensitive substring matches, as in 1.9.1: fail closed on malformed lists such as
// `private; max-age=60`, `max-age=60 private` or `"no-store"`
const NO_STORE = /no-store/i;

const PRIVATE = /private/i;

const NO_CACHE = /no-cache/i;

/**
 * Response headers that forbid handing a stored response to another request: `Set-Cookie` (one
 * caller's session), `Cache-Control: no-store`, `private` or `no-cache` (RFC 9111 §5.2.2: no reuse
 * without revalidation, which these plugins do not do) and `Vary: *`. The single predicate behind
 * `cache()` / `cacheWithSWR()` (with their default `validateResponse` / TTL) and
 * `dedupe({ maxAge })`, so the plugins cannot drift apart. Directives are found by substring
 * (fail closed): anything that mentions them, however malformed, is not reused.
 */
export function reuseDirectives(response: Response): {
  setCookie: boolean;
  noStore: boolean;
  private: boolean;
  noCache: boolean;
  varyAll: boolean;
} {
  const cc = response.headers.get("cache-control") ?? "";
  return {
    setCookie: response.headers.has("set-cookie"),
    noStore: NO_STORE.test(cc),
    private: PRIVATE.test(cc),
    noCache: NO_CACHE.test(cc),
    // an unreadable name cannot be compared, so it counts as `*`
    varyAll: (response.headers.get("vary") ?? "").split(",").some((name) => {
      const n = name.trim().toLowerCase();
      return n === "*" || (n !== "" && !HEADER_NAME_TOKEN.test(n));
    })
  };
}

/** Lower-case header names in the response's `Vary`, sorted (`*` left out; see `varyAll`). */
export function varyNames(response: Response): string[] {
  const vary = response.headers?.get?.("vary");
  if (!vary) return [];
  const names = vary.split(",").map((name) => name.trim().toLowerCase());
  return [...new Set(names)].filter((name) => HEADER_NAME_TOKEN.test(name) && name !== "*").sort();
}

/** Request `Cache-Control: no-store` / `no-cache` (or `Pragma: no-cache`) skips cached entries. */
export function requestDirectives(request: Request): { noStore: boolean; noCache: boolean } {
  const cc = (request.headers.get("cache-control") ?? "").toLowerCase();
  const pragma = (request.headers.get("pragma") ?? "").toLowerCase();
  const noStore = /(?:^|,)\s*no-store\b/.test(cc);
  return {
    noStore,
    noCache: noStore || /(?:^|,)\s*(?:no-cache|max-age=0)\b/.test(cc) || pragma.includes("no-cache")
  };
}

/** `true` when no stored copy of `response` may be reused (see `reuseDirectives`). */
export function forbidsReuse(response: Response): boolean {
  const d = reuseDirectives(response);
  return d.setCookie || d.noStore || d.private || d.noCache || d.varyAll;
}
