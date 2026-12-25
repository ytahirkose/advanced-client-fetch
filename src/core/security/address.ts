/**
 * Classification of host names and IP address literals.
 */

/** The eight 16-bit groups of an IPv6 address */
type Groups = [number, number, number, number, number, number, number, number];

function parseIPv6Groups(addr: string): Groups | null {
  const zoneIdx = addr.indexOf("%");
  const raw = zoneIdx >= 0 ? addr.slice(0, zoneIdx) : addr;
  if (!raw.includes(":")) return null;

  const [left = "", right, extra] = raw.split("::");
  if (extra !== undefined) return null;

  const parseSide = (side: string, isTail: boolean): number[] | null => {
    if (!side) return [];
    const parts = side.split(":");
    const groups: number[] = [];
    for (const [i, part] of parts.entries()) {
      if (!part) return null;
      if (i === parts.length - 1 && isTail && part.includes(".")) {
        const octets = part.split(".");
        if (octets.length !== 4) return null;
        const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : NaN));
        if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
        const [a, b, c, d] = nums as [number, number, number, number];
        groups.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        groups.push(parseInt(part, 16));
      }
    }
    return groups;
  };

  if (right !== undefined) {
    const head = parseSide(left, false);
    const tail = parseSide(right, true);
    if (!head || !tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...tail] as Groups;
  }

  const all = parseSide(raw, true);
  return all?.length === 8 ? (all as Groups) : null;
}

function groupsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * `host` without trailing (FQDN) dots. A loop, because `/\.+$/` takes quadratic time on a long run
 * of dots that does not end the string.
 */
export function stripTrailingDots(host: string): string {
  let end = host.length;
  while (end > 0 && host.charCodeAt(end - 1) === 0x2e) end--;
  return end === host.length ? host : host.slice(0, end);
}

function canonicalizeIPv4(host: string): string {
  // Let the WHATWG URL parser canonicalise exotic IPv4 forms (2130706433, 0x7f.1, 127.1, ...)
  if (!/^[0-9a-fx.]+$/i.test(host) || !/^[0-9]/.test(host)) return host;
  try {
    return new URL(`http://${host}/`).hostname;
  } catch {
    return host;
  }
}

export function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  const withoutBrackets = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  const unbracketed = stripTrailingDots(withoutBrackets);

  const groups = parseIPv6Groups(unbracketed);
  if (groups) {
    const prefixZero =
      groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;

    // Normalize IPv4-mapped IPv6 (::ffff:..., 0:0:0:0:0:ffff:...)
    if (prefixZero && groups[5] === 0xffff) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // Normalize IPv6 unspecified, loopback, and IPv4-compatible IPv6 (::127.0.0.1, ::10.0.0.1)
    if (prefixZero && groups[5] === 0) {
      if (groups[6] === 0 && groups[7] === 0) {
        return "::";
      }
      if (groups[6] === 0 && groups[7] === 1) {
        return "::1";
      }
      return groupsToIPv4(groups[6], groups[7]);
    }

    // Normalize RFC 2765 SIIT IPv4-translated IPv6 (::ffff:0:0:0/96 -> 0:0:0:0:ffff:0:w.x.y.z)
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0xffff &&
      groups[5] === 0
    ) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // NAT64 well-known prefix 64:ff9b::/96 embeds an IPv4 address in the last 32 bits
    if (
      groups[0] === 0x64 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0
    ) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // 6to4 2002::/16 embeds an IPv4 address in bits 16-48
    if (groups[0] === 0x2002) {
      return groupsToIPv4(groups[1], groups[2]);
    }

    return groups.map((g) => g.toString(16)).join(":");
  }

  return canonicalizeIPv4(unbracketed);
}

function parseIPv4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number) as [number, number, number, number];
  if (octets.some((o) => o > 255)) return null;
  return ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
}

// [network, prefixLength]
const PRIVATE_IPV4_CIDRS: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["168.63.129.16", 32], // Azure platform endpoint (WireServer), reachable from every VM
  ["169.254.0.0", 16], // link-local / cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // deprecated 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved (includes 255.255.255.255 broadcast)
  ["255.255.255.255", 32] // limited broadcast (explicit)
];

const PRIVATE_IPV4_RANGES = PRIVATE_IPV4_CIDRS.map(([net, bits]) => {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { network: (parseIPv4(net)! & mask) >>> 0, mask };
});

function isPrivateIPv4(host: string): boolean {
  const value = parseIPv4(host);
  if (value === null) return false;
  return PRIVATE_IPV4_RANGES.some(({ network, mask }) => (value & mask) >>> 0 === network);
}

function isPrivateIPv6(host: string): boolean {
  if (host === "::" || host === "::1") return true;
  const groups = parseIPv6Groups(host);
  if (!groups) return false;
  const g0 = groups[0];
  return (
    (g0 & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (g0 & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (g0 & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (g0 & 0xff00) === 0xff00 || // ff00::/8 multicast
    (g0 === 0x2001 && groups[1] === 0) || // 2001::/32 Teredo
    (g0 === 0x2001 && groups[1] === 0x0db8) || // 2001:db8::/32 documentation
    (g0 === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) || // 64:ff9b:1::/48 local NAT64
    (g0 === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) || // 100::/64 discard
    (g0 === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) || // 2001:2::/48 benchmarking
    (g0 === 0x2001 && (groups[1] & 0xfff0) === 0x0010) || // 2001:10::/28 ORCHID
    (g0 === 0x2001 && (groups[1] & 0xfff0) === 0x0020) || // 2001:20::/28 ORCHIDv2
    (g0 === 0x3fff && (groups[1] & 0xf000) === 0) || // 3fff::/20 documentation (RFC 9637)
    g0 === 0x5f00 // 5f00::/16 SRv6 SIDs
  );
}

/**
 * Check if an IP address is private or reserved.
 *
 * Covers RFC 1918, loopback, link-local, CGNAT, documentation/benchmark nets, multicast,
 * reserved/broadcast, IPv6 ULA/link-local/site-local/multicast/Teredo/documentation, and decodes
 * IPv4 embedded in IPv4-mapped, IPv4-compatible, NAT64 (64:ff9b::/96) and 6to4 (2002::/16)
 * addresses. Hostnames (non-IP literals) always return false: DNS is NOT resolved here.
 */
export function isPrivateIP(ip: string): boolean {
  const clean = normalizeHostname(ip);
  return isPrivateIPv4(clean) || isPrivateIPv6(clean);
}

/** 127.0.0.0/8 for IPv4 literals only (a hostname such as `127.0.0.1.nip.io` is not one). */
function isLoopbackIPv4(host: string): boolean {
  const value = parseIPv4(host);
  return value !== null && value >>> 24 === 127;
}

/**
 * Check if a hostname resolves/refers to localhost
 */
export function isLocalhost(ip: string): boolean {
  const clean = normalizeHostname(ip);
  return (
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    isLoopbackIPv4(clean) ||
    clean === "::1" ||
    clean === "::" ||
    clean === "0.0.0.0"
  );
}

/**
 * Address policy shared by URL validation, `resolveHost` checks and `createSafeLookup`:
 * loopback / unspecified addresses (`127.0.0.0/8`, `::1`, `0.0.0.0`, `::`, `localhost`) are governed
 * by `allowLocalhost` only; every other private/reserved range by `allowPrivateIPs`.
 */
export function isDisallowedAddress(
  host: string,
  options: { allowPrivateIPs?: boolean; allowLocalhost?: boolean } = {}
): boolean {
  if (isLocalhost(host)) return !options.allowLocalhost;
  return !options.allowPrivateIPs && isPrivateIP(host);
}

export function isIPLiteral(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return (
    parseIPv4(normalized) !== null || parseIPv6Groups(normalized) !== null || normalized === "::"
  );
}

/**
 * `true` when `value` is an IPv4 or IPv6 address literal (brackets, zone IDs and IPv4-mapped forms
 * accepted). Hostnames return `false`.
 */
export function isIPAddress(value: string): boolean {
  return typeof value === "string" && isIPLiteral(value);
}
