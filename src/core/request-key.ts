import { hashKey } from "./hash";
import { requestBodyRegistry } from "./request-body";
import type { KeyGeneratorOptions, Request } from "./types";

/**
 * Create a key generator with configurable options
 */
export function createKeyGenerator(options: KeyGeneratorOptions = {}) {
  const {
    includeMethod = true,
    includeBody = false,
    includeHeaders = [],
    includeAllHeaders = false,
    hashAlgorithm = "fnv",
    prefix = "",
    suffix = "",
    includeQuery = true,
    includeFragment = false
  } = options;

  return (request: Request): string => {
    let key = prefix;

    // Add method
    if (includeMethod) {
      key += `${request.method}:`;
    }

    // Parse URL
    const url = new URL(request.url);

    // Add origin and pathname
    key += `${url.origin}${url.pathname}`;

    // Add query parameters
    if (includeQuery && url.search) {
      key += url.search;
    }

    // Add fragment
    if (includeFragment && url.hash) {
      key += url.hash;
    }

    // Add headers
    if (includeAllHeaders || includeHeaders.length > 0) {
      const headersToInclude = includeAllHeaders
        ? Array.from(request.headers.keys())
        : includeHeaders;

      for (const headerName of headersToInclude) {
        const headerValue = request.headers.get(headerName);
        if (headerValue) {
          key += `:${headerName}:${headerValue}`;
        }
      }
    }

    // Add body (if enabled and present)
    if (includeBody && request.body) {
      key += `:body:${getBodyKey(request)}`;
    }

    key += suffix;

    // Hash the key if requested
    return hashKey(key, hashAlgorithm);
  };
}

let uniqueBodyKeyCounter = 0;

/**
 * Compute a key fragment for the body of a request.
 *
 * Uses the original body registered by the client (string, URLSearchParams, binary). When the body
 * cannot be inspected synchronously (streams, FormData, Blob, or requests whose body was not
 * registered) a unique fragment is returned so that such requests are never shared/deduplicated.
 *
 * `"sha256"` when a collision would hand one request the response of another.
 */
export function getBodyKey(request: Request, algorithm: "fnv" | "sha256" = "fnv"): string {
  if (!request.body) return "";
  const body = requestBodyRegistry.get(request);
  if (typeof body === "string") return hashKey(body, algorithm);
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return hashKey(body.toString(), algorithm);
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes =
      body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return `bin:${hashKey(toBinaryString(bytes), algorithm)}`;
  }
  uniqueBodyKeyCounter = (uniqueBodyKeyCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `unique:${Date.now().toString(36)}:${uniqueBodyKeyCounter}`;
}

/** One character per byte */
function toBinaryString(bytes: Uint8Array): string {
  const CHUNK = 8192; // an argument list has a limited length
  let out = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

/**
 * Default key generator for most use cases
 */
export const defaultKeyGenerator: (request: Request) => string = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  hashAlgorithm: "fnv"
});

/**
 * Simple key generator (no hashing)
 */
export const simpleKeyGenerator: (request: Request) => string = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  hashAlgorithm: "none"
});

/**
 * Body-aware key generator (for POST/PUT requests)
 */
export const bodyAwareKeyGenerator: (request: Request) => string = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  includeBody: true,
  hashAlgorithm: "fnv"
});

/**
 * Header-aware key generator (for auth-sensitive requests)
 */
export const headerAwareKeyGenerator = (
  authHeaders: string[] = ["authorization", "x-api-key"]
): ((request: Request) => string) =>
  createKeyGenerator({
    includeMethod: true,
    includeQuery: true,
    includeHeaders: authHeaders,
    hashAlgorithm: "fnv"
  });
