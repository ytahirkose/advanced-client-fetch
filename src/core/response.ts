import { declaredLength } from "./bytes";
import type { Response } from "./types";

/**
 * Get content type from response
 */
export function getContentType(response: Response): string | null {
  const contentType = response.headers.get("content-type");
  return contentType || null;
}

/**
 * Check if response is JSON
 */
export function isJSONResponse(response: Response): boolean {
  const contentType = getContentType(response);
  return contentType?.includes("application/json") ?? false;
}

/**
 * Check if response is text
 */
export function isTextResponse(response: Response): boolean {
  const contentType = getContentType(response);
  return contentType?.startsWith("text/") ?? false;
}

/**
 * How a response without an explicit `responseType` is read; `undefined`: the caller gets the raw
 * `Response` and reads the body itself.
 * @internal
 */
export function detectResponseType(contentType: string | null): "json" | "text" | undefined {
  if (/application\/json|\+json/i.test(contentType ?? "")) return "json";
  return /text\//i.test(contentType ?? "") ? "text" : undefined;
}

/**
 * Get response size
 */
export function getResponseSize(response: Response): number {
  // 1000: rough estimate when the length is not declared
  return declaredLength(response.headers) ?? 1000;
}

/**
 * Wrap a body stream so that `cleanup` runs exactly once when the stream ends, errors or is
 * cancelled by the consumer.
 */
export function attachStreamCleanup(
  stream: ReadableStream<Uint8Array>,
  cleanup: () => void
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      cleanup();
    }
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            finish();
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      }
    },
    { highWaterMark: 0 }
  );
}

/**
 * Return a Response whose body runs `cleanup` once it has been read to the end, errored or been
 * cancelled (used to keep an abort signal linked to a download until the body is finished, then
 * detach its listeners). `url`, `redirected` and `type` of the original response are preserved.
 * Responses without a body (or already consumed) run `cleanup` immediately and are returned as-is.
 */
export function attachResponseCleanup(response: Response, cleanup: () => void): Response {
  if (!response.body || response.bodyUsed) {
    cleanup();
    return response;
  }
  let wrapped: Response;
  try {
    wrapped = new Response(attachStreamCleanup(response.body, cleanup), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  } catch {
    cleanup();
    return response;
  }
  return copyResponseMeta(wrapped, response);
}

/**
 * Copy `url` / `redirected` / `type` from `source` onto a wrapper `Response` built around its body,
 * also onto the wrapper's clones (a plain `clone()` would report `url === ''`). Exported for the
 * bundled plugins; not part of the documented API.
 * @internal
 */
export function copyResponseMeta(wrapped: Response, source: Response): Response {
  for (const key of ["url", "redirected", "type"] as const) {
    try {
      Object.defineProperty(wrapped, key, { value: source[key], configurable: true });
    } catch {
      // ignore
    }
  }
  const clone = wrapped.clone.bind(wrapped);
  try {
    Object.defineProperty(wrapped, "clone", {
      value: () => copyResponseMeta(clone(), source),
      configurable: true,
      writable: true
    });
  } catch {
    // ignore
  }
  return wrapped;
}
