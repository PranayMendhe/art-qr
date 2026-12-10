/**
 * Post-quantum (ML-DSA-44) key handling: generation, signing a message into
 * a full envelope, verification against a trust store, fingerprints, and
 * base64url / JSON-backup import-export.
 */
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { buildSigningMessage, decodeEnvelope, encodeEnvelope, KEY_ID_BYTES, type Envelope } from './envelope.ts';
import { toBase64Url, fromBase64Url, toGroupedHex, utf8Encode, bytesEqual } from './bytes.ts';
import type { TrustStore } from './trustStore.ts';

export interface Keypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** ML-DSA-44 public key length in bytes — any shorter or longer key is malformed. */
export const PUBLIC_KEY_BYTES: number = ml_dsa44.lengths.publicKey!;

export function generateKeypair(): Keypair {
  const { publicKey, secretKey } = ml_dsa44.keygen();
  return { publicKey, secretKey };
}

/** First 8 bytes of SHA-256(publicKey) — identifies an issuer without embedding the key itself. */
export function keyId(publicKey: Uint8Array): Uint8Array {
  return sha256(publicKey).slice(0, KEY_ID_BYTES);
}

/** Full SHA-256 fingerprint, grouped into 4-char hex groups for display, e.g. "ab12 cd34 ...". */
export function fingerprint(publicKey: Uint8Array): string {
  return toGroupedHex(sha256(publicKey).slice(0, 16), 2);
}

export function signMessage(keypair: Keypair, message: string): Uint8Array {
  const messageBytes = utf8Encode(message);
  const version = 1;
  const id = keyId(keypair.publicKey);
  const signature = ml_dsa44.sign(buildSigningMessage(version, id, messageBytes), keypair.secretKey);
  return encodeEnvelope({ version, keyId: id, message: messageBytes, signature });
}

export type VerifyStatus = 'valid' | 'invalid' | 'unknown-issuer' | 'malformed';

export interface VerifyResult {
  status: VerifyStatus;
  message?: string;
  issuerLabel?: string;
  fingerprint?: string;
  error?: string;
}

export async function verifyEnvelopeBytes(bytes: Uint8Array, trustStore: TrustStore): Promise<VerifyResult> {
  const decoded = decodeEnvelope(bytes);
  if (!decoded.ok) return { status: 'malformed', error: decoded.error };
  return verifyEnvelope(decoded.envelope, trustStore);
}

export async function verifyEnvelope(envelope: Envelope, trustStore: TrustStore): Promise<VerifyResult> {
  const trusted = await trustStore.findByKeyId(envelope.keyId);
  if (!trusted) return { status: 'unknown-issuer' };

  let publicKey: Uint8Array;
  try {
    publicKey = fromBase64Url(trusted.publicKey);
  } catch {
    return { status: 'malformed', error: 'Stored trusted key is corrupt.' };
  }
  if (publicKey.length !== PUBLIC_KEY_BYTES) {
    return { status: 'malformed', error: 'Stored trusted key has an invalid length.' };
  }

  const signingMessage = buildSigningMessage(envelope.version, envelope.keyId, envelope.message);
  let valid: boolean;
  try {
    valid = ml_dsa44.verify(envelope.signature, signingMessage, publicKey);
  } catch {
    return { status: 'malformed', error: 'Could not verify this signature.' };
  }

  const messageText = new TextDecoder().decode(envelope.message);
  if (!valid) return { status: 'invalid', message: messageText, issuerLabel: trusted.label, fingerprint: trusted.fingerprint };
  return { status: 'valid', message: messageText, issuerLabel: trusted.label, fingerprint: trusted.fingerprint };
}

export function exportPublicKey(publicKey: Uint8Array): string {
  return toBase64Url(publicKey);
}

export function importPublicKey(base64url: string): Uint8Array {
  const publicKey = fromBase64Url(base64url);
  if (publicKey.length !== PUBLIC_KEY_BYTES) {
    throw new Error(`Public key must be ${PUBLIC_KEY_BYTES} bytes (got ${publicKey.length}).`);
  }
  return publicKey;
}

export interface KeyBackup {
  kind: 'art-qr-signed-key-backup';
  version: 1;
  label: string;
  publicKey: string;
  secretKey: string;
}

/** Full secret+public backup JSON — meant to stay on the issuer's device only. */
export function exportKeyBackup(keypair: Keypair, label: string): KeyBackup {
  return {
    kind: 'art-qr-signed-key-backup',
    version: 1,
    label,
    publicKey: toBase64Url(keypair.publicKey),
    secretKey: toBase64Url(keypair.secretKey),
  };
}

export type ImportKeyBackupResult = { ok: true; keypair: Keypair; label: string } | { ok: false; error: string };

export function importKeyBackup(json: unknown): ImportKeyBackupResult {
  if (typeof json !== 'object' || json === null) return { ok: false, error: 'Not a valid key backup file.' };
  const backup = json as Partial<KeyBackup>;
  if (backup.kind !== 'art-qr-signed-key-backup' || typeof backup.publicKey !== 'string' || typeof backup.secretKey !== 'string') {
    return { ok: false, error: 'Not a valid key backup file.' };
  }

  try {
    const publicKey = fromBase64Url(backup.publicKey);
    const secretKey = fromBase64Url(backup.secretKey);
    if (publicKey.length !== PUBLIC_KEY_BYTES) {
      return { ok: false, error: `Public key in backup must be ${PUBLIC_KEY_BYTES} bytes.` };
    }
    const derivedPublic = ml_dsa44.getPublicKey(secretKey);
    if (!bytesEqual(derivedPublic, publicKey)) {
      return { ok: false, error: 'Backup is corrupt: the secret and public keys do not match.' };
    }
    return { ok: true, keypair: { publicKey, secretKey }, label: backup.label ?? '' };
  } catch {
    return { ok: false, error: 'Could not read that key backup file.' };
  }
}
