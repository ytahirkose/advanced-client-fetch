import { createKeyGenerator, DEFAULT_SENSITIVE_HEADERS } from "../../core/index";

/**
 * Headers that make a response caller-specific. They are part of the default dedupe key so that
 * concurrent requests from different users (e.g. a server proxying per-user tokens) or asking for
 * different representations are never merged into one response.
 */
export const DEDUPE_KEY_HEADERS: string[] = [
  ...DEFAULT_SENSITIVE_HEADERS,
  "accept",
  "accept-language"
];

/**
 * Request headers that select a different response for the same URL (a byte range, a 304 / 412).
 * Their values are part of every key, whatever the key generator: a plain GET must never receive
 * another caller's 206 part or empty 304.
 */
const SELECTING_HEADERS = [
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since",
  "if-match",
  "if-unmodified-since"
];

/**
 * `redirect` / `credentials` when they are not the fetch defaults: a request that wants the 3xx
 * itself (`maxRedirects: 0`) or sends no cookies gets another response for the same URL.
 */
export function fetchModeOf(request: Request): string {
  const { redirect, credentials } = request;
  const modes = [
    redirect && redirect !== "follow" ? redirect : "",
    credentials && credentials !== "same-origin" ? credentials : ""
  ];
  return modes.filter(Boolean).join(",");
}

/** The selecting headers of a request as `name:value` pairs, '' when it has none. */
export function selectingTuple(headers: Headers): string {
  const pairs: Array<[string, string]> = [];
  for (const name of SELECTING_HEADERS) {
    const value = headers.get(name);
    if (value !== null) pairs.push([name, value]);
  }
  return pairs.length > 0 ? JSON.stringify(pairs) : "";
}

/**
 * Default dedupe key: method + URL (with query) + a hash of the credential / content-negotiation
 * headers listed in {@link DEDUPE_KEY_HEADERS}. Header values are hashed, never stored verbatim.
 * SHA-256, because a key decides who receives a response: collisions of the 64-bit default hash of
 * `createKeyGenerator` can be computed in under a second.
 * (The `dedupe()` plugin adds its own credential separation on top of any key generator.)
 */
export const defaultDedupeKeyGenerator: (request: Request) => string = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  includeHeaders: DEDUPE_KEY_HEADERS,
  hashAlgorithm: "sha256"
});
