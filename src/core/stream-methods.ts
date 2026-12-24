/**
 * `client.sse()` and `client.ndjson()`
 */

import { createStatusError } from "./errors";
import { mergeHeaders } from "./headers";
import type { SSEEvent } from "./streaming";
import { parseNDJSONStream, parseSSEStream } from "./streaming";
import type {
  Client,
  ClientResponse,
  NDJSONRequestOptions,
  RequestOptions,
  SSERequestOptions
} from "./types";

type ByteStream = ReadableStream<Uint8Array>;

/**
 * @param request the client's request function
 * @param clientSignal default signal of the client; also stops the parsing of an open stream
 */
export function createStreamMethods(
  request: <T>(options: RequestOptions) => Promise<ClientResponse<T>>,
  clientSignal: AbortSignal | undefined
): Pick<Client, "sse" | "ndjson"> {
  async function open(
    options: RequestOptions,
    accept: string,
    signal: AbortSignal | undefined
  ): Promise<ByteStream | null> {
    const res = await request<ByteStream | null>({
      ...options,
      headers: mergeHeaders({ Accept: accept }, options.headers),
      responseType: "stream",
      ...(signal ? { signal } : {})
    });
    // A custom `validateStatus` may accept any status, but an error page is not an event stream
    if (res.status < 200 || res.status >= 300) {
      await res.data?.cancel().catch(() => {});
      throw createStatusError(
        res.status,
        res.request,
        undefined,
        undefined,
        res.meta?.requestId as string | undefined
      );
    }
    return res.data;
  }

  return {
    async *sse(url: string, options: SSERequestOptions = {}): AsyncGenerator<SSEEvent> {
      const { maxEventBytes, maxEvents, stopOnDone, signal = clientSignal, ...rest } = options;
      const stream = await open({ ...rest, url }, "text/event-stream", signal);
      if (stream) {
        yield* parseSSEStream(stream, { maxEventBytes, maxEvents, stopOnDone, signal });
      }
    },

    async *ndjson<T = unknown>(url: string, options: NDJSONRequestOptions = {}): AsyncGenerator<T> {
      const {
        maxLineBytes,
        maxEvents,
        ignoreInvalidLines,
        signal = clientSignal,
        ...rest
      } = options;
      const stream = await open({ ...rest, url }, "application/x-ndjson", signal);
      if (stream) {
        yield* parseNDJSONStream<T>(stream, {
          maxLineBytes,
          maxEvents,
          ignoreInvalidLines,
          signal
        });
      }
    }
  };
}
