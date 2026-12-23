/**
 * Bounded background body copies shared by `cache()` and `dedupe({ maxAge })`, plus the byte
 * accounting used by their in-memory storages and the credential-header check.
 * @internal
 */

import { DEFAULT_SENSITIVE_HEADERS, hashKey, type Context } from '@advanced-client-fetch/core';

/** Background body copies that take longer than this are dropped (ms). */
const MAX_COPY_MS = 30000;
/** Default total byte budget of `MemoryCacheStorage` / `MemoryDedupeStorage` (50 MiB). */
export const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

const bodySizes = new WeakMap<Response, number>();

export function recordBodySize(response: Response, bytes: number): void {
  bodySizes.set(response, bytes);
}

/** Bytes of a stored body: the buffered size, else `Content-Length`, else 0. */
export function bodySizeOf(response: Response | undefined): number {
  if (!response) return 0;
  const known = bodySizes.get(response);
  if (known !== undefined) return known;
  const declared = Number(response.headers.get('content-length'));
  return Number.isFinite(declared) && declared > 0 ? declared : 0;
}

/**
 * Credential header names for a request: `DEFAULT_SENSITIVE_HEADERS`, the client's
 * `sensitiveHeaders` (`ctx.meta.sensitiveHeaders`) and the plugin's own list.
 */
export function credentialHeaderNames(ctx: Context | undefined, extra?: readonly string[]): string[] {
  const fromClient = Array.isArray(ctx?.meta?.sensitiveHeaders) ? (ctx!.meta.sensitiveHeaders as string[]) : [];
  return [
    ...new Set(
      [...DEFAULT_SENSITIVE_HEADERS, ...fromClient, ...(extra ?? [])]
        .filter((h) => typeof h === 'string' && h)
        .map((h) => h.toLowerCase())
    )
  ];
}

/** Hash (never the clear values) of the given headers present on the request, or '' when none. */
export function hashHeaderValues(request: Request, names: readonly string[]): string {
  const parts: string[] = [];
  for (const name of [...names].sort()) {
    const value = request.headers.get(name);
    if (value !== null) parts.push(`${name}:${value}`);
  }
  return parts.length > 0 ? hashKey(parts.join('\n'), 'fnv') : '';
}

/**
 * Read a copy of the body (a tee branch) up to `maxBytes`; `undefined` when it is larger, when
 * Content-Length already says so, when it takes longer than `MAX_COPY_MS`, or when reading fails.
 * The caller's response is untouched.
 */
export async function bufferForCache(response: Response, maxBytes: number): Promise<Response | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  const copy = response.clone();
  const headers = new Headers(response.headers);
  if (!copy.body) {
    return new Response(null, { status: response.status, statusText: response.statusText, headers });
  }
  const reader = copy.body.getReader();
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
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const stored = new Response(body, { status: response.status, statusText: response.statusText, headers });
  recordBodySize(stored, total);
  return stored;
}

