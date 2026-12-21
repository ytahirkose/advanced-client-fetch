/**
 * Deduplication plugin for Advanced Client Fetch
 *
 * By default only *in-flight* requests with safe methods (GET, HEAD, OPTIONS) are shared:
 * concurrent identical requests resolve from a single network call, and nothing is remembered
 * once that call completes. Caching completed responses is opt-in via `maxAge` and is only
 * ever applied to safe methods (use the `cache()` plugin for real HTTP caching).
 */

import {
  bodyAwareKeyGenerator,
  createKeyGenerator,
  type HttpMethod,
  type Middleware,
  type Request,
  type Response
} from '@advanced-client-fetch/core';

const SAFE_METHODS: HttpMethod[] = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Headers that make a response caller-specific. They are part of the default dedupe key so that
 * concurrent requests from different users (e.g. a server proxying per-user tokens) or asking for
 * different representations are never merged into one response.
 */
export const DEDUPE_KEY_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'accept',
  'accept-language'
];

/**
 * Default dedupe key: method + URL (with query) + a hash of the credential / content-negotiation
 * headers listed in {@link DEDUPE_KEY_HEADERS}. Header values are hashed, never stored verbatim.
 */
export const defaultDedupeKeyGenerator = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  includeHeaders: DEDUPE_KEY_HEADERS,
  hashAlgorithm: 'fnv'
});

export interface DedupePluginOptions {
  /**
   * Keep completed responses for this many ms and serve them to later identical requests.
   * Default: 0 (disabled — only in-flight requests are shared). Only applied to safe methods
   * (GET/HEAD/OPTIONS) and successful (2xx) responses, whatever `methods` contains.
   */
  maxAge?: number;
  /** Maximum number of tracked in-flight requests (oldest stops being shared when exceeded) */
  maxPending?: number;
  /** Methods eligible for in-flight sharing (default: GET, HEAD, OPTIONS) */
  methods?: HttpMethod[];
  /**
   * Key generator for deduplication (may be async). Default: {@link defaultDedupeKeyGenerator}
   * (method + URL + hashed `Authorization`/`Cookie`/`X-API-Key`/`Accept`/... headers).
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
  response: Response;
  timestamp: number;
}

export interface InFlightRequest {
  promise: Promise<Response>;
  timestamp: number;
  key: string;
}

/**
 * In-memory deduplication storage with lazy unref'd cleanup and statistics
 */
export class MemoryDedupeStorage implements DedupeStorage {
  private storage = new Map<string, DedupeEntry>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private hits = 0;
  private pending = 0;

  constructor(private readonly maxEntryAge: number = 300000) {}

  private ensureCleanup(): void {
    if (this.cleanupInterval !== null) return;
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 30000);
    if (typeof (this.cleanupInterval as any).unref === 'function') {
      (this.cleanupInterval as any).unref();
    }
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.storage.entries()) {
      if (now - entry.timestamp > this.maxEntryAge) {
        this.storage.delete(key);
      }
    }
  }

  async get(key: string): Promise<DedupeEntry | undefined> {
    const entry = this.storage.get(key);
    if (!entry) return undefined;

    if (Date.now() - entry.timestamp > this.maxEntryAge) {
      this.storage.delete(key);
      return undefined;
    }

    return entry;
  }

  async set(key: string, entry: DedupeEntry): Promise<void> {
    this.ensureCleanup();
    this.storage.set(key, entry);
  }

  async delete(key: string): Promise<void> {
    this.storage.delete(key);
  }

  async clear(): Promise<void> {
    this.storage.clear();
    this.hits = 0;
  }

  recordHit(): void {
    this.hits++;
  }

  setPendingCount(count: number): void {
    this.pending = count;
  }

  stats(): DedupeStats {
    return {
      totalEntries: this.storage.size,
      pendingRequests: this.pending,
      cacheHits: this.hits
    };
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.storage.clear();
  }
}

/**
 * Create deduplication middleware that clones Responses safely for every caller
 */
export function dedupe(options: DedupePluginOptions = {}): Middleware {
  const {
    maxAge = 0,
    maxPending = 100,
    methods = SAFE_METHODS,
    keyGenerator = defaultDedupeKeyGenerator,
    onDedupe,
    storage = new MemoryDedupeStorage(),
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const eligibleMethods = new Set(methods.map((m) => m.toUpperCase()));
  const pendingRequests = new Map<string, InFlightRequest>();
  const updatePending = () => storage.setPendingCount?.(pendingRequests.size);

  return async (ctx, next) => {
    const method = (ctx.req.method || 'GET').toUpperCase();
    if (!eligibleMethods.has(method)) {
      return next();
    }

    const key = `${method}|${await keyGenerator(ctx.req)}`;
    const canUseCompletedCache = maxAge > 0 && SAFE_METHODS.includes(method as HttpMethod);

    if (canUseCompletedCache) {
      const cachedEntry = await storage.get(key);
      if (cachedEntry && Date.now() - cachedEntry.timestamp < maxAge) {
        onDedupe?.(key);
        storage.recordHit?.();
        const cloned = cachedEntry.response.clone();
        ctx.res = cloned;
        ctx.response = cloned;
        return;
      }
    }

    const pendingRequest = pendingRequests.get(key);
    if (pendingRequest) {
      onDedupe?.(key);
      storage.recordHit?.();
      const sharedRes = await pendingRequest.promise;
      const cloned = sharedRes.clone();
      ctx.res = cloned;
      ctx.response = cloned;
      return;
    }

    if (pendingRequests.size >= maxPending) {
      const oldestKey = pendingRequests.keys().next().value;
      if (oldestKey !== undefined) {
        pendingRequests.delete(oldestKey);
      }
    }

    const entry: InFlightRequest = { promise: undefined as unknown as Promise<Response>, timestamp: Date.now(), key };
    const requestPromise: Promise<Response> = (async () => {
      try {
        await next();
        const res = ctx.res ?? ctx.response;
        if (!res) {
          throw new Error('No response received');
        }
        if (canUseCompletedCache && res.ok) {
          await storage.set(key, {
            response: res.clone(),
            timestamp: Date.now()
          });
        }
        return res;
      } finally {
        if (pendingRequests.get(key) === entry) {
          pendingRequests.delete(key);
          updatePending();
        }
      }
    })();

    entry.promise = requestPromise;
    pendingRequests.set(key, entry);
    updatePending();

    const resolvedRes = await requestPromise;
    const callerRes = resolvedRes.clone();
    ctx.res = callerRes;
    ctx.response = callerRes;
  };
}

export function dedupeWithCustomKey(
  keyGenerator: (req: Request) => string | Promise<string>,
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator
  });
}

/**
 * Deduplicate including the request body in the key.
 *
 * The body is read from the payload registered by the client (string, URLSearchParams, binary);
 * stream / FormData / Blob bodies, or requests whose body was replaced by middleware, get a
 * unique key and are never shared. In-flight sharing applies to `methods` (default: GET, HEAD,
 * OPTIONS, POST, PUT, PATCH, DELETE); completed-response caching (`maxAge`) still only applies to
 * safe methods.
 */
export function dedupeWithBody(
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    methods: ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'],
    ...options,
    keyGenerator: (req) => `${bodyAwareKeyGenerator(req)}|${defaultDedupeKeyGenerator(req)}`
  });
}

export function dedupeWithHeaders(
  headers: string[],
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator: (req) => {
      const baseKey = defaultDedupeKeyGenerator(req);
      const headerKey = headers
        .map((h) => `${h}:${req.headers.get(h) || ''}`)
        .join('|');
      return `${baseKey}:headers:${headerKey}`;
    }
  });
}

/**
 * Get statistics for a dedupe storage. Pass the same storage instance to `dedupe({ storage })`.
 * Custom storages without a `stats()` method report zeros.
 */
export function getDedupeStats(storage: DedupeStorage): Promise<DedupeStats> {
  return Promise.resolve(
    storage.stats?.() ?? {
      totalEntries: 0,
      pendingRequests: 0,
      cacheHits: 0
    }
  );
}

export function clearDedupeCache(storage: DedupeStorage): Promise<void> {
  return storage.clear();
}
