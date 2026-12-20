/**
 * AI Agent utilities: Node DNS resolver hook (dynamic import, browser/Edge-safe)
 * and SSRF-hardened `fetch_url` tool factory.
 */

import type { SafeClientOptions } from './types';
import { createSafeClient } from './security';
import { SecurityError, ValidationError } from './errors';

export interface NodeDnsResolverOptions {
  /** Cache TTL in milliseconds (default: 0 = disabled, always resolves fresh to avoid stale DNS) */
  ttlMs?: number;
  /** Maximum cached hostnames when `ttlMs > 0` (default: 1000) */
  maxEntries?: number;
}

export interface SafeFetchToolOptions
  extends Omit<SafeClientOptions, 'maxResponseSize' | 'timeout'> {
  /** Tool name exposed to the agent runtime (default: 'fetch_url') */
  name?: string;
  /** Tool description exposed to the agent runtime */
  description?: string;
  /** Maximum response body size in bytes (default: 2 * 1024 * 1024 / 2 MiB) */
  maxBytes?: number;
  /** Request timeout in milliseconds (default: 15000) */
  timeoutMs?: number;
  /** Maximum returned character count after HTML stripping (default: 20000) */
  maxChars?: number;
  /** Strip HTML tags/scripts/styles/comments to clean text for HTML responses (default: true) */
  stripHtml?: boolean;
}

export interface SafeFetchToolInput {
  url: string;
}

export interface SafeFetchToolResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
  bytesRead: number;
}

export interface SafeFetchTool {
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
  execute(input: SafeFetchToolInput): Promise<SafeFetchToolResult>;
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
    if (lower.startsWith('#x')) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = parseInt(lower.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
      ? NAMED_HTML_ENTITIES[lower]
      : match;
  });
}

function findTagEnd(html: string, start: number): number {
  const len = html.length;
  let quote = 0;
  for (let i = start; i < len; i++) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    }
  }
  return -1;
}

function findClosingRawTag(html: string, from: number, tagName: string): number {
  const lower = html.toLowerCase();
  const needle = `</${tagName}`;
  let idx = from;
  while (idx < lower.length) {
    const pos = lower.indexOf(needle, idx);
    if (pos === -1) return html.length;
    const after = pos + needle.length;
    const nextCode = after < lower.length ? lower.charCodeAt(after) : -1;
    // Match `</script>`, `</script >`, `</script\n>`, etc. (not `</scripting>`)
    if (
      nextCode === 62 ||
      nextCode === 32 ||
      nextCode === 9 ||
      nextCode === 10 ||
      nextCode === 13 ||
      nextCode === 12
    ) {
      const end = html.indexOf('>', after);
      return end === -1 ? html.length : end + 1;
    }
    idx = after;
  }
  return html.length;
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
export function createSafeFetchTool(options: SafeFetchToolOptions = {}): SafeFetchTool {
  const {
    name = 'fetch_url',
    description = 'Safely fetch a public HTTP/HTTPS URL with SSRF protection, redirect validation, response byte limits, optional HTML-to-text extraction, and character truncation.',
    maxBytes: rawMaxBytes = 2 * 1024 * 1024,
    timeoutMs = 15000,
    maxChars: rawMaxChars = 20000,
    stripHtml = true,
    validateStatus = () => true,
    ...safeClientOptions
  } = options;

  const maxBytes =
    typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes) && rawMaxBytes >= 0
      ? Math.floor(rawMaxBytes)
      : 2 * 1024 * 1024;
  const maxChars =
    typeof rawMaxChars === 'number' && Number.isFinite(rawMaxChars) && rawMaxChars >= 0
      ? Math.floor(rawMaxChars)
      : 20000;

  const client = createSafeClient({
    ...safeClientOptions,
    timeout: timeoutMs,
    maxResponseSize: maxBytes,
    validateStatus
  });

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

    async execute(input: SafeFetchToolInput): Promise<SafeFetchToolResult> {
      if (!input || typeof input.url !== 'string' || input.url.trim().length === 0) {
        throw new ValidationError('fetch_url requires a non-empty string url', 'url', input?.url);
      }

      const res = await client.get<ReadableStream<Uint8Array> | null>(input.url.trim(), {
        responseType: 'stream'
      });

      const contentType = res.headers['content-type'] ?? '';
      let bytesRead = 0;
      const chunks: Uint8Array[] = [];

      if (res.data) {
        const reader = res.data.getReader();
        let doneReading = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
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
            await reader.cancel().catch(() => {});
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
  };
}
