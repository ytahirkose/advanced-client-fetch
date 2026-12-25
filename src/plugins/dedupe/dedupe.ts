import type { Context, HttpMethod, Middleware, Request, Response } from "../../core/index";
import { forbidsReuse, requestDirectives, varyNames } from "../shared/cache-control";
import {
  credentialDigest,
  credentialHeaderNames,
  credentialTuple,
  normalizePluginHeaderNames
} from "../shared/credentials";
import {
  bufferForCache,
  DEFAULT_MAX_ENTRY_BYTES,
  replay,
  storedCredentials
} from "../shared/stored-response";
import { sameVariant, variantOf } from "../shared/variant";
import { abortErrorFrom } from "./caller-body";
import { defaultDedupeKeyGenerator, fetchModeOf, selectingTuple } from "./keys";
import { MemoryDedupeStorage } from "./memory-storage";
import type { DedupePluginOptions } from "./options";
import { OWN_REQUEST, SharedCall } from "./shared-call";

const SAFE_METHODS: HttpMethod[] = ["GET", "HEAD", "OPTIONS"];

/** Response types that are consumed incrementally and must never be shared or buffered. */
const STREAMING_ACCEPT = /text\/event-stream|application\/(?:x-)?ndjson|application\/jsonl/i;

function isStreamingRequest(ctx: { req: Request; meta?: Record<string, any> }): boolean {
  if (ctx.meta?.responseType === "stream") return true;
  const accept = ctx.req.headers.get("accept");
  return !!accept && STREAMING_ACCEPT.test(accept);
}

/**
 * Create deduplication middleware: identical concurrent requests share one network call and every
 * caller gets its own copy of the response. `Range` and conditional headers are part of the key.
 * For GET/HEAD/OPTIONS a response with `Set-Cookie` is not shared: the first waiting caller
 * receives it and the others send their own (not deduplicated) request. So do callers whose
 * values of the headers named in the response's `Vary` differ from the first caller's. Unsafe
 * methods (`dedupeWithBody()`, custom `methods`) are never sent more than once, so their response is
 * shared whatever its headers.
 */
export function dedupe(options: DedupePluginOptions = {}): Middleware {
  const {
    maxAge = 0,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    maxTotalBytes,
    sensitiveHeaders,
    maxPending = 100,
    methods = SAFE_METHODS,
    keyGenerator = defaultDedupeKeyGenerator,
    onDedupe,
    storage = new MemoryDedupeStorage(maxAge > 0 ? maxAge : undefined, undefined, maxTotalBytes),
    enabled = true
  } = options;

  if (!enabled) {
    return async (_ctx, next) => next();
  }

  const pluginSensitiveHeaders = normalizePluginHeaderNames(
    sensitiveHeaders,
    "dedupe.sensitiveHeaders"
  );
  const eligibleMethods = new Set(methods.map((m) => m.toUpperCase()));
  const pendingRequests = new Map<string, SharedCall>();
  const updatePending = () => storage.setPendingCount?.(pendingRequests.size);
  /** A new identical request must not join a call that has ended or is being aborted. */
  const forget = (key: string, call: SharedCall) => {
    if (pendingRequests.get(key) !== call) return;
    pendingRequests.delete(key);
    updatePending();
  };
  const maxStoredBytes =
    Number.isFinite(maxEntryBytes) && maxEntryBytes >= 0 ? maxEntryBytes : DEFAULT_MAX_ENTRY_BYTES;

  return async (ctx, next) => {
    const method = (ctx.req.method || "GET").toUpperCase();
    if (!eligibleMethods.has(method) || isStreamingRequest(ctx)) {
      return next();
    }

    // Credential separation on top of any key generator: a keyed digest of the credential
    // headers (defaults + client + plugin `sensitiveHeaders`) in the key, and the exact headers
    // compared before joining or reusing an entry, so requests of different users are never
    // merged, even if two keys collided
    const credentials = credentialTuple(
      ctx.req,
      credentialHeaderNames(ctx, pluginSensitiveHeaders)
    );
    const selecting = selectingTuple(ctx.req.headers);
    const mode = fetchModeOf(ctx.req);
    const key = `${method}|${await keyGenerator(ctx.req)}${credentials ? `|cred:${credentialDigest(credentials)}` : ""}${selecting ? `|sel:${selecting}` : ""}${mode ? `|mode:${mode}` : ""}`;
    const isSafe = SAFE_METHODS.includes(method as HttpMethod);
    const directives = requestDirectives(ctx.req);
    // A `no-cache` / `no-store` / `cache: false` request must not join a call that an inner cache
    // may answer
    const pendingKey = directives.noCache || ctx.meta?.cache === false ? `${key}|no-cache` : key;
    const canUseCompletedCache = maxAge > 0 && isSafe && !selecting && !directives.noStore;

    if (canUseCompletedCache && !directives.noCache) {
      // An unavailable storage is a miss, not a failed request
      const cachedEntry = await Promise.resolve()
        .then(() => storage.get(key))
        .catch(() => undefined);
      const names = cachedEntry ? varyNames(cachedEntry.response) : [];
      if (
        cachedEntry &&
        Date.now() - cachedEntry.timestamp < maxAge &&
        (storedCredentials(cachedEntry.response) ?? credentials) === credentials &&
        (names.length === 0 || cachedEntry.variant === variantOf(names, ctx.req.headers))
      ) {
        onDedupe?.(key);
        storage.recordHit?.();
        const hit = replay(cachedEntry.response);
        ctx.res = hit;
        ctx.response = hit;
        return;
      }
    }

    const callerSignal = ctx.signal;
    if (callerSignal?.aborted) {
      // Never start (or join) a network call for a caller that has already given up
      throw abortErrorFrom(callerSignal);
    }
    const existing = pendingRequests.get(pendingKey);
    if (existing && existing.credentials !== credentials) {
      // Same key, different credentials (a collision): never join, never take over the entry
      return next();
    }

    let answer: Promise<Response | typeof OWN_REQUEST>;
    if (existing) {
      onDedupe?.(key);
      storage.recordHit?.();
      answer = existing.join(callerSignal, ctx.req.headers);
    } else {
      if (pendingRequests.size >= maxPending) {
        const oldestKey = pendingRequests.keys().next().value;
        if (oldestKey !== undefined) pendingRequests.delete(oldestKey);
      }
      const call: SharedCall = new SharedCall(credentials, ctx.req.headers, () =>
        forget(pendingKey, call)
      );
      answer = call.join(callerSignal, call.headers);
      pendingRequests.set(pendingKey, call);
      updatePending();
      send(ctx, next, call)
        .finally(() => forget(pendingKey, call))
        .then(
          (res) => {
            if (canUseCompletedCache) keep(key, res, call);
            call.settle(res, (callers) => (isSafe ? eligibleCallers(res, callers, call) : callers));
          },
          (error) => call.fail(error)
        );
    }

    const res = await answer;
    // Its own request goes straight to the next middleware (never deduplicated again)
    if (res === OWN_REQUEST) return next();
    ctx.res = res;
    ctx.response = res;
  };

  /** Store a complete, bounded copy once its body has arrived, for `maxAge`. */
  function keep(key: string, res: Response, call: SharedCall): void {
    if (!res.ok || res.status === 206 || forbidsReuse(res)) return;
    // (an unread tee branch would buffer without limit and replay a body that timed out or was
    // aborted to later callers)
    bufferForCache(res, maxStoredBytes, call.credentials)
      .then(async (copy) => {
        if (!copy) return;
        const names = varyNames(copy);
        const variant = names.length > 0 ? { variant: variantOf(names, call.headers) } : {};
        await storage.set(key, { response: copy, timestamp: Date.now(), ...variant });
      })
      .catch(() => {});
  }
}

/**
 * The network call runs on a forked context with the shared signal, so one caller's abort or
 * timeout neither cancels the response other callers wait for nor lets the still-running call write
 * into a context its caller has already left (e.g. to retry).
 */
async function send(
  ctx: Context,
  next: (ctx?: Context) => Promise<void>,
  call: SharedCall
): Promise<Response> {
  const shared: Context = { ...ctx, signal: call.signal, res: undefined, response: undefined };
  await next(shared);
  const res = shared.res ?? shared.response;
  if (!res) throw new Error("No response received");
  return res;
}

/**
 * For safe methods the response only goes to callers it was meant for: the ones whose headers named
 * in `Vary` equal the leader's, and only one of them (the first still waiting, normally the leader)
 * when it sets cookies. (Browsers never expose Set-Cookie.)
 */
function eligibleCallers<T extends { headers: Headers }>(
  res: Response,
  callers: T[],
  call: SharedCall
): T[] {
  const names = varyNames(res);
  const sameVariants =
    names.length > 0
      ? callers.filter((caller) => sameVariant(names, caller.headers, call.headers))
      : callers;
  return res.headers?.has?.("set-cookie") ? sameVariants.slice(0, 1) : sameVariants;
}
