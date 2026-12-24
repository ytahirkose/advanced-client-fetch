import type { SafeClientOptions } from "../types";

export interface NodeDnsResolverOptions {
  /** Cache TTL in milliseconds (default: 0 = disabled, always resolves fresh to avoid stale DNS) */
  ttlMs?: number;
  /** Maximum cached hostnames when `ttlMs > 0` (default: 1000) */
  maxEntries?: number;
}

export interface SafeFetchToolOptions
  extends Omit<SafeClientOptions, "maxResponseSize" | "timeout" | "resolveHost"> {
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
  resolveHost?: SafeClientOptions["resolveHost"] | false;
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
  | "invalid_input"
  | "url_not_allowed"
  | "too_large"
  | "unsupported_content_type"
  | "timeout"
  | "aborted"
  | "fetch_failed";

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
    readonly type: "object";
    readonly properties: {
      readonly url: {
        readonly type: "string";
        readonly description: string;
      };
    };
    readonly required: readonly ["url"];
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
  ): Promise<
    ReturnErrors extends false
      ? SafeFetchToolResult
      : SafeFetchToolResult | SafeFetchToolErrorResult
  >;
}
