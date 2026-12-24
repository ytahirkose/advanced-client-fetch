const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "trailers",
  "transfer-encoding",
  "upgrade"
];

/**
 * Clean hop-by-hop headers, including those a `Connection` header names (RFC 9110 §7.6.1)
 */
export function cleanHopByHopHeaders(headers: Headers): Headers {
  const listed = (headers.get("connection") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase());
  const removed = new Set([...HOP_BY_HOP_HEADERS, ...listed]);
  const cleaned = new Headers();

  for (const [key, value] of headers.entries()) {
    if (!removed.has(key.toLowerCase())) cleaned.set(key, value);
  }

  return cleaned;
}

/**
 * Block dangerous headers
 */
export function blockDangerousHeaders(headers: Headers): Headers {
  const dangerousHeaders = [
    "host",
    "origin",
    "referer",
    "user-agent",
    "x-forwarded-for",
    "x-forwarded-proto",
    "x-forwarded-host",
    "x-real-ip",
    "x-requested-with",
    "x-csrf-token",
    "x-xsrf-token"
  ];

  const cleaned = new Headers();

  for (const [key, value] of headers.entries()) {
    if (!dangerousHeaders.includes(key.toLowerCase())) {
      cleaned.set(key, value);
    }
  }

  return cleaned;
}

/**
 * Headers removed when a redirect leaves the original origin (credentials and API keys). Always
 * stripped; `SecurityOptions.sensitiveHeaders` adds more names, it cannot remove these.
 */
export const DEFAULT_SENSITIVE_HEADERS: readonly string[] = Object.freeze([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-access-token",
  "x-goog-api-key",
  "x-csrf-token",
  "x-xsrf-token",
  "private-token",
  "x-amz-security-token"
]);

/**
 * Sanitize headers
 */
export function sanitizeHeaders(headers: Headers): Headers {
  const sanitized = new Headers();

  for (const [key, value] of headers.entries()) {
    const sanitizedKey = key.replace(/[\x00-\x1F\x7F]/g, "");

    const sanitizedValue = value.replace(/[\x00-\x1F\x7F]/g, "");

    if (sanitizedKey && sanitizedValue) {
      sanitized.set(sanitizedKey, sanitizedValue);
    }
  }

  return sanitized;
}
