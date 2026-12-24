/**
 * Utility functions for Advanced Client Fetch
 */

import type { KeyGeneratorOptions } from "./types";

export type { KeyGeneratorOptions };

/**
 * Check if value is a plain object
 */
export function isPlainObject(value: any): value is Record<string, any> {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
}

/**
 * Check if value is a URL
 */
export function isURL(value: any): value is URL {
  return value instanceof URL;
}

/**
 * Check if HTTP method is idempotent
 */
export function isIdempotentMethod(method: string): boolean {
  const idempotentMethods = ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"];
  return idempotentMethods.includes(method.toUpperCase());
}

/**
 * Generate a request ID for correlation/logging (NOT a secret).
 *
 * Uses Web Crypto when the runtime exposes it as a global and falls back to `Math.random()` otherwise
 * (Node.js 18 has no global `crypto` unless started with `--experimental-global-webcrypto`).
 */
export function generateRequestId(): string {
  const timestamp = performance.now().toString(36);
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } })
    .crypto;
  let random: Uint8Array;
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    random = webCrypto.getRandomValues(new Uint8Array(4));
  } else {
    random = new Uint8Array(4);
    for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256);
  }
  const randomStr = Array.from(random, (byte) => byte.toString(36)).join("");
  return `req_${timestamp}_${randomStr}`;
}

const UNSAFE_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Deep merge objects (own enumerable keys only; blocks prototype pollution keys)
 */
export function deepMerge<T extends Record<string, any>>(target: T, ...sources: Partial<T>[]): T {
  const result = { ...target };

  for (const source of sources) {
    if (!source) continue;

    for (const key of Object.keys(source)) {
      if (UNSAFE_MERGE_KEYS.has(key)) continue;
      const sourceVal = source[key];
      if (sourceVal !== undefined) {
        if (isPlainObject(sourceVal) && isPlainObject(result[key])) {
          (result as Record<string, any>)[key] = deepMerge(result[key], sourceVal as any);
        } else {
          (result as Record<string, any>)[key] = sourceVal as any;
        }
      }
    }
  }

  return result;
}

/**
 * Safe JSON parse
 */
export function safeJSONParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
