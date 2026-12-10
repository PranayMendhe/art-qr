/** Builds and parses the `#trust=<base64url pubkey>&label=<label>` share-link fragment. */
import { toBase64Url, fromBase64Url } from './bytes.ts';
import { PUBLIC_KEY_BYTES } from './keys.ts';

export function buildTrustFragment(publicKey: Uint8Array, label: string): string {
  const params = new URLSearchParams();
  params.set('trust', toBase64Url(publicKey));
  params.set('label', label);
  return `#${params.toString()}`;
}

export function buildShareLink(baseUrl: string, publicKey: Uint8Array, label: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${base}${buildTrustFragment(publicKey, label)}`;
}

export interface ParsedTrustLink {
  publicKey: Uint8Array;
  label: string;
}

/** Accepts either a bare fragment ("#trust=...") or a full URL containing one. */
export function parseTrustFragment(hashOrUrl: string): ParsedTrustLink | null {
  const hashIndex = hashOrUrl.indexOf('#');
  const fragment = hashIndex >= 0 ? hashOrUrl.slice(hashIndex + 1) : hashOrUrl;
  if (!fragment) return null;

  const params = new URLSearchParams(fragment);
  const trust = params.get('trust');
  if (!trust) return null;

  try {
    const publicKey = fromBase64Url(trust);
    if (publicKey.length !== PUBLIC_KEY_BYTES) return null;
    const label = params.get('label') ?? '';
    return { publicKey, label };
  } catch {
    return null;
  }
}
