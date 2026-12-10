/** Small byte-array helpers shared across the signed-code envelope, chunking, and key modules. */

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function u16ToBytes(value: number): Uint8Array {
  return new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
}

export function bytesToU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function u32ToBytes(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

export function bytesToU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** URL-safe, unpadded base64 — used for sharing public keys in a link fragment. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : undefined;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : undefined;

    out += BASE64URL_ALPHABET[b0 >> 2];
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 !== undefined) out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 !== undefined) out += BASE64URL_ALPHABET[b2 & 0x3f];
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  const clean = text.trim();
  const lookup = new Map<string, number>();
  for (let i = 0; i < BASE64URL_ALPHABET.length; i++) lookup.set(BASE64URL_ALPHABET[i], i);

  const values: number[] = [];
  for (const ch of clean) {
    const v = lookup.get(ch);
    if (v === undefined) throw new Error(`Invalid base64url character: "${ch}"`);
    values.push(v);
  }

  const out: number[] = [];
  for (let i = 0; i < values.length; i += 4) {
    const v0 = values[i];
    const v1 = values[i + 1];
    const v2 = values[i + 2];
    const v3 = values[i + 3];

    out.push(((v0 << 2) | (v1 >> 4)) & 0xff);
    if (v2 !== undefined) out.push((((v1 & 0x0f) << 4) | (v2 >> 2)) & 0xff);
    if (v3 !== undefined) out.push((((v2 & 0x03) << 6) | v3) & 0xff);
  }
  return new Uint8Array(out);
}

/** Groups hex into 4-char chunks for a readable fingerprint, e.g. "ab12 cd34 ...". */
export function toGroupedHex(bytes: Uint8Array, groupSize = 2): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const groups: string[] = [];
  const chars = groupSize * 2;
  for (let i = 0; i < hex.length; i += chars) groups.push(hex.slice(i, i + chars));
  return groups.join(' ');
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
