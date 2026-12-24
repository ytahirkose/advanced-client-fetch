import { createClient } from "../client";
import type { Client, ClientOptions, SafeClientOptions, SecurityOptions } from "../types";
import { createSecurityGuards } from "./guards";
import { createSSRFProtection } from "./ssrf-protection";

/** Every `SecurityOptions` key; the type makes a missing or unknown one a compile error. */
const SECURITY_OPTION_KEYS = Object.keys({
  allowedHosts: 1,
  blockedHosts: 1,
  allowedProtocols: 1,
  blockedHeaders: 1,
  validateRedirects: 1,
  maxRedirects: 1,
  maxRequestSize: 1,
  maxResponseSize: 1,
  maxBodySize: 1,
  allowPrivateIPs: 1,
  allowLocalhost: 1,
  enableRateLimiting: 1,
  rateLimitWindow: 1,
  rateLimitMax: 1,
  onSecurityViolation: 1,
  customValidators: 1,
  resolveHost: 1,
  sensitiveHeaders: 1,
  blockHttpsDowngrade: 1
} satisfies Record<keyof SecurityOptions, 1>);

/**
 * Create an SSRF-safe HTTP client with redirect-hop validation enabled out of the box.
 * Ideal for AI agent `fetch_url` tools, webhook dispatchers, and server-side fetchers.
 *
 * Without `resolveHost`, only IP-literal hostnames are checked against private ranges; there is no
 * DNS-rebinding protection. Supply `resolveHost` (e.g. using `dns.promises.lookup`) to check every
 * resolved address.
 */
export function createSafeClient(options: SafeClientOptions = {}): Client {
  const { security, plugins = [], ...rest } = options;
  const clientOptions: Record<string, unknown> = { ...rest };
  const given: Record<string, unknown> = {};
  for (const key of SECURITY_OPTION_KEYS) {
    if (clientOptions[key] !== undefined) given[key] = clientOptions[key];
    delete clientOptions[key];
  }
  const securityOptions: SecurityOptions = {
    validateRedirects: true,
    maxRedirects: 5,
    ...given,
    ...security
  };

  return createClient({
    ...(clientOptions as ClientOptions),
    // also visible to plugins (cache / dedupe treat them as credentials)
    ...(securityOptions.sensitiveHeaders !== undefined
      ? { sensitiveHeaders: securityOptions.sensitiveHeaders }
      : {}),
    maxRedirects: securityOptions.maxRedirects,
    plugins: [
      createSecurityGuards(securityOptions),
      createSSRFProtection(securityOptions),
      ...plugins
    ]
  });
}
