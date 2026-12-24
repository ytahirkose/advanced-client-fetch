import { readUpTo } from "../bytes";
import { SecurityError, TimeoutError, ValidationError } from "../errors";
import { createSafeClient } from "../security/safe-client";
import { combineSignalsWithCleanup } from "../signal";
import { setBackgroundTimer } from "../timers";
import type { SafeClientOptions } from "../types";
import { createNodeDnsResolver, probeNodeDns } from "./dns-resolver";
import { toSafeFetchToolError } from "./errors";
import { stripHtmlToText } from "./html-to-text";
import type {
  SafeFetchTool,
  SafeFetchToolCallOptions,
  SafeFetchToolErrorResult,
  SafeFetchToolInput,
  SafeFetchToolOptions,
  SafeFetchToolResult
} from "./types";

function createDecoderForContentType(contentType: string): TextDecoder {
  const match = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType);
  if (match) {
    try {
      return new TextDecoder(match[1]!);
    } catch {
      // Fall back to UTF-8 on unknown charset labels
    }
  }
  return new TextDecoder("utf-8");
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  let end = maxChars;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end--;
    }
  }
  return { text: text.slice(0, end), truncated: true };
}

/**
 * Create an AI-agent-ready `fetch_url` tool powered by `createSafeClient`.
 *
 * Includes per-hop redirect SSRF protection (plus optional `resolveHost` / `allowedHosts` /
 * `blockedHosts`), response byte capping (`maxBytes`), request timeout (`timeoutMs`),
 * safe HTML-to-text extraction (`stripHtml`), and character truncation (`maxChars`).
 */
export function createSafeFetchTool(
  options: SafeFetchToolOptions & { returnErrors: true }
): SafeFetchTool<true>;

export function createSafeFetchTool(
  options?: SafeFetchToolOptions & { returnErrors?: false }
): SafeFetchTool<false>;

export function createSafeFetchTool(options?: SafeFetchToolOptions): SafeFetchTool<boolean>;

export function createSafeFetchTool(options: SafeFetchToolOptions = {}): SafeFetchTool<boolean> {
  const {
    name = "fetch_url",
    description = "Safely fetch a public HTTP/HTTPS URL with SSRF protection, redirect validation, response byte limits, optional HTML-to-text extraction, and character truncation.",
    maxBytes: rawMaxBytes = 2 * 1024 * 1024,
    timeoutMs = 15000,
    maxChars: rawMaxChars = 20000,
    stripHtml = true,
    validateStatus = () => true,
    signal: defaultSignal,
    resolveHost: resolveHostOption,
    allowedDomains,
    blockedDomains,
    allowedContentTypes,
    returnErrors = false,
    ...safeClientOptions
  } = options;
  if (allowedDomains) {
    safeClientOptions.allowedHosts = [...(safeClientOptions.allowedHosts ?? []), ...allowedDomains];
  }
  if (blockedDomains) {
    safeClientOptions.blockedHosts = [...(safeClientOptions.blockedHosts ?? []), ...blockedDomains];
  }
  const contentTypePrefixes = allowedContentTypes
    ?.map((type) => type.trim().toLowerCase())
    .filter(Boolean);

  // `undefined` = automatic: DNS checks when `node:dns` can be imported (decided on first call)
  const explicitResolveHost = resolveHostOption === false ? null : resolveHostOption;

  const maxBytes =
    typeof rawMaxBytes === "number" && Number.isFinite(rawMaxBytes) && rawMaxBytes >= 0
      ? Math.floor(rawMaxBytes)
      : 2 * 1024 * 1024;
  const maxChars =
    typeof rawMaxChars === "number" && Number.isFinite(rawMaxChars) && rawMaxChars >= 0
      ? Math.floor(rawMaxChars)
      : 20000;

  const deadlineMs =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;

  // The deadline is enforced per call below (it must cover the body read, not only the headers).
  const makeClient = (resolveHost: SafeClientOptions["resolveHost"] | undefined) =>
    createSafeClient({
      ...safeClientOptions,
      ...(resolveHost ? { resolveHost } : {}),
      timeout: 0,
      maxResponseSize: maxBytes,
      validateStatus
    });
  let clientPromise: Promise<ReturnType<typeof createSafeClient>> | undefined =
    explicitResolveHost !== undefined
      ? Promise.resolve(makeClient(explicitResolveHost ?? undefined))
      : undefined;
  const getClient = () => {
    clientPromise ??= probeNodeDns().then((available) =>
      makeClient(available ? createNodeDnsResolver() : undefined)
    );
    return clientPromise;
  };

  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Absolute http:// or https:// URL to fetch."
        }
      },
      required: ["url"],
      additionalProperties: false
    } as const,

    async execute(
      input: SafeFetchToolInput,
      callOptions: SafeFetchToolCallOptions = {}
    ): Promise<SafeFetchToolResult | SafeFetchToolErrorResult> {
      if (!returnErrors) return run(input, callOptions);
      try {
        return await run(input, callOptions);
      } catch (error) {
        return toSafeFetchToolError(error, typeof input?.url === "string" ? input.url : "");
      }
    }
  };

  async function run(
    input: SafeFetchToolInput,
    callOptions: SafeFetchToolCallOptions
  ): Promise<SafeFetchToolResult> {
    if (!input || typeof input.url !== "string" || input.url.trim().length === 0) {
      throw new ValidationError("fetch_url requires a non-empty string url", "url", input?.url);
    }

    const deadline = new AbortController();
    const timer =
      deadlineMs > 0
        ? setBackgroundTimer(
            () => deadline.abort(new TimeoutError(deadlineMs, deadline.signal)),
            deadlineMs
          )
        : undefined;
    const combined = combineSignalsWithCleanup(
      deadline.signal,
      defaultSignal,
      callOptions.signal ?? callOptions.abortSignal
    );
    const signal = combined.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new TimeoutError(deadlineMs, signal));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});

    try {
      return await fetchAndExtract(input.url.trim(), signal, aborted);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
      combined.cleanup();
    }
  }

  async function fetchAndExtract(
    url: string,
    signal: AbortSignal,
    aborted: Promise<never>
  ): Promise<SafeFetchToolResult> {
    const client = await Promise.race([getClient(), aborted]);
    const pending = client.get<ReadableStream<Uint8Array> | null>(url, {
      responseType: "stream",
      signal
    });
    // If the deadline wins the race, make sure a late response is released and a late rejection
    // is not reported as unhandled.
    pending.then(
      (late) => {
        if (signal.aborted) late.data?.cancel().catch(() => {});
      },
      () => {}
    );
    const res = await Promise.race([pending, aborted]);

    const contentType = res.headers["content-type"] ?? "";
    if (
      contentTypePrefixes &&
      contentTypePrefixes.length > 0 &&
      !contentTypePrefixes.some((prefix) => contentType.trim().toLowerCase().startsWith(prefix))
    ) {
      res.data?.cancel().catch(() => {});
      const rejected = new SecurityError(
        `Content-Type "${contentType || "(none)"}" is not in allowedContentTypes`,
        "validator",
        res.request.url
      );
      (rejected as any).contentTypeRejected = true;
      throw rejected;
    }
    const bytes = res.data ? await readBytes(res.data, aborted) : new Uint8Array(0);
    if (!bytes) {
      throw new SecurityError(
        `Response size exceeds maximum allowed size of ${maxBytes} bytes`,
        "size",
        res.request.url
      );
    }

    const decoder = createDecoderForContentType(contentType);
    let text = decoder.decode(bytes);

    const lowerContentType = contentType.toLowerCase();
    if (
      stripHtml &&
      (lowerContentType.includes("text/html") || lowerContentType.includes("application/xhtml+xml"))
    ) {
      text = stripHtmlToText(text);
    }

    const truncatedResult = truncateText(text, maxChars);

    return {
      url: res.request.url,
      status: res.status,
      contentType,
      text: truncatedResult.text,
      truncated: truncatedResult.truncated,
      bytesRead: bytes.byteLength
    };
  }

  /** Read the body until the end, the byte limit (`undefined`) or the deadline. */
  async function readBytes(
    body: ReadableStream<Uint8Array>,
    aborted: Promise<never>
  ): Promise<Uint8Array | undefined> {
    const reader = body.getReader();
    const reading = readUpTo(reader, maxBytes);
    reading.catch(() => {});
    try {
      return await Promise.race([reading, aborted]);
    } catch (error) {
      // Not awaited: a stalled source must not block the rejection.
      reader.cancel().catch(() => {});
      throw error;
    }
  }
}
