import type { CacheOptions } from "../../core/index";

export interface CachePluginOptions extends CacheOptions {
  /** Enable cache plugin */
  enabled?: boolean;
  /** Cache only GET requests by default */
  cacheOnlyGET?: boolean;
  /** Serve stale response while revalidating in background */
  staleWhileRevalidate?: boolean;
  /** Additional stale window (ms) after ttl during which stale entries are served while revalidating (default: equals ttl) */
  staleTtl?: number;
  /**
   * Deadline (ms) for a `cacheWithSWR` background revalidation (default: 30000). A revalidation
   * that takes longer is aborted, so a hanging upstream never blocks later revalidations.
   */
  revalidateTimeout?: number;
  /**
   * Custom revalidation fetcher used in background by cacheWithSWR. By default revalidation is
   * sent through the rest of the middleware chain and the client's transport.
   */
  revalidate?: (request: Request) => Promise<Response>;
  /**
   * Cache requests that carry credentials (default: false): `Authorization`, `Cookie`, the other
   * `DEFAULT_SENSITIVE_HEADERS` (`X-API-Key`, `Private-Token`, ...), the client's
   * `sensitiveHeaders` and this plugin's `sensitiveHeaders`. Entries are kept per credential set
   * (since 1.9.1, whatever the `keyGenerator`): a keyed digest of the credential headers is added
   * to the key (never their values) and a stored response is only served to a request whose
   * credential headers are exactly equal.
   */
  cacheAuthenticated?: boolean;
  /**
   * Extra credential header names (added to the defaults and the client's `sensitiveHeaders`).
   * Invalid names throw a `ConfigurationError` when the plugin is created.
   */
  sensitiveHeaders?: string[];
  /**
   * Total body bytes kept by the default `MemoryCacheStorage` (default: 50 MiB); least recently
   * used entries are evicted first. Ignored when you pass your own `storage`.
   */
  maxTotalBytes?: number;
  /** Cache key generator (default: method and URL). `key` is the same option; this one wins. */
  keyGenerator?: (request: Request) => string;
  /** Cache validation */
  validateResponse?: (response: Response) => boolean;
  /**
   * Largest response body (bytes) that is stored (default: 5 MiB). Bigger responses, and
   * streaming responses (`text/event-stream`, NDJSON, `responseType: 'stream'`), pass through
   * uncached so the cache never holds unbounded bodies in memory.
   */
  maxEntryBytes?: number;
  /**
   * Only store responses that carry explicit freshness information (`Cache-Control: max-age` /
   * `s-maxage` or `Expires`). Default: false (responses without such headers are kept for
   * `ttl`). The Node.js presets set this to `true` (since 1.9.0).
   */
  requireCacheHeaders?: boolean;
}
