/**
 * Connect-time SSRF guard for Node.js (DNS-rebinding safe).
 *
 * `createSSRFProtection` / `createSafeClient` validate URLs (and, with `resolveHost`, the resolved
 * addresses) *before* the request is sent. fetch then performs its own DNS lookup, so a hostile DNS
 * server can answer with a public address for the check and a private one for the connection
 * (DNS rebinding / TOCTOU). `createSafeLookup()` closes that gap: it is a drop-in `lookup` function
 * for `net.connect` / `tls.connect`, undici `Agent({ connect: { lookup } })`, and
 * `http(s).Agent({ lookup })`, and it validates the addresses that the socket will actually connect
 * to.
 *
 * `node:dns` is loaded lazily with a dynamic `import()`, so importing this module is safe in
 * browsers, Edge runtimes, Deno and Bun bundles (the function is simply never called there).
 */

import { isDisallowedAddress, isIPAddress } from './security';

/** One resolved address, as produced by `dns.lookup(hostname, { all: true })` */
export interface LookupAddress {
  address: string;
  family: number;
}

/** Callback signature of `dns.lookup` (single-address or `all: true` form) */
export type LookupCallback = (
  error: NodeLikeError | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/** Minimal error shape passed to lookup callbacks (no Node.js types in public declarations) */
export interface NodeLikeError extends Error {
  code?: string;
  hostname?: string;
  address?: string;
}

/** Options object accepted by `dns.lookup` (subset) */
export interface LookupOptions {
  family?: number | string;
  hints?: number;
  all?: boolean;
  verbatim?: boolean;
  order?: string;
}

/** A `dns.lookup`-compatible function */
export type LookupFunction = (
  hostname: string,
  options: LookupOptions,
  callback: (error: NodeLikeError | null, addresses: LookupAddress[]) => void
) => void;

export interface SafeLookupOptions {
  /** Allow private / reserved addresses other than loopback (default: false) */
  allowPrivateIPs?: boolean;
  /** Allow loopback / unspecified addresses: 127.0.0.0/8, ::1, 0.0.0.0, :: (default: false) */
  allowLocalhost?: boolean;
  /**
   * Extra policy hook, called for every resolved address that passed the built-in checks.
   * Return `false` to block the connection.
   */
  isAllowed?: (address: string, family: number, hostname: string) => boolean;
  /**
   * Underlying resolver, called as `lookup(hostname, { ...options, all: true }, cb)`.
   * Default: `dns.lookup` from `node:dns` (loaded lazily).
   */
  lookup?: LookupFunction;
  /** Called when a connection is blocked (for logging / metrics) */
  onBlocked?: (info: { hostname: string; address: string; family: number }) => void;
}

/**
 * A `dns.lookup`-compatible function that rejects disallowed addresses with an `ESSRF` error.
 * Accepts `(hostname, cb)`, `(hostname, family, cb)` and `(hostname, options, cb)` call forms.
 */
export type SafeLookup = (
  hostname: string,
  optionsOrCallback: LookupOptions | number | LookupCallback,
  callback?: LookupCallback
) => void;

let defaultLookupPromise: Promise<LookupFunction> | undefined;

function loadDefaultLookup(): Promise<LookupFunction> {
  if (!defaultLookupPromise) {
    defaultLookupPromise = (import('node:dns') as unknown as Promise<{ lookup: LookupFunction }>)
      .then((dns) => dns.lookup as LookupFunction)
      .catch((error) => {
        defaultLookupPromise = undefined;
        throw error;
      });
  }
  return defaultLookupPromise;
}

function ssrfError(message: string, hostname: string, address?: string): NodeLikeError {
  const error = new Error(message) as NodeLikeError;
  error.name = 'SecurityError';
  error.code = 'ESSRF';
  error.hostname = hostname;
  if (address !== undefined) error.address = address;
  return error;
}

/**
 * Create a connect-time SSRF guard (`lookup` function) for Node.js sockets.
 *
 * Every address returned by DNS must be public (not private/reserved, not loopback) unless allowed
 * by the options; otherwise the connection fails with an error whose `code` is `'ESSRF'`. Because
 * the check runs on the address the socket really connects to, it is not affected by DNS
 * rebinding.
 *
 * Caveats:
 * - IP-literal URLs never call `lookup`; keep `createSafeClient` / `createSSRFProtection` in front
 *   to reject them (they check literals and every redirect hop).
 * - With an HTTP proxy the socket connects to the proxy, so only the proxy address is checked.
 *
 * @example
 * ```ts
 * import { Agent } from 'undici';
 * import { createSafeClient, createSafeLookup } from 'advanced-client-fetch';
 *
 * const dispatcher = new Agent({ connect: { lookup: createSafeLookup() } });
 * const client = createSafeClient({ fetchOptions: { dispatcher } });
 * ```
 */
export function createSafeLookup(options: SafeLookupOptions = {}): SafeLookup {
  const { allowPrivateIPs = false, allowLocalhost = false, isAllowed, onBlocked } = options;

  return function safeLookup(
    hostname: string,
    optionsOrCallback: LookupOptions | number | LookupCallback,
    maybeCallback?: LookupCallback
  ): void {
    let lookupOptions: LookupOptions;
    // Node calls lookup callbacks with only `error` on failure, like dns.lookup does.
    let callback: (error: NodeLikeError | null, address?: string | LookupAddress[], family?: number) => void;
    if (typeof optionsOrCallback === 'function') {
      callback = optionsOrCallback as typeof callback;
      lookupOptions = {};
    } else {
      callback = maybeCallback as typeof callback;
      lookupOptions =
        typeof optionsOrCallback === 'number'
          ? { family: optionsOrCallback }
          : { ...(optionsOrCallback ?? {}) };
    }
    if (typeof callback !== 'function') {
      throw new TypeError('createSafeLookup: callback must be a function');
    }
    const wantAll = lookupOptions.all === true;
    /** A throwing `isAllowed` policy blocks the address instead of crashing the process. */
    const safeIsAllowed = (address: string, family: number, host: string): boolean => {
      try {
        return Boolean(isAllowed!(address, family, host));
      } catch {
        return false;
      }
    };

    // The callback must run exactly once, even if it throws or the lookup misbehaves
    let settled = false;
    const finish = (error: NodeLikeError | null, addresses?: LookupAddress[]) => {
      if (settled) return;
      settled = true;
      if (error) {
        callback(error);
        return;
      }
      const list = addresses ?? [];
      if (list.length === 0) {
        callback(ssrfError(`SSRF protection: ${hostname} did not resolve to any address`, hostname));
        return;
      }
      for (const entry of list) {
        const address = entry?.address;
        const family = entry?.family ?? (typeof address === 'string' && address.includes(':') ? 6 : 4);
        const blocked =
          typeof address !== 'string' ||
          !isIPAddress(address) ||
          isDisallowedAddress(address, { allowPrivateIPs, allowLocalhost }) ||
          (isAllowed !== undefined && !safeIsAllowed(address, family, hostname));
        if (blocked) {
          try {
            onBlocked?.({ hostname, address: String(address), family });
          } catch {
            // never let a logging hook change the outcome
          }
          callback(
            ssrfError(
              `SSRF protection: ${hostname} resolves to disallowed address ${String(address)}`,
              hostname,
              String(address)
            )
          );
          return;
        }
      }
      if (wantAll) {
        callback(null, list);
      } else {
        callback(null, list[0].address, list[0].family);
      }
    };

    const run = (lookup: LookupFunction) => {
      try {
        lookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
          finish(error, addresses);
        });
      } catch (error) {
        // An exception thrown by the caller's own callback is not a lookup failure: rethrow it
        // instead of invoking the callback a second time.
        if (settled) throw error;
        finish(error as NodeLikeError);
      }
    };

    if (options.lookup) {
      run(options.lookup);
    } else {
      loadDefaultLookup().then(run, (error) => finish(error as NodeLikeError));
    }
  };
}
