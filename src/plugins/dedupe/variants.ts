import type { Middleware, Request } from "../../core/index";
import { getBodyKey } from "../../core/index";
import { normalizePluginHeaderNames } from "../shared/credentials";
import { dedupe } from "./dedupe";
import { defaultDedupeKeyGenerator } from "./keys";
import type { DedupePluginOptions, DedupeStats, DedupeStorage } from "./options";

export function dedupeWithCustomKey(
  keyGenerator: (req: Request) => string | Promise<string>,
  options: Omit<DedupePluginOptions, "keyGenerator"> = {}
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
  options: Omit<DedupePluginOptions, "keyGenerator"> = {}
): Middleware {
  return dedupe({
    methods: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
    ...options,
    keyGenerator: (req) => `${defaultDedupeKeyGenerator(req)}|${getBodyKey(req, "sha256")}`
  });
}

/**
 * Deduplicate only requests whose `headers` are equal too. The headers are treated like
 * `sensitiveHeaders`: a keyed digest of their values goes into the key (never the clear values,
 * so nothing reaches `onDedupe`) and they are compared exactly before a request joins or reuses
 * an entry.
 */
export function dedupeWithHeaders(
  headers: string[],
  options: Omit<DedupePluginOptions, "keyGenerator"> = {}
): Middleware {
  return dedupe({
    ...options,
    sensitiveHeaders: [
      ...normalizePluginHeaderNames(options.sensitiveHeaders, "dedupe.sensitiveHeaders"),
      ...normalizePluginHeaderNames(headers, "dedupeWithHeaders.headers")
    ]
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
