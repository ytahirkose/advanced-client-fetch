/**
 * AI Agent utilities: Node DNS resolver hook (dynamic import, browser/Edge-safe)
 * and SSRF-hardened `fetch_url` tool factory.
 */

import type { SafeClientOptions } from './types';
import { createSafeClient } from './security';
import { SecurityError, ValidationError, TimeoutError, isTimeoutError } from './errors';
import { combineSignalsWithCleanup } from './signal';

export interface NodeDnsResolverOptions {
  /** Cache TTL in milliseconds (default: 0 = disabled, always resolves fresh to avoid stale DNS) */
  ttlMs?: number;
  /** Maximum cached hostnames when `ttlMs > 0` (default: 1000) */
  maxEntries?: number;
}

export interface SafeFetchToolOptions
  extends Omit<SafeClientOptions, 'maxResponseSize' | 'timeout' | 'resolveHost'> {
  /**
   * Resolve hostnames before every request and redirect hop; every resolved address must be
   * public. Default: {@link createNodeDnsResolver}() (one uncached lookup per request and redirect
   * hop) whenever `node:dns/promises` can be imported (Node.js, Bun, Deno), so names such as
   * `localtest.me` that resolve to loopback are blocked. Where it cannot (browsers, Edge,
   * Cloudflare Workers even with `nodejs_compat`) only IP-literal hosts are checked, as before 1.9.
   * Pass `false` to disable the DNS check. Where DNS is importable but resolution fails (e.g. only
   * an HTTP proxy can resolve names), requests fail closed: pass `resolveHost: false` there.
   *
   * The check happens before fetch performs its own lookup; for connect-time (DNS-rebinding-safe)
   * protection on Node.js also pass `fetchOptions: { dispatcher }` built with `createSafeLookup()`.
   */
  resolveHost?: SafeClientOptions['resolveHost'] | false;
  /** Tool name exposed to the agent runtime (default: 'fetch_url') */
  name?: string;
  /** Tool description exposed to the agent runtime */
  description?: string;
  /** Maximum response body size in bytes (default: 2 * 1024 * 1024 / 2 MiB) */
  maxBytes?: number;
  /** Deadline in milliseconds for the whole call: connection, headers and body (default: 15000) */
  timeoutMs?: number;
  /** Maximum returned character count after HTML stripping (default: 20000) */
  maxChars?: number;
  /** Strip HTML tags/scripts/styles/comments to clean text for HTML responses (default: true) */
  stripHtml?: boolean;
  /** Alias of `allowedHosts`: only these hosts (and their subdomains) may be fetched */
  allowedDomains?: string[];
  /** Alias of `blockedHosts`: these hosts (and their subdomains) are never fetched */
  blockedDomains?: string[];
  /**
   * Only accept responses whose `Content-Type` starts with one of these (case-insensitive), e.g.
   * `['text/', 'application/json']`. Other responses are cancelled before their body is read and
   * fail with code `unsupported_content_type`. Default: every content type.
   */
  allowedContentTypes?: string[];
  /**
   * Return failures as data instead of throwing: `{ error: { code, message }, url }`, the shape
   * agent runtimes can pass straight back to the model (like Anthropic's server-side web fetch
   * tool). Messages never contain resolved IP addresses. Default: `false` (throw).
   */
  returnErrors?: boolean;
}

/** Machine-readable failure code of {@link SafeFetchToolErrorResult}. */
export type SafeFetchToolErrorCode =
  | 'invalid_input'
  | 'url_not_allowed'
  | 'too_large'
  | 'unsupported_content_type'
  | 'timeout'
  | 'aborted'
  | 'fetch_failed';

/** Result returned instead of an exception when `returnErrors: true`. */
export interface SafeFetchToolErrorResult {
  url: string;
  error: { code: SafeFetchToolErrorCode; message: string };
}

export interface SafeFetchToolInput {
  url: string;
}

/**
 * Per-call options for {@link SafeFetchTool.execute}. Both spellings are accepted so the tool can be
 * passed straight to runtimes that hand an `abortSignal` (e.g. the Vercel AI SDK) or a `signal`.
 */
export interface SafeFetchToolCallOptions {
  /** Abort this call */
  signal?: AbortSignal;
  /** Alias of `signal` (Vercel AI SDK naming) */
  abortSignal?: AbortSignal;
}

export interface SafeFetchToolResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
  bytesRead: number;
}

/**
 * The tool returned by {@link createSafeFetchTool}. `ReturnErrors` is `true` when created with
 * `returnErrors: true` (then `execute` may resolve to a {@link SafeFetchToolErrorResult}).
 */
export interface SafeFetchTool<ReturnErrors extends boolean = false> {
  name: string;
  description: string;
  inputSchema: {
    readonly type: 'object';
    readonly properties: {
      readonly url: {
        readonly type: 'string';
        readonly description: string;
      };
    };
    readonly required: readonly ['url'];
    readonly additionalProperties: false;
  };
  /**
   * Fetch `input.url`. Rejects with `SecurityError` (blocked URL/redirect, size limit),
   * `TimeoutError`-flavoured abort errors (`timeoutMs` covers headers AND body), `ValidationError`
   * (bad input) or `NetworkError`. Non-2xx statuses resolve normally with their `status`.
   */
  execute(
    input: SafeFetchToolInput,
    callOptions?: SafeFetchToolCallOptions
  ): Promise<ReturnErrors extends false ? SafeFetchToolResult : SafeFetchToolResult | SafeFetchToolErrorResult>;
}

/** Narrow a fetch tool result to the `returnErrors` failure shape. */
export function isSafeFetchToolError(value: unknown): value is SafeFetchToolErrorResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as any).error === 'object' &&
    (value as any).error !== null &&
    typeof (value as any).error.code === 'string'
  );
}

// Bounded (no nested unbounded quantifiers) so it stays linear on hostile messages
const IP_LIKE = /\[?(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?:\.\d{1,3}){0,3})\]?/gi;

/** Map any error to a stable code + a message without resolved addresses (no DNS oracle). */
export function toSafeFetchToolError(error: unknown, url: string): SafeFetchToolErrorResult {
  const err = error as any;
  let code: SafeFetchToolErrorCode = 'fetch_failed';
  if (err?.name === 'ValidationError') code = 'invalid_input';
  else if (err?.name === 'SecurityError') {
    code = err.type === 'size' ? 'too_large' : err.contentTypeRejected ? 'unsupported_content_type' : 'url_not_allowed';
  } else if (isTimeoutError(err) || err?.name === 'TimeoutError') code = 'timeout';
  else if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.name === 'AdvancedClientFetchAbortError') {
    code = 'aborted';
  }
  const messages: Record<SafeFetchToolErrorCode, string> = {
    invalid_input: 'The url must be a non-empty absolute http(s) URL.',
    url_not_allowed: 'This URL is not allowed (private, local or blocked address, or an unsafe redirect).',
    too_large: 'The response is larger than the allowed size.',
    unsupported_content_type: 'The response content type is not allowed.',
    timeout: 'The request timed out.',
    aborted: 'The request was cancelled.',
    fetch_failed: 'The URL could not be fetched.'
  };
  const detail =
    code === 'fetch_failed' && typeof err?.message === 'string'
      ? err.message.slice(0, 400).replace(IP_LIKE, '[address]').slice(0, 300)
      : '';
  return {
    url,
    error: { code, message: code === 'fetch_failed' && detail ? `${messages[code]} ${detail}` : messages[code] }
  };
}

interface DnsCacheEntry {
  addresses: string[];
  expiresAt: number;
}

/**
 * Create a Node.js DNS resolver compatible with `SecurityOptions.resolveHost`.
 *
 * Dynamically imports `node:dns/promises` on first invocation so importing this module
 * never breaks browser, Cloudflare Workers, Deno, or Bun bundles.
 *
 * Calls `lookup(hostname, { all: true, verbatim: true })` and returns every resolved IP address.
 */
export function createNodeDnsResolver(
  options: NodeDnsResolverOptions = {}
): (hostname: string) => Promise<string[]> {
  const ttlMs =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : 0;
  const maxEntries =
    typeof options.maxEntries === 'number' &&
    Number.isFinite(options.maxEntries) &&
    options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : 1000;

  const cache = ttlMs > 0 ? new Map<string, DnsCacheEntry>() : undefined;
  let dnsPromise:
    | Promise<{
        lookup: (
          hostname: string,
          opts: { all: true; verbatim: true }
        ) => Promise<Array<{ address: string }>>;
      }>
    | undefined;

  const loadDns = () => {
    if (!dnsPromise) {
      dnsPromise = (import('node:dns/promises') as Promise<{
        lookup: (
          hostname: string,
          opts: { all: true; verbatim: true }
        ) => Promise<Array<{ address: string }>>;
      }>).catch((err) => {
        dnsPromise = undefined;
        throw err;
      });
    }
    return dnsPromise!;
  };

  return async (hostname: string): Promise<string[]> => {
    const trimmed = hostname.trim();
    const unbracketed =
      trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
    const key = unbracketed.replace(/\.+$/, '').toLowerCase();

    if (cache) {
      const now = Date.now();
      const hit = cache.get(key);
      if (hit && hit.expiresAt > now) {
        // Refresh insertion order for LRU eviction
        cache.delete(key);
        cache.set(key, hit);
        return [...hit.addresses];
      }
      if (hit) {
        cache.delete(key);
      }
    }

    const dns = await loadDns();
    const results = await dns.lookup(key, { all: true, verbatim: true });
    const addresses = results.map((entry) => entry.address);

    if (cache) {
      const now = Date.now();
      if (cache.size >= maxEntries) {
        for (const [entryKey, entry] of cache.entries()) {
          if (entry.expiresAt <= now) {
            cache.delete(entryKey);
          }
        }
        while (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      cache.set(key, { addresses: [...addresses], expiresAt: now + ttlMs });
    }

    return addresses;
  };
}

/** True on runtimes that provide `node:dns/promises` (Node.js, Bun, Deno's Node compatibility). */
function hasNodeDns(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (typeof proc?.versions?.node !== 'string') return false;
  // Cloudflare Workers (nodejs_compat) expose process.versions.node without a usable DNS lookup
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  if (nav?.userAgent === 'Cloudflare-Workers') return false;
  // workerd global (also present when the user agent is customised)
  return typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== 'function';
}

let nodeDnsProbe: Promise<boolean> | undefined;
/** Whether `node:dns/promises` can actually be imported here (checked once per process). */
function probeNodeDns(): Promise<boolean> {
  if (!hasNodeDns()) return Promise.resolve(false);
  nodeDnsProbe ??= (import('node:dns/promises') as Promise<any>).then(
    (mod) => typeof (mod?.lookup ?? mod?.default?.lookup) === 'function',
    () => false
  );
  return nodeDnsProbe;
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d'
};

const SKIP_CONTENT_TAGS = new Set(['script', 'style', 'noscript']);
const BLOCK_TAGS = new Set([
  'br',
  'p',
  'div',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'header',
  'footer',
  'nav',
  'main',
  'blockquote',
  'pre',
  'hr',
  'ul',
  'ol',
  'table',
  'thead',
  'tbody',
  'td',
  'th'
]);

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#')) {
      const cp = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
      if (!Number.isInteger(cp) || cp < 0) return match;
      // As in HTML: NUL, surrogates and out-of-range code points become U+FFFD.
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(cp);
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
      ? NAMED_HTML_ENTITIES[lower]
      : match;
  });
}

function findTagEnd(html: string, start: number): number {
  const len = html.length;
  let quote = 0;
  // Last non-whitespace character outside quotes: a quote only opens an attribute value right
  // after `=` (so `alt=Don't` does not swallow the rest of the document, as in browsers).
  let prev = 0;
  for (let i = start; i < len; i++) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
        prev = ch;
      }
    } else if ((ch === 34 || ch === 39) && prev === 61 /* = */) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    } else if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 12) {
      prev = ch;
    }
  }
  return -1;
}

/** One sticky-free, case-insensitive matcher per raw-text tag (`</script`, `</style`, ...). */
const CLOSING_RAW_TAG: Record<string, RegExp> = {
  script: /<\/script(?=[\s/>])/gi,
  style: /<\/style(?=[\s/>])/gi,
  noscript: /<\/noscript(?=[\s/>])/gi
};

function findClosingRawTag(html: string, from: number, tagName: string): number {
  // Linear: a case-insensitive search from `from` (the whole document is never lowercased again
  // for every raw-text tag, which made many `<script>` tags quadratic).
  const re = CLOSING_RAW_TAG[tagName];
  if (!re) return html.length;
  re.lastIndex = from;
  const match = re.exec(html);
  if (!match) return html.length;
  const end = html.indexOf('>', match.index + match[0].length);
  return end === -1 ? html.length : end + 1;
}

/**
 * Linear-time HTML-to-plain-text converter.
 * Strips `<script>`, `<style>`, `<noscript>`, HTML comments, and tags, decodes common
 * HTML entities in a single pass, and collapses redundant whitespace.
 */
export function stripHtmlToText(html: string): string {
  const out: string[] = [];
  const len = html.length;
  let i = 0;
  let textStart = 0;

  while (i < len) {
    if (html.charCodeAt(i) !== 60 /* < */) {
      i++;
      continue;
    }

    // HTML comment <!-- ... -->
    if (html.startsWith('<!--', i)) {
      if (i > textStart) out.push(html.slice(textStart, i));
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      textStart = i;
      continue;
    }

    const next = i + 1 < len ? html.charAt(i + 1) : '';
    if (!/[a-zA-Z!?/]/.test(next)) {
      i++;
      continue;
    }

    if (i > textStart) out.push(html.slice(textStart, i));

    const tagEnd = findTagEnd(html, i + 1);
    if (tagEnd === -1) {
      // Unclosed tag/declaration: drop remainder safely
      i = len;
      textStart = len;
      break;
    }

    const rawTag = html.slice(i + 1, tagEnd);
    const trimmed = rawTag.trim();
    const isClosing = trimmed.startsWith('/');
    const nameMatch = /^\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(trimmed);
    const tagName = nameMatch ? nameMatch[1].toLowerCase() : '';
    const isSelfClosing = rawTag.trimEnd().endsWith('/');

    if (!isClosing && SKIP_CONTENT_TAGS.has(tagName)) {
      i = isSelfClosing ? tagEnd + 1 : findClosingRawTag(html, tagEnd + 1, tagName);
      out.push(' ');
      textStart = i;
      continue;
    }

    if (BLOCK_TAGS.has(tagName)) {
      out.push('\n');
    }

    i = tagEnd + 1;
    textStart = i;
  }

  if (textStart < len) {
    out.push(html.slice(textStart));
  }

  const decoded = decodeHtmlEntities(out.join(''));
  return decoded
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function createDecoderForContentType(contentType: string): TextDecoder {
  const match = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType);
  if (match) {
    try {
      return new TextDecoder(match[1]);
    } catch {
      // Fall back to UTF-8 on unknown charset labels
    }
  }
  return new TextDecoder('utf-8');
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
export function createSafeFetchTool(options: SafeFetchToolOptions & { returnErrors: true }): SafeFetchTool<true>;
export function createSafeFetchTool(options?: SafeFetchToolOptions & { returnErrors?: false }): SafeFetchTool<false>;
export function createSafeFetchTool(options?: SafeFetchToolOptions): SafeFetchTool<boolean>;
export function createSafeFetchTool(options: SafeFetchToolOptions = {}): SafeFetchTool<boolean> {
  const {
    name = 'fetch_url',
    description = 'Safely fetch a public HTTP/HTTPS URL with SSRF protection, redirect validation, response byte limits, optional HTML-to-text extraction, and character truncation.',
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
  const contentTypePrefixes = allowedContentTypes?.map((type) => type.trim().toLowerCase()).filter(Boolean);

  // `undefined` = automatic: DNS checks when `node:dns` can be imported (decided on first call)
  const explicitResolveHost = resolveHostOption === false ? null : resolveHostOption;

  const maxBytes =
    typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes) && rawMaxBytes >= 0
      ? Math.floor(rawMaxBytes)
      : 2 * 1024 * 1024;
  const maxChars =
    typeof rawMaxChars === 'number' && Number.isFinite(rawMaxChars) && rawMaxChars >= 0
      ? Math.floor(rawMaxChars)
      : 20000;

  const deadlineMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;

  // The deadline is enforced per call below (it must cover the body read, not only the headers).
  const makeClient = (resolveHost: SafeClientOptions['resolveHost'] | undefined) =>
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
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http:// or https:// URL to fetch.'
        }
      },
      required: ['url'],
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
        return toSafeFetchToolError(error, typeof input?.url === 'string' ? input.url : '');
      }
    }
  };

  async function run(
    input: SafeFetchToolInput,
    callOptions: SafeFetchToolCallOptions
  ): Promise<SafeFetchToolResult> {
      if (!input || typeof input.url !== 'string' || input.url.trim().length === 0) {
        throw new ValidationError('fetch_url requires a non-empty string url', 'url', input?.url);
      }

      const deadline = new AbortController();
      const timer =
        deadlineMs > 0
          ? setTimeout(() => deadline.abort(new TimeoutError(deadlineMs, deadline.signal)), deadlineMs)
          : undefined;
      if (timer && typeof (timer as any).unref === 'function') (timer as any).unref();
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
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      aborted.catch(() => {});

      try {
        return await fetchAndExtract(input.url.trim(), signal, aborted);
      } finally {
        if (timer) clearTimeout(timer);
        if (onAbort) signal.removeEventListener('abort', onAbort);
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
        responseType: 'stream',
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

      const contentType = res.headers['content-type'] ?? '';
      if (
        contentTypePrefixes &&
        contentTypePrefixes.length > 0 &&
        !contentTypePrefixes.some((prefix) => contentType.trim().toLowerCase().startsWith(prefix))
      ) {
        res.data?.cancel().catch(() => {});
        const rejected = new SecurityError(
          `Content-Type "${contentType || '(none)'}" is not in allowedContentTypes`,
          'validator',
          res.request.url
        );
        (rejected as any).contentTypeRejected = true;
        throw rejected;
      }
      let bytesRead = 0;
      const chunks: Uint8Array[] = [];

      if (res.data) {
        const reader = res.data.getReader();
        let doneReading = false;
        try {
          for (;;) {
            const read = reader.read();
            read.catch(() => {});
            const { done, value } = await Promise.race([read, aborted]);
            if (done) {
              doneReading = true;
              break;
            }
            if (!value || value.byteLength === 0) continue;
            bytesRead += value.byteLength;
            if (bytesRead > maxBytes) {
              await reader.cancel().catch(() => {});
              throw new SecurityError(
                `Response size exceeds maximum allowed size of ${maxBytes} bytes`,
                'size',
                res.request.url
              );
            }
            chunks.push(value);
          }
        } finally {
          if (!doneReading) {
            // Not awaited: a stalled source must not block the rejection.
            reader.cancel().catch(() => {});
          }
          try {
            reader.releaseLock();
          } catch {
            // already released
          }
        }
      }

      const buffer = new Uint8Array(bytesRead);
      let offset = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const decoder = createDecoderForContentType(contentType);
      let text = decoder.decode(buffer);

      const lowerContentType = contentType.toLowerCase();
      if (
        stripHtml &&
        (lowerContentType.includes('text/html') || lowerContentType.includes('application/xhtml+xml'))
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
        bytesRead
      };
  }
}

/** Any tool shaped like `{ name, description, inputSchema }` (MCP tool definition shape) */
export interface ToolDefinitionLike {
  name: string;
  description: string;
  inputSchema: object;
}

/** Tool definition in the Anthropic Messages API shape (`tools: [...]`) */
export interface AnthropicToolDefinition {
  name: string;
  description: string;
  input_schema: object;
}

/** Tool definition in the OpenAI Chat Completions `tools: [...]` shape */
export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: object;
    strict?: boolean;
  };
}

/**
 * Convert a tool (e.g. from {@link createSafeFetchTool}) to the Anthropic Messages API `tools`
 * entry shape. The MCP tool shape (`{ name, description, inputSchema }`) is the tool itself.
 *
 * @example
 * ```ts
 * const fetchUrl = createSafeFetchTool();
 * await anthropic.messages.create({ model, max_tokens: 1024, messages, tools: [toAnthropicTool(fetchUrl)] });
 * // on a tool_use block: const result = await fetchUrl.execute(block.input);
 * ```
 */
export function toAnthropicTool(tool: ToolDefinitionLike): AnthropicToolDefinition {
  return { name: tool.name, description: tool.description, input_schema: tool.inputSchema };
}

/**
 * Convert a tool (e.g. from {@link createSafeFetchTool}) to the OpenAI Chat Completions `tools`
 * entry shape (`{ type: 'function', function: { name, description, parameters } }`).
 * Pass `strict: true` only when the schema satisfies OpenAI strict-mode rules (the built-in
 * `fetch_url` schema does).
 */
export function toOpenAITool(
  tool: ToolDefinitionLike,
  options: { strict?: boolean } = {}
): OpenAIToolDefinition {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      ...(options.strict !== undefined ? { strict: options.strict } : {})
    }
  };
}

/** Tool object in the Vercel AI SDK `tool()` shape (`{ description, inputSchema, execute }`). */
export interface AISDKToolLike<Input, Output> {
  description: string;
  inputSchema: unknown;
  execute: (input: Input, options?: { abortSignal?: AbortSignal }) => Promise<Output>;
}

/**
 * Adapt a tool (e.g. {@link createSafeFetchTool}) to the Vercel AI SDK without adding a dependency:
 * pass the SDK's own `jsonSchema` helper so the schema is wrapped the way your SDK version expects.
 *
 * @example
 * import { jsonSchema, generateText } from 'ai';
 * const tools = { fetch_url: toAISDKTool(createSafeFetchTool({ returnErrors: true }), jsonSchema) };
 */
export function toAISDKTool<Input, Output>(
  tool: ToolDefinitionLike & {
    execute: (input: Input, options?: { abortSignal?: AbortSignal; signal?: AbortSignal }) => Promise<Output>;
  },
  jsonSchema: (schema: any) => unknown = (schema) => schema
): AISDKToolLike<Input, Output> {
  return {
    description: tool.description,
    inputSchema: jsonSchema(tool.inputSchema),
    execute: (input, options) => tool.execute(input, { abortSignal: options?.abortSignal })
  };
}
