export function fnv1aHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

const rotl = (x: number, n: number): number => (x << n) | (x >>> (32 - n));

function toHex(words: Uint32Array, littleEndian: boolean): string {
  let out = "";
  for (const word of words) {
    const w = littleEndian
      ? ((word & 0xff) << 24) | ((word & 0xff00) << 8) | ((word >>> 8) & 0xff00) | (word >>> 24)
      : word;
    out += (w >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

/** UTF-8 bytes padded to 64-byte blocks with the bit length (MD5: little-endian, SHA-256: big-endian) */
function padMessage(input: string, littleEndian: boolean): DataView {
  const data = new TextEncoder().encode(input);
  const padded = new Uint8Array(((data.length + 8) >> 6) * 64 + 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bits = data.length * 8;
  const low = bits >>> 0;
  const high = Math.floor(bits / 0x100000000);
  if (littleEndian) {
    view.setUint32(padded.length - 8, low, true);
    view.setUint32(padded.length - 4, high, true);
  } else {
    view.setUint32(padded.length - 8, high);
    view.setUint32(padded.length - 4, low);
  }
  return view;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/** SHA-256 (FIPS 180-4) of the UTF-8 encoding of `input`, as hex. Synchronous, no dependencies. */
function sha256Hex(input: string): string {
  const view = padMessage(input, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < view.byteLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotr(x!, 7) ^ rotr(x!, 18) ^ (x! >>> 3);
      const s1 = rotr(y!, 17) ^ rotr(y!, 19) ^ (y! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let a = h[0],
      b = h[1],
      c = h[2],
      d = h[3],
      e = h[4],
      f = h[5],
      g = h[6],
      k = h[7];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (k! +
          (rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25)) +
          ((e! & f!) ^ (~e! & g!)) +
          SHA256_K[i]! +
          w[i]!) |
        0;
      const t2 =
        ((rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22)) + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) | 0;
      k = g;
      g = f;
      f = e;
      e = (d! + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0]! += a!;
    h[1]! += b!;
    h[2]! += c!;
    h[3]! += d!;
    h[4]! += e!;
    h[5]! += f!;
    h[6]! += g!;
    h[7]! += k!;
  }
  return toHex(h, false);
}

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

const MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) | 0
);

/** MD5 (RFC 1321) of the UTF-8 encoding of `input`, as hex. For key derivation only (not secure). */
function md5Hex(input: string): string {
  const view = padMessage(input, true);
  const h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  const m = new Uint32Array(16);
  for (let offset = 0; offset < view.byteLength; offset += 64) {
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(offset + i * 4, true);
    let a = h[0],
      b = h[1],
      c = h[2],
      d = h[3];
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b! & c!) | (~b! & d!);
        g = i;
      } else if (i < 32) {
        f = (d! & b!) | (~d! & c!);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b! ^ c! ^ d!;
        g = (3 * i + 5) % 16;
      } else {
        f = c! ^ (b! | ~d!);
        g = (7 * i) % 16;
      }
      f = (f + a! + MD5_K[i]! + m[g]!) | 0;
      a = d;
      d = c;
      c = b;
      b = (b! + rotl(f, MD5_S[(i >> 4) * 4 + (i % 4)]!)) | 0;
    }
    h[0]! += a!;
    h[1]! += b!;
    h[2]! += c!;
    h[3]! += d!;
  }
  return toHex(h, true);
}

/**
 * Hash a key (UTF-8 safe, synchronous, works in every runtime).
 *
 * - `'fnv'` (default): fast, NON-cryptographic, unkeyed 64-bit FNV-1a based hash (16 hex chars).
 *   Deterministic across processes, so keys can be shared by external stores; collisions can be
 *   computed, so never rely on it to separate users (the dedupe / cache plugins compare the
 *   credential headers exactly instead).
 * - `'sha256'`: real SHA-256 (64 hex chars). Since 1.9.1; earlier releases returned the FNV hash.
 * - `'md5'`: real MD5 (32 hex chars; collision-prone, kept for compatibility). Since 1.9.1; earlier
 *   releases returned the FNV hash.
 * - `'base64'`: base64 of the UTF-8 key (not a hash); `'none'`: the key itself.
 */
export function hashKey(
  key: string,
  algorithm: "fnv" | "md5" | "sha256" | "base64" | "none" = "fnv"
): string {
  switch (algorithm) {
    case "fnv":
      return fnv1aHash(key);

    case "sha256":
      return sha256Hex(key);

    case "md5":
      return md5Hex(key);

    case "base64": {
      const bytes = new TextEncoder().encode(key);
      let bin = "";
      for (const b of bytes) {
        bin += String.fromCharCode(b);
      }
      return btoa(bin);
    }
    default:
      return key;
  }
}
