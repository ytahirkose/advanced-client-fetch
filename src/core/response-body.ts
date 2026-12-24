import { declaredLength, limitStream, readUpTo } from "./bytes";
import { AdvancedClientFetchError, BaseError, ValidationError } from "./errors";
import { copyResponseMeta, detectResponseType } from "./response";
import { toAbortError } from "./transport";
import type { ResponseType, StandardSchemaV1 } from "./types";

/**
 * Run a Standard Schema v1 validator and return its output value, or throw a ValidationError
 * describing the issues.
 */
export async function validateWithSchema(
  schema: StandardSchemaV1,
  value: unknown
): Promise<unknown> {
  const standard = schema?.["~standard"];
  if (!standard || typeof standard.validate !== "function") {
    throw new ValidationError(
      "schema must implement the Standard Schema v1 interface (`~standard.validate`)",
      "schema",
      undefined
    );
  }
  const result = await standard.validate(value);
  if (result.issues) {
    const summary = result.issues
      .slice(0, 5)
      .map((issue) => {
        const path = (issue.path ?? [])
          .map((p) =>
            String(typeof p === "object" && p !== null ? (p as { key: PropertyKey }).key : p)
          )
          .join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join("; ");
    throw new ValidationError(
      `Response failed schema validation: ${summary}`,
      "schema",
      result.issues
    );
  }
  return (result as { value: unknown }).value;
}

const tooLarge = (maxBytes: number, size: number, declared = false): ValidationError =>
  new ValidationError(
    `Response size ${declared ? `${size} ` : ""}exceeds maxContentLength of ${maxBytes} bytes`,
    "maxContentLength",
    size
  );

/** Reject a body whose declared length is above the limit without reading it. */
function assertDeclaredLength(response: Response, maxBytes: number): void {
  const declared = declaredLength(response.headers);
  if (declared !== undefined && declared > maxBytes) {
    response.body?.cancel().catch(() => {});
    throw tooLarge(maxBytes, declared, true);
  }
}

/** The same response around another body. */
function withBody(response: Response, body: BodyInit): Response {
  return copyResponseMeta(
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    }),
    response
  );
}

/**
 * Enforce `maxContentLength`. Buffered types are read here; the limit of a stream is enforced while
 * the caller reads it (`Content-Length` may be absent or wrong).
 */
async function limitResponse(
  response: Response,
  maxBytes: number,
  streamed: boolean
): Promise<Response> {
  // HEAD / 204 / 304: Content-Length describes a body that is not sent
  if (response.body === null) return response;
  assertDeclaredLength(response, maxBytes);
  if (!response.body) return response; // fetch implementations without body streams
  if (streamed) {
    return withBody(
      response,
      limitStream(response.body, maxBytes, (total) => tooLarge(maxBytes, total))
    );
  }
  const bytes = await readUpTo(response.body.getReader(), maxBytes);
  if (!bytes) throw tooLarge(maxBytes, maxBytes + 1);
  return withBody(response, bytes);
}

/** Error bodies are for diagnostics: a larger one is not read. */
const MAX_ERROR_BODY_BYTES = 1024 * 1024;

/**
 * Best-effort read of an error response body (JSON when declared, otherwise text).
 * Reads from a clone so `error.response` stays readable.
 */
export async function readErrorBody(response: Response, maxBytes?: number): Promise<unknown> {
  if (!response.body || response.bodyUsed) return undefined;
  const limit = maxBytes !== undefined && maxBytes >= 0 ? maxBytes : MAX_ERROR_BODY_BYTES;
  if ((declaredLength(response.headers) ?? 0) > limit) return undefined;

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.clone().body?.getReader();
    const bytes = reader && (await readUpTo(reader, limit));
    if (!bytes?.byteLength) return undefined;
    const text = new TextDecoder("utf-8").decode(bytes);
    if (response.headers.get("content-type")?.toLowerCase().includes("json")) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }
    return text || undefined;
  } catch {
    reader?.cancel().catch(() => {});
    return undefined;
  } finally {
    reader?.releaseLock();
  }
}

/**
 * Handle response based on response type
 */
export async function handleResponse<T>(
  response: Response,
  request: Request,
  responseType?: ResponseType,
  maxContentLength?: number,
  signal?: AbortSignal
): Promise<T> {
  if (response.status === 204 || response.status === 205 || response.status === 304) {
    return undefined as T;
  }

  if (maxContentLength !== undefined && maxContentLength >= 0) {
    const streamed = responseType === "stream" || responseType === "document";
    response = await limitResponse(response, maxContentLength, streamed);
  }

  try {
    switch (responseType ?? detectResponseType(response.headers.get("content-type"))) {
      case "json": {
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      case "text":
        return (await response.text()) as T;
      case "blob":
        return (await response.blob()) as T;
      case "arrayBuffer":
        return (await response.arrayBuffer()) as T;
      case "stream":
        return response.body as T;
      case "document":
        return response as T;
      default:
        return response as T;
    }
  } catch (error) {
    // Typed errors raised while reading the body (e.g. SecurityError from a size limit) win
    if (error instanceof BaseError) throw error;
    // A timeout / user abort while the body is read is an abort, not a parse failure
    const abortSignal = signal ?? request.signal;
    const name = (error as Error | undefined)?.name;
    if (abortSignal?.aborted || name === "AbortError" || name === "TimeoutError") {
      throw toAbortError(abortSignal, error);
    }
    throw new AdvancedClientFetchError(
      `Failed to parse response: ${(error as Error).message}`,
      response.status,
      request,
      response,
      error
    );
  }
}
