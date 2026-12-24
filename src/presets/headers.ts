/**
 * Normalise user-supplied headers (plain object, `Headers` instance or `[name, value][]`) into a
 * plain record so presets can merge them with their defaults. Spreading a `Headers` instance
 * directly yields `{}` and silently drops every header.
 */
export function toHeaderRecord(headers: unknown): Record<string, string> {
  if (!headers) return {};
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(new Headers(headers as [string, string][]).entries());
  }
  if (typeof headers === "object") {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (value !== undefined && value !== null) out[key] = String(value);
    }
    return out;
  }
  return {};
}
