import { SecurityError } from "../errors";
import { untilAborted } from "../signal";
import type { SecurityOptions, SecurityViolation } from "../types";
import { isDisallowedAddress, isIPLiteral, normalizeHostname } from "./address";

export function reportViolation(
  options: SecurityOptions,
  violation: Omit<SecurityViolation, "timestamp">
): SecurityError {
  options.onSecurityViolation?.({ ...violation, timestamp: Date.now() });
  return new SecurityError(violation.message, violation.type, violation.url);
}

interface HostPattern {
  host: string;
  /** `*.example.com` / `.example.com`: subdomains only, not the domain itself */
  subdomainsOnly: boolean;
  port?: string;
}

/** Parsed patterns; a list is checked on every request and redirect hop. */
const parsedPatterns = new Map<string, HostPattern>();

/**
 * Parse one `allowedHosts` / `blockedHosts` entry. A pattern is written by a person, so it is brought
 * into the form of a parsed URL (punycode, lower case); a block list entry that can never match
 * would silently allow the host.
 */
function parseHostPattern(pattern: string): HostPattern {
  const known = parsedPatterns.get(pattern);
  if (known) return known;

  let host = pattern.trim();
  if (host.includes("://")) host = host.slice(host.indexOf("://") + 3);
  const subdomainsOnly = host.startsWith("*.") || host.startsWith(".");
  if (subdomainsOnly) host = host.slice(host.indexOf(".") + 1);

  let port: string | undefined;
  if (!isIPLiteral(host)) {
    const authorityEnd = host.search(/[/?#]/);
    const authority = authorityEnd === -1 ? host : host.slice(0, authorityEnd);
    try {
      const url = new URL(`http://${host}`);
      host = url.hostname;
      port = /:(\d+)$/.exec(authority)?.[1];
    } catch {
      // not a host name: compared as written
    }
  }
  const parsed: HostPattern = {
    host: normalizeHostname(host),
    subdomainsOnly,
    ...(port !== undefined ? { port: String(Number(port)) } : {})
  };
  if (parsedPatterns.size >= 1000) parsedPatterns.clear();
  parsedPatterns.set(pattern, parsed);
  return parsed;
}

const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443" };

function matchesHostPattern(hostname: string, url: URL, pattern: string): boolean {
  const { host, subdomainsOnly, port } = parseHostPattern(pattern);
  if (port !== undefined && port !== (url.port || DEFAULT_PORTS[url.protocol])) return false;
  if (host === "*") return true;
  return (!subdomainsOnly && hostname === host) || hostname.endsWith(`.${host}`);
}

/**
 * Validate URL for SSRF protection
 */
export function validateUrlForSSRF(url: string, options: SecurityOptions = {}): boolean {
  try {
    const parsedUrl = new URL(url);
    const hostname = normalizeHostname(parsedUrl.hostname);
    const allowedProtocols = options.allowedProtocols ?? ["http:", "https:"];

    if (!allowedProtocols.includes(parsedUrl.protocol)) {
      return false;
    }

    if (options.blockedHosts?.some((blocked) => matchesHostPattern(hostname, parsedUrl, blocked))) {
      return false;
    }

    if (
      options.allowedHosts &&
      options.allowedHosts.length > 0 &&
      !options.allowedHosts.some((allowed) => matchesHostPattern(hostname, parsedUrl, allowed))
    ) {
      return false;
    }

    if (isDisallowedAddress(hostname, options)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Convenience alias for validateUrlForSSRF
 */
export const isSafeUrl: (url: string, options?: SecurityOptions) => boolean = validateUrlForSSRF;

/**
 * Resolve a hostname with the user-supplied hook and verify every address.
 */
export async function assertResolvedAddressesSafe(
  url: string,
  options: SecurityOptions,
  signal?: AbortSignal
): Promise<void> {
  if (!options.resolveHost) return;
  const hostname = normalizeHostname(new URL(url).hostname);
  if (isIPLiteral(hostname)) return;

  let addresses: string[];
  try {
    addresses = await untilAborted(options.resolveHost(hostname), signal);
  } catch (error) {
    // The caller gave up or the timeout passed: that is not a DNS failure
    if (signal?.aborted) throw error;
    throw reportViolation(options, {
      type: "ssrf",
      message: `SSRF protection: DNS resolution failed for ${hostname}: ${(error as Error)?.message ?? error}`,
      url
    });
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw reportViolation(options, {
      type: "ssrf",
      message: `SSRF protection: ${hostname} did not resolve to any address`,
      url
    });
  }

  for (const address of addresses) {
    if (
      typeof address !== "string" ||
      !isIPLiteral(address) ||
      isDisallowedAddress(address, options)
    ) {
      throw reportViolation(options, {
        type: "ssrf",
        message: `SSRF protection: ${hostname} resolves to disallowed address ${address}`,
        url
      });
    }
  }
}

export async function assertUrlAllowed(
  url: string,
  options: SecurityOptions,
  isRedirect: boolean,
  signal?: AbortSignal
): Promise<void> {
  if (!validateUrlForSSRF(url, options)) {
    throw reportViolation(options, {
      type: "ssrf",
      message: isRedirect
        ? `SSRF protection: redirect URL ${url} is not allowed`
        : `SSRF protection: URL ${url} is not allowed`,
      url
    });
  }
  await assertResolvedAddressesSafe(url, options, signal);
}
