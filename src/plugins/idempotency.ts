/**
 * Idempotency-Key plugin for Advanced Client Fetch
 */

import type { HttpMethod, Middleware } from "../core/index";
import { cloneRequest } from "../core/index";

/** 128-bit random key (crypto.randomUUID when available). */
function randomKey(): string {
  const webCrypto = (globalThis as any).crypto;
  if (typeof webCrypto?.randomUUID === "function") return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof webCrypto?.getRandomValues === "function") webCrypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface IdempotencyKeyOptions {
  /** Header name (default: 'Idempotency-Key', IETF draft-ietf-httpapi-idempotency-key-header) */
  header?: string;
  /** Methods that get a key (default: POST, PATCH) */
  methods?: HttpMethod[];
  /** Key generator (default: `crypto.randomUUID()`) */
  generate?: () => string;
}

/**
 * Add an `Idempotency-Key` header to non-idempotent requests, once per logical request: retries of
 * the same call reuse the same key (it is kept on `ctx.meta.idempotencyKey`), wherever the plugin
 * sits relative to `retry()`, so
 * APIs such as Stripe can safely de-duplicate replayed POSTs. A key set by the caller is kept.
 */
export function idempotencyKey(options: IdempotencyKeyOptions = {}): Middleware {
  const header = options.header ?? "Idempotency-Key";
  const methods = new Set((options.methods ?? ["POST", "PATCH"]).map((m) => m.toUpperCase()));
  const generate = options.generate ?? randomKey;
  return async (ctx, next) => {
    if (methods.has(ctx.req.method.toUpperCase()) && !ctx.req.headers.has(header)) {
      const headers = new Headers(ctx.req.headers);
      // Remember the key on ctx.meta (shared by every attempt of one call), so the key is stable
      // even when this plugin runs inside retry(), e.g. as a caller plugin of a preset.
      const meta = ctx.meta as Record<string, unknown>;
      const key = typeof meta.idempotencyKey === "string" ? meta.idempotencyKey : generate();
      meta.idempotencyKey = key;
      headers.set(header, key);
      const updated = cloneRequest(ctx.req, { headers });
      ctx.req = updated;
      ctx.request = updated;
    }
    await next();
  };
}
