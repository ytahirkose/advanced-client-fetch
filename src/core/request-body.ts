import { declaredLength } from "./bytes";
import type { Headers, Request } from "./types";
import { isPlainObject } from "./utils";

/**
 * Normalize request body.
 * Binary payloads (ArrayBuffer, typed arrays incl. Node Buffer, DataView), Blob, FormData,
 * URLSearchParams and ReadableStream are passed through untouched, Node.js streams become a
 * ReadableStream; plain objects and arrays are
 * JSON-encoded; other primitives are stringified.
 */
export function normalizeBody(body: any, headers: Headers): BodyInit | undefined {
  if (body === null || body === undefined) {
    return undefined;
  }

  if (typeof body === "string" || isPassThroughBody(body)) {
    return body;
  }

  // Node.js streams (fs.createReadStream, ...); stringifying one would send its internal state
  if (isNodeReadable(body)) {
    return nodeReadableToWeb(body);
  }

  // Plain object - stringify as JSON
  if (isPlainObject(body) || Array.isArray(body)) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json; charset=utf-8");
    }
    return JSON.stringify(body);
  }

  // Convert primitives (number, boolean, bigint, ...) to string
  return String(body);
}

function isPassThroughBody(body: any): boolean {
  return (
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    (typeof SharedArrayBuffer !== "undefined" && body instanceof SharedArrayBuffer) ||
    (typeof Blob !== "undefined" && body instanceof Blob) ||
    (typeof FormData !== "undefined" && body instanceof FormData) ||
    (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) ||
    isReadableStream(body)
  );
}

function isNodeReadable(value: any): value is AsyncIterable<Uint8Array | string> {
  return typeof value?.pipe === "function" && typeof value[Symbol.asyncIterator] === "function";
}

/** `ReadableStream.from` is missing in Node.js 18 and in most browsers. */
function nodeReadableToWeb(source: AsyncIterable<Uint8Array | string>): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await iterator.next();
        if (done) controller.close();
        else
          controller.enqueue(typeof value === "string" ? new TextEncoder().encode(value) : value);
      },
      async cancel() {
        await iterator.return?.();
      }
    },
    { highWaterMark: 0 }
  );
}

/**
 * Check whether a value is a WHATWG ReadableStream
 */
export function isReadableStream(value: any): value is ReadableStream {
  return (
    (typeof ReadableStream !== "undefined" && value instanceof ReadableStream) ||
    (value !== null && typeof value === "object" && typeof value.getReader === "function")
  );
}

/**
 * Size in bytes of a raw body value, or `undefined` when it cannot be determined synchronously
 * (streams, FormData).
 */
export function getBodySize(body: unknown): number | undefined {
  if (body === null || body === undefined) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString()).length;
  }
  return undefined;
}

/**
 * Registry of the original (pre-stream) body of requests created by the client.
 * `Request.body` is always a ReadableStream, so key generators and size checks use this to
 * inspect the payload synchronously without consuming it.
 */
export const requestBodyRegistry: WeakMap<object, BodyInit> = new WeakMap<object, BodyInit>();

/**
 * Remember the original body of a request (used by key generators / size checks)
 */
export function registerRequestBody(request: Request, body: BodyInit | undefined | null): void {
  if (body !== undefined && body !== null) {
    requestBodyRegistry.set(request, body);
  }
}

/**
 * Get the original body registered for a request, if known
 */
export function getRegisteredRequestBody(request: Request): BodyInit | undefined {
  return requestBodyRegistry.get(request);
}

/**
 * Clone request (keeps the registered original body when the body is not overridden)
 */
export function cloneRequest(request: Request, overrides: RequestInit = {}): Request {
  const cloned = new Request(request, overrides);
  if (!("body" in overrides)) {
    const body = requestBodyRegistry.get(request);
    if (body !== undefined) requestBodyRegistry.set(cloned, body);
  }
  return cloned;
}

/**
 * Get request size in bytes: Content-Length if present, otherwise the size of the registered
 * original body. Returns 0 when unknown (e.g. streams).
 */
export function getRequestSize(request: Request): number {
  const registeredSize = request.body ? getBodySize(requestBodyRegistry.get(request)) : 0;
  return Math.max(declaredLength(request.headers) ?? 0, registeredSize ?? 0);
}
