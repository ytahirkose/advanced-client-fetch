import { stripTrailingDots } from "../security/address";
import type { NodeDnsResolverOptions } from "./types";

interface DnsCacheEntry {
  addresses: string[];
  expiresAt: number;
}

/**
 * Create a Node.js DNS resolver compatible with `SecurityOptions.resolveHost`.
 *
 * Dynamically imports `node:dns/promises` on first invocation so importing this module
 * never breaks browser, Cloudflare Workers, Deno, or Bun bundles.
 *
 * Calls `lookup(hostname, { all: true, verbatim: true })` and returns every resolved IP address.
 */
export function createNodeDnsResolver(
  options: NodeDnsResolverOptions = {}
): (hostname: string) => Promise<string[]> {
  const ttlMs =
    typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : 0;
  const maxEntries =
    typeof options.maxEntries === "number" &&
    Number.isFinite(options.maxEntries) &&
    options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : 1000;

  const cache = ttlMs > 0 ? new Map<string, DnsCacheEntry>() : undefined;
  let dnsPromise:
    | Promise<{
        lookup: (
          hostname: string,
          opts: { all: true; verbatim: true }
        ) => Promise<Array<{ address: string }>>;
      }>
    | undefined;

  const loadDns = () => {
    if (!dnsPromise) {
      dnsPromise = (
        import("node:dns/promises") as Promise<{
          lookup: (
            hostname: string,
            opts: { all: true; verbatim: true }
          ) => Promise<Array<{ address: string }>>;
        }>
      ).catch((err) => {
        dnsPromise = undefined;
        throw err;
      });
    }
    return dnsPromise!;
  };

  return async (hostname: string): Promise<string[]> => {
    const trimmed = hostname.trim();
    const unbracketed =
      trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
    const key = stripTrailingDots(unbracketed).toLowerCase();

    if (cache) {
      const now = Date.now();
      const hit = cache.get(key);
      if (hit && hit.expiresAt > now) {
        // Refresh insertion order for LRU eviction
        cache.delete(key);
        cache.set(key, hit);
        return [...hit.addresses];
      }
      if (hit) {
        cache.delete(key);
      }
    }

    const dns = await loadDns();
    const results = await dns.lookup(key, { all: true, verbatim: true });
    const addresses = results.map((entry) => entry.address);

    if (cache) {
      const now = Date.now();
      if (cache.size >= maxEntries) {
        for (const [entryKey, entry] of cache.entries()) {
          if (entry.expiresAt <= now) {
            cache.delete(entryKey);
          }
        }
        while (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      cache.set(key, { addresses: [...addresses], expiresAt: now + ttlMs });
    }

    return addresses;
  };
}

/** True on runtimes that provide `node:dns/promises` (Node.js, Bun, Deno's Node compatibility). */
function hasNodeDns(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (typeof proc?.versions?.node !== "string") return false;
  // Cloudflare Workers (nodejs_compat) expose process.versions.node without a usable DNS lookup
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  if (nav?.userAgent === "Cloudflare-Workers") return false;
  // workerd global (also present when the user agent is customised)
  return typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== "function";
}

let nodeDnsProbe: Promise<boolean> | undefined;

/** Whether `node:dns/promises` can actually be imported here (checked once per process). */
export function probeNodeDns(): Promise<boolean> {
  if (!hasNodeDns()) return Promise.resolve(false);
  nodeDnsProbe ??= (import("node:dns/promises") as Promise<any>).then(
    (mod) => typeof (mod?.lookup ?? mod?.default?.lookup) === "function",
    () => false
  );
  return nodeDnsProbe;
}
