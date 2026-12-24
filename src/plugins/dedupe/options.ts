import type { HttpMethod, Request, Response } from "../../core/index";

export interface DedupePluginOptions {
  /**
   * Keep completed responses for this many ms and serve them to later identical requests.
   * Default: 0 (disabled — only in-flight requests are shared). Only applied to safe methods
   * (GET/HEAD/OPTIONS) and successful (2xx) responses, whatever `methods` contains. Since 1.9.2
   * never to responses that `cache()` would not reuse either: `Set-Cookie`,
   * `Cache-Control: no-store | private | no-cache`, `Vary: *`. A stored response with another
   * `Vary` is reused only by requests with equal values of the named headers (since 1.9.3). The
   * lifetime is `maxAge`, not the response's own `max-age` / `Expires`. Requests with `Range` or
   * conditional headers (`If-None-Match`, …) neither store nor reuse completed responses, and a
   * request with `Cache-Control: no-cache` / `no-store` skips the stored one.
   */
  maxAge?: number;
  /**
   * Largest body (bytes) kept for `maxAge` (default: 5 MiB, as `cache()`). The copy is read in the
   * background and stored only once the whole body arrived; larger, failed or aborted bodies are
   * never stored.
   */
  maxEntryBytes?: number;
  /**
   * Total body bytes kept by the default `MemoryDedupeStorage` for `maxAge` (default: 50 MiB);
   * least recently stored entries are evicted first. Ignored when you pass your own `storage`.
   */
  maxTotalBytes?: number;
  /**
   * Extra credential header names, on top of `DEFAULT_SENSITIVE_HEADERS` and the client's
   * `sensitiveHeaders`. Invalid names throw a `ConfigurationError` when the plugin is created.
   */
  sensitiveHeaders?: string[];
  /** Maximum number of tracked in-flight requests (oldest stops being shared when exceeded) */
  maxPending?: number;
  /** Methods eligible for in-flight sharing (default: GET, HEAD, OPTIONS) */
  methods?: HttpMethod[];
  /**
   * Key generator for deduplication (may be async). Default: {@link defaultDedupeKeyGenerator}
   * (method + URL + a hash of the `DEFAULT_SENSITIVE_HEADERS` credentials, `Accept` and
   * `Accept-Language`). Whatever the generator, the plugin always adds credential separation: a
   * keyed digest of the credential headers (`DEFAULT_SENSITIVE_HEADERS`, the client's and this
   * plugin's `sensitiveHeaders`) is appended to the key, and a request only joins / reuses an
   * entry whose credential headers are exactly equal to its own.
   */
  keyGenerator?: (req: Request) => string | Promise<string>;
  /** Callback when request is deduplicated */
  onDedupe?: (key: string) => void;
  /** Storage for completed responses (only used when `maxAge > 0`) and statistics */
  storage?: DedupeStorage;
  /** Enable deduplication */
  enabled?: boolean;
}

export interface DedupeStats {
  totalEntries: number;
  pendingRequests: number;
  cacheHits: number;
}

export interface DedupeStorage {
  get(key: string): Promise<DedupeEntry | undefined>;
  set(key: string, entry: DedupeEntry): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  /** Optional statistics hook used by `getDedupeStats` */
  stats?(): DedupeStats;
  /** Optional hook: called by the middleware for every deduplicated request */
  recordHit?(): void;
  /** Optional hook: called by the middleware whenever the in-flight count changes */
  setPendingCount?(count: number): void;
}

export interface DedupeEntry {
  /**
   * Stored response. `MemoryDedupeStorage` returns a new, unread response on every `get()`; the
   * plugin hands each caller its own response built from the stored bytes.
   */
  response: Response;
  timestamp: number;
  /**
   * Hash of the request headers named in the response's `Vary` (absent without `Vary`). Custom
   * storages must keep it: an entry with `Vary` but without this field is never reused.
   */
  variant?: string;
}

export interface InFlightRequest {
  promise: Promise<Response>;
  timestamp: number;
  key: string;
}
