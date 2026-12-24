import type { Context } from "../../core/index";
import { varyNames } from "../shared/cache-control";
import { credentialHeaderNames, credentialTuple } from "../shared/credentials";
import { variantOf } from "../shared/variant";

/** Default cache key: method and URL */
export function defaultCacheKey(request: Request): string {
  return `${request.method}:${request.url}`;
}

/**
 * Requests carrying credentials (`Authorization`, `Cookie`, the API-key / token headers of
 * `DEFAULT_SENSITIVE_HEADERS` such as `X-API-Key`, and the client's / plugin's `sensitiveHeaders`)
 * are personalised: not cached unless `cacheAuthenticated` is set, and then only per credential
 * set. Returns the exact credential tuple ('' for anonymous requests).
 */
export function requestCredentials(
  ctx: Context,
  pluginSensitiveHeaders: readonly string[]
): string {
  return credentialTuple(ctx.req, credentialHeaderNames(ctx, pluginSensitiveHeaders));
}

/** Stored keys that can be tracked; beyond it the oldest ones are dropped from the cache. */
const MAX_TRACKED_KEYS = 10_000;

interface Tracked {
  /** Header names of the latest `Vary` */
  names: string[];
  /** Every stored key: one per variant and credential set */
  keys: Set<string>;
}

/**
 * Knows every stored key of a base key (method + URL): variants of a response with `Vary` live
 * under keys of their own, and all of them have to go when the URL is invalidated. A key that
 * cannot be tracked must therefore not stay in the cache.
 */
export class VaryIndex {
  private readonly bases = new Map<string, Tracked>();
  /** Stored key -> base key, oldest first */
  private readonly order = new Map<string, string>();
  private readonly maxKeys: number;

  constructor(maxKeys: number = MAX_TRACKED_KEYS) {
    this.maxKeys = maxKeys;
  }

  keyFor(baseKey: string, request: Request, suffix: string): string {
    const names = this.bases.get(baseKey)?.names;
    // Hashed: `Vary: Authorization` must not put a token into a key
    const variant = names?.length ? `|vary:${variantOf(names, request.headers)}` : "";
    return `${baseKey}${variant}${suffix}`;
  }

  /** Key to store `response` under, and the keys to delete from the storage to make room. */
  add(
    baseKey: string,
    request: Request,
    response: Response,
    suffix: string
  ): { key: string; evicted: string[] } {
    let base = this.bases.get(baseKey);
    if (!base) {
      base = { names: [], keys: new Set() };
      this.bases.set(baseKey, base);
    }
    base.names = varyNames(response);
    const key = this.keyFor(baseKey, request, suffix);
    base.keys.add(key);
    this.order.delete(key);
    this.order.set(key, baseKey);

    const evicted: string[] = [];
    for (const [oldestKey, oldestBase] of this.order) {
      if (this.order.size <= this.maxKeys) break;
      this.order.delete(oldestKey);
      evicted.push(oldestKey);
      const owner = this.bases.get(oldestBase);
      owner?.keys.delete(oldestKey);
      if (owner?.keys.size === 0) this.bases.delete(oldestBase);
    }
    return { key, evicted };
  }

  /** All stored keys of `baseKey` (the base key included); forgets them. */
  take(baseKey: string): string[] {
    const keys = this.bases.get(baseKey)?.keys ?? new Set<string>();
    this.bases.delete(baseKey);
    for (const key of keys) this.order.delete(key);
    return [...new Set([baseKey, ...keys])];
  }
}
