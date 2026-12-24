import { CLIENT_SENSITIVE_HEADERS, normalizeHeaderNames } from "../../core/headers";
import type { Context } from "../../core/index";
import { DEFAULT_SENSITIVE_HEADERS, hashKey } from "../../core/index";

export { normalizeHeaderNames as normalizePluginHeaderNames } from "../../core/headers";

/**
 * Credential header names for a request: `DEFAULT_SENSITIVE_HEADERS`, the client's
 * `sensitiveHeaders` (which a request cannot remove), the request's `meta.sensitiveHeaders` and
 * the plugin's own (already normalised) list.
 */
export function credentialHeaderNames(
  ctx: Context | undefined,
  extra?: readonly string[]
): string[] {
  const meta = ctx?.meta as Record<PropertyKey, unknown> | undefined;
  return [
    ...new Set([
      ...DEFAULT_SENSITIVE_HEADERS,
      ...normalizeHeaderNames(meta?.[CLIENT_SENSITIVE_HEADERS], "", true),
      ...normalizeHeaderNames(meta?.sensitiveHeaders, "", true),
      ...(extra ?? [])
    ])
  ];
}

/**
 * The exact credential headers of a request (`name:value` lines, sorted by name), '' when it
 * carries none. Kept in memory with pending / stored entries and compared with `===`; never put
 * into keys, `onDedupe` or events.
 */
export function credentialTuple(request: Request, names: readonly string[]): string {
  const parts: string[] = [];
  for (const name of [...names].sort()) {
    const value = request.headers.get(name);
    if (value !== null) parts.push(`${name}:${value}`);
  }
  return parts.join("\n");
}

function randomSecret(): string {
  const words = new Uint32Array(8);
  const cryptoApi = (
    globalThis as { crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }
  ).crypto;
  if (typeof cryptoApi?.getRandomValues === "function") {
    cryptoApi.getRandomValues(words);
  } else {
    // Only where WebCrypto is missing (e.g. Node 18 without --experimental-global-webcrypto); the
    // exact credential comparison, not this secret, is what keeps tenants apart
    for (let i = 0; i < words.length; i++) words[i] = Math.floor(Math.random() * 0x100000000);
  }
  return Array.from(words, (w) => w.toString(16).padStart(8, "0")).join("");
}

/** 32 random bytes as 64 hex chars = one SHA-256 block, so HMAC needs no key hashing */
const SECRET = randomSecret();

const xorKey = (pad: number) =>
  Array.from(SECRET, (ch) => String.fromCharCode(ch.charCodeAt(0) ^ pad)).join("");

const INNER_KEY = xorKey(0x36);

const OUTER_KEY = xorKey(0x5c);

let digestOverride: ((tuple: string) => string) | undefined;

/**
 * Keyed digest (HMAC-SHA-256 construction over the hex inner hash, per-process random key,
 * 128-bit output) of a credential tuple, for keys. Collisions cannot be precomputed; even if one
 * occurred, entries are only shared when the tuples are exactly equal.
 */
export function credentialDigest(tuple: string): string {
  if (digestOverride) return digestOverride(tuple);
  return hashKey(OUTER_KEY + hashKey(INNER_KEY + tuple, "sha256"), "sha256").slice(0, 32);
}

/** @internal Test hook: force digests (e.g. a constant to simulate a collision); `undefined` restores. */
export function __setCredentialDigestForTests(fn: ((tuple: string) => string) | undefined): void {
  digestOverride = fn;
}
