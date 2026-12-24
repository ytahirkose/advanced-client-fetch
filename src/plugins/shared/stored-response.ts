import { declaredLength, readUpTo } from "../../core/bytes";
import { copyResponseMeta } from "../../core/index";
import { setBackgroundTimer } from "../../core/timers";

/** Background body copies that take longer than this are dropped (ms). */
const MAX_COPY_MS = 30000;

/** Default `maxEntryBytes`: the largest body that is stored (5 MiB). */
export const DEFAULT_MAX_ENTRY_BYTES: number = 5 * 1024 * 1024;

/** Default total byte budget of `MemoryCacheStorage` / `MemoryDedupeStorage` (50 MiB). */
export const DEFAULT_MAX_TOTAL_BYTES: number = 50 * 1024 * 1024;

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
  copyResponseMeta(response, {
    url: record.url,
    redirected: record.redirected,
    type: record.type
  } as Response);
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
async function readBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | undefined> {
  const reader = stream.getReader();
  let timedOut = false;
  const timer = setBackgroundTimer(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, MAX_COPY_MS);
  try {
    const bytes = await readUpTo(reader, maxBytes);
    // the cancelled read ends like a complete one
    return timedOut ? undefined : bytes;
  } catch {
    reader.cancel().catch(() => {});
    return undefined;
  } finally {
    clearTimeout(timer);
  }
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
    url: typeof source.url === "string" ? source.url : "",
    redirected: source.redirected === true,
    type: typeof source.type === "string" ? source.type : "default",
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
  credentials = ""
): Promise<Response | undefined> {
  if ((declaredLength(response.headers) ?? 0) > maxBytes) return undefined;
  const copy = response.clone();
  return store(response, copy.body, maxBytes, credentials);
}

/**
 * The stored form of a response given to a storage's `set()`: as is when this module produced
 * it, otherwise its body is read now (consumed, measured, at most `maxBytes`) so that the byte
 * budget counts what is really held. `undefined` when larger or unreadable.
 */
export async function toStored(
  response: Response,
  maxBytes: number
): Promise<Response | undefined> {
  if (records.has(response)) return response;
  if (response.bodyUsed) return undefined;
  return store(response, response.body, maxBytes, "");
}
