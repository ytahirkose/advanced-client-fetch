/**
 * Stored bodies shared by `cache()` and `dedupe({ maxAge })`: bounded background copies, exact
 * byte accounting for their in-memory storages, a fresh `Response` per hit, and the credential
 * separation (keyed digest in the key + exact comparison of the credential headers).
 * @internal
 */

import { ConfigurationError, DEFAULT_SENSITIVE_HEADERS, copyResponseMeta, hashKey, type Context } from '@advanced-client-fetch/core';

/** Background body copies that take longer than this are dropped (ms). */
const MAX_COPY_MS = 30000;
/** Default total byte budget of `MemoryCacheStorage` / `MemoryDedupeStorage` (50 MiB). */
export const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** A stored response: the complete body bytes, never a stream or a tee branch. */
interface StoredBody {
  /** `null` for responses without a body */
  readonly bytes: Uint8Array | null;
  readonly status: number;
  readonly statusText: string;
  readonly headers: ReadonlyArray<[string, string]>;
  /** Final URL and redirect flag of the fetched response (`new Response()` cannot set them) */
  readonly url: string;
  readonly redirected: boolean;
  readonly type: ResponseType;
  /** Exact credential headers (`credentialTuple`) of the request that produced it */
  readonly credentials: string;
}

const records = new WeakMap<Response, StoredBody>();

/**
 * A new, unread `Response` for a stored body. Its body is a plain (non-byte) stream that hands out
 * a copy of the stored bytes when first read: no tee, so the stored bytes are held once whatever
 * the number of hits, and cancelling the body settles at once.
 */
function responseFrom(record: StoredBody): Response {
  const { bytes } = record;
  const body =
    bytes === null
      ? null
      : new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (bytes.byteLength > 0) controller.enqueue(bytes.slice());
              controller.close();
            }
          },
          // no eager pull: the copy is only made when the body is read
          { highWaterMark: 0 }
        );
  const response = new Response(body, {
    status: record.status,
    statusText: record.statusText,
    headers: new Headers(record.headers as [string, string][])
  });
  // Keep what `fetch()` reported (a hit used to have `url: ''` / `redirected: false`), also on
  // the hit's clones (core's copyResponseMeta overrides `clone()`)
  copyResponseMeta(response, { url: record.url, redirected: record.redirected, type: record.type } as Response);
  records.set(response, record);
  return response;
}

/**
 * The response to hand to a caller for a stored entry: a fresh `Response` built from the stored
 * bytes, or `clone()` for responses that were not stored by this module (custom storages).
 */
export function replay(stored: Response): Response {
  const record = records.get(stored);
  return record ? responseFrom(record) : stored.clone();
}

/** Stored body bytes of a response produced by this module (0 for anything else). */
export function storedSize(response: Response | undefined): number {
  return (response && records.get(response)?.bytes?.byteLength) ?? 0;
}

/** Exact credential tuple recorded with a stored response; `undefined` when unknown. */
export function storedCredentials(response: Response | undefined): string | undefined {
  return response ? records.get(response)?.credentials : undefined;
}

/** The same stored body with other headers (e.g. `cacheWithSWR` timestamps). */
export function withHeaders(response: Response, headers: Headers): Response | undefined {
  const record = records.get(response);
  if (!record) return undefined;
  return responseFrom({ ...record, headers: [...headers] });
}

/** Read `stream` completely, up to `maxBytes` and `MAX_COPY_MS`; `undefined` otherwise. */
async function readBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | undefined> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, MAX_COPY_MS);
  (timer as any).unref?.();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (timedOut) return undefined;
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    reader.cancel().catch(() => {});
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) return undefined;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function store(
  source: Response,
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  credentials: string
): Promise<Response | undefined> {
  let bytes: Uint8Array | null = null;
  if (body) {
    const read = await readBounded(body, maxBytes);
    if (read === undefined) return undefined;
    bytes = read;
  }
  return responseFrom({
    bytes,
    status: source.status,
    statusText: source.statusText,
    headers: [...source.headers],
    url: typeof source.url === 'string' ? source.url : '',
    redirected: source.redirected === true,
    type: typeof source.type === 'string' ? source.type : 'default',
    credentials
  });
}

/**
 * Read a copy of the body (a tee branch) up to `maxBytes` and return it as a stored response;
 * `undefined` when it is larger, when Content-Length already says so, when it takes longer than
 * `MAX_COPY_MS`, or when reading fails. The caller's response is untouched. `credentials` is the
 * request's `credentialTuple`, compared exactly on every hit.
 */
export async function bufferForCache(
  response: Response,
  maxBytes: number,
  credentials = ''
): Promise<Response | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  const copy = response.clone();
  return store(response, copy.body, maxBytes, credentials);
}

/**
 * The stored form of a response given to a storage's `set()`: as is when this module produced
 * it, otherwise its body is read now (consumed, measured, at most `maxBytes`) so that the byte
 * budget counts what is really held. `undefined` when larger or unreadable.
 */
export async function toStored(response: Response, maxBytes: number): Promise<Response | undefined> {
  if (records.has(response)) return response;
  if (response.bodyUsed) return undefined;
  return store(response, response.body, maxBytes, '');
}

// Case-insensitive substring matches, as in 1.9.1: fail closed on malformed lists such as
// `private; max-age=60`, `max-age=60 private` or `"no-store"`
const NO_STORE = /no-store/i;
const PRIVATE = /private/i;
const NO_CACHE = /no-cache/i;

/**
 * Response headers that forbid handing a stored response to another request: `Set-Cookie` (one
 * caller's session), `Cache-Control: no-store`, `private` or `no-cache` (RFC 9111 §5.2.2: no reuse
 * without revalidation, which these plugins do not do) and `Vary: *`. The single predicate behind
 * `cache()` / `cacheWithSWR()` (with their default `validateResponse` / TTL) and
 * `dedupe({ maxAge })`, so the plugins cannot drift apart. Directives are found by substring
 * (fail closed): anything that mentions them, however malformed, is not reused.
 */
export function reuseDirectives(response: Response): {
  setCookie: boolean;
  noStore: boolean;
  private: boolean;
  noCache: boolean;
  varyAll: boolean;
} {
  const cc = response.headers.get('cache-control') ?? '';
  return {
    setCookie: response.headers.has('set-cookie'),
    noStore: NO_STORE.test(cc),
    private: PRIVATE.test(cc),
    noCache: NO_CACHE.test(cc),
    // an unreadable name cannot be compared, so it counts as `*`
    varyAll: (response.headers.get('vary') ?? '').split(',').some((name) => {
      const n = name.trim().toLowerCase();
      return n === '*' || (n !== '' && !HEADER_NAME_TOKEN.test(n));
    })
  };
}

/** Lower-case header names in the response's `Vary`, sorted (`*` left out; see `varyAll`). */
export function varyNames(response: Response): string[] {
  const vary = response.headers?.get?.('vary');
  if (!vary) return [];
  const names = vary.split(',').map((name) => name.trim().toLowerCase());
  return [...new Set(names)].filter((name) => HEADER_NAME_TOKEN.test(name) && name !== '*').sort();
}

/** Request `Cache-Control: no-store` / `no-cache` (or `Pragma: no-cache`) skips cached entries. */
export function requestDirectives(request: Request): { noStore: boolean; noCache: boolean } {
  const cc = (request.headers.get('cache-control') ?? '').toLowerCase();
  const pragma = (request.headers.get('pragma') ?? '').toLowerCase();
  const noStore = /(?:^|,)\s*no-store\b/.test(cc);
  return { noStore, noCache: noStore || /(?:^|,)\s*(?:no-cache|max-age=0)\b/.test(cc) || pragma.includes('no-cache') };
}

/** `true` when no stored copy of `response` may be reused (see `reuseDirectives`). */
export function forbidsReuse(response: Response): boolean {
  const d = reuseDirectives(response);
  return d.setCookie || d.noStore || d.private || d.noCache || d.varyAll;
}

/** RFC 9110 §5.6.2 token, lower-case */
const HEADER_NAME_TOKEN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

/**
 * Plugin option header names: trimmed, lower-case, de-duplicated (empty entries skipped).
 * Invalid names throw a `ConfigurationError` when the plugin is created (never per request).
 */
export function normalizePluginHeaderNames(list: unknown, option: string): string[] {
  if (list === undefined || list === null) return [];
  const items: unknown[] | undefined = typeof list === 'string' ? [list] : Array.isArray(list) ? list : undefined;
  if (!items) throw new ConfigurationError(`${option} must be an array of header names`, option);
  const names = new Set<string>();
  for (const item of items) {
    const name = typeof item === 'string' ? item.trim().toLowerCase() : undefined;
    if (name === '') continue;
    if (name === undefined || !HEADER_NAME_TOKEN.test(name)) {
      throw new ConfigurationError(`${option}: ${JSON.stringify(item)} is not a valid header name`, option);
    }
    names.add(name);
  }
  return [...names];
}

/** Per-request input (`ctx.meta`): same normalisation, invalid entries are dropped. */
function lenientNames(list: unknown): string[] {
  const items: unknown[] = typeof list === 'string' ? [list] : Array.isArray(list) ? list : [];
  const names: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const name = item.trim().toLowerCase();
    if (HEADER_NAME_TOKEN.test(name)) names.push(name);
  }
  return names;
}

/** Same registered symbol as the client's (`CLIENT_SENSITIVE_HEADERS` in core) */
const CLIENT_SENSITIVE_HEADERS = Symbol.for('advanced-client-fetch.clientSensitiveHeaders');

/**
 * Credential header names for a request: `DEFAULT_SENSITIVE_HEADERS`, the client's
 * `sensitiveHeaders` (which a request cannot remove), the request's `meta.sensitiveHeaders` and
 * the plugin's own (already normalised) list.
 */
export function credentialHeaderNames(ctx: Context | undefined, extra?: readonly string[]): string[] {
  const meta = ctx?.meta as Record<PropertyKey, unknown> | undefined;
  return [
    ...new Set([
      ...DEFAULT_SENSITIVE_HEADERS.map((h) => h.toLowerCase()),
      ...lenientNames(meta?.[CLIENT_SENSITIVE_HEADERS]),
      ...lenientNames(meta?.sensitiveHeaders),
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
  return parts.join('\n');
}

function randomSecret(): string {
  const words = new Uint32Array(8);
  const cryptoApi = (globalThis as { crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }).crypto;
  if (typeof cryptoApi?.getRandomValues === 'function') {
    cryptoApi.getRandomValues(words);
  } else {
    // Only where WebCrypto is missing (e.g. Node 18 without --experimental-global-webcrypto); the
    // exact credential comparison, not this secret, is what keeps tenants apart
    for (let i = 0; i < words.length; i++) words[i] = Math.floor(Math.random() * 0x100000000);
  }
  return Array.from(words, (w) => w.toString(16).padStart(8, '0')).join('');
}

/** 32 random bytes as 64 hex chars = one SHA-256 block, so HMAC needs no key hashing */
const SECRET = randomSecret();
const xorKey = (pad: number) => Array.from(SECRET, (ch) => String.fromCharCode(ch.charCodeAt(0) ^ pad)).join('');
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
  return hashKey(OUTER_KEY + hashKey(INNER_KEY + tuple, 'sha256'), 'sha256').slice(0, 32);
}

/** @internal Test hook: force digests (e.g. a constant to simulate a collision); `undefined` restores. */
export function __setCredentialDigestForTests(fn: ((tuple: string) => string) | undefined): void {
  digestOverride = fn;
}
