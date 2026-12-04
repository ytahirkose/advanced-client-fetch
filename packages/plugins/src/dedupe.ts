/**
 * Deduplication plugin for Advanced Client Fetch
 */

import {
  defaultKeyGenerator,
  type Middleware,
  type Request,
  type Response
} from '@advanced-client-fetch/core';

export interface DedupePluginOptions {
  /** Maximum age for deduplication in milliseconds */
  maxAge?: number;
  /** Maximum number of pending requests */
  maxPending?: number;
  /** Key generator for deduplication */
  keyGenerator?: (req: Request) => string;
  /** Callback when request is deduplicated */
  onDedupe?: (key: string) => void;
  /** Enable deduplication */
  enabled?: boolean;
}

export interface DedupeStorage {
  get(key: string): Promise<DedupeEntry | undefined>;
  set(key: string, entry: DedupeEntry): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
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
 * In-memory deduplication storage with lazy unref'd cleanup
 */
export class MemoryDedupeStorage implements DedupeStorage {
  private storage = new Map<string, DedupeEntry>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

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
      if (now - entry.timestamp > 300000) {
        this.storage.delete(key);
      }
    }
  }

  async get(key: string): Promise<DedupeEntry | undefined> {
    const entry = this.storage.get(key);
    if (!entry) return undefined;

    if (Date.now() - entry.timestamp > 300000) {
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
    maxAge = 30000,
    maxPending = 10,
    keyGenerator = defaultKeyGenerator,
    onDedupe,
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const storage = new MemoryDedupeStorage();
  const pendingRequests = new Map<string, InFlightRequest>();

  return async (ctx, next) => {
    const key = keyGenerator(ctx.req);
    const now = Date.now();

    const pendingRequest = pendingRequests.get(key);
    if (pendingRequest) {
      onDedupe?.(key);
      const sharedRes = await pendingRequest.promise;
      const cloned = sharedRes.clone();
      ctx.res = cloned;
      ctx.response = cloned;
      return;
    }

    if (pendingRequests.size >= maxPending) {
      const oldestKey = pendingRequests.keys().next().value;
      if (oldestKey) {
        pendingRequests.delete(oldestKey);
      }
    }

    const requestPromise = (async () => {
      try {
        const cachedEntry = await storage.get(key);
        if (cachedEntry && Date.now() - cachedEntry.timestamp < maxAge) {
          onDedupe?.(key);
          return cachedEntry.response;
        }

        await next();
        const res = ctx.res ?? ctx.response;
        if (!res) {
          throw new Error('No response received');
        }
        await storage.set(key, {
          response: res.clone(),
          timestamp: Date.now()
        });
        return res;
      } finally {
        pendingRequests.delete(key);
      }
    })();

    pendingRequests.set(key, {
      promise: requestPromise,
      timestamp: now,
      key
    });

    const resolvedRes = await requestPromise;
    const callerRes = resolvedRes.clone();
    ctx.res = callerRes;
    ctx.response = callerRes;
  };
}

export function dedupeWithCustomKey(
  keyGenerator: (req: Request) => string,
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator
  });
}

export function dedupeWithBody(
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator: (req) => {
      const baseKey = defaultKeyGenerator(req);
      const bodyKey = req.body ? JSON.stringify(req.body) : '';
      return `${baseKey}:body:${bodyKey}`;
    }
  });
}

export function dedupeWithHeaders(
  headers: string[],
  options: Omit<DedupePluginOptions, 'keyGenerator'> = {}
): Middleware {
  return dedupe({
    ...options,
    keyGenerator: (req) => {
      const baseKey = defaultKeyGenerator(req);
      const headerKey = headers
        .map((h) => `${h}:${req.headers.get(h) || ''}`)
        .join('|');
      return `${baseKey}:headers:${headerKey}`;
    }
  });
}

export function getDedupeStats(_storage: DedupeStorage): Promise<{
  totalEntries: number;
  pendingRequests: number;
  cacheHits: number;
}> {
  return Promise.resolve({
    totalEntries: 0,
    pendingRequests: 0,
    cacheHits: 0
  });
}

export function clearDedupeCache(storage: DedupeStorage): Promise<void> {
  return storage.clear();
}
