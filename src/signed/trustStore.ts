/**
 * Storage for issuer public keys a scanner has chosen to trust. Signature
 * verification only ever consults this store — a valid signature from an
 * untrusted key is reported as "unknown-issuer", never "valid".
 */
import { fromBase64Url, bytesEqual } from './bytes.ts';
import { keyId as computeKeyId } from './keys.ts';

export interface TrustedKey {
  label: string;
  publicKey: string; // base64url
  fingerprint: string;
  addedAt: number; // epoch ms
}

export interface TrustStore {
  list(): Promise<TrustedKey[]>;
  add(key: TrustedKey): Promise<void>;
  remove(fingerprint: string): Promise<void>;
  findByKeyId(id: Uint8Array): Promise<TrustedKey | null>;
}

async function findByKeyId(keys: TrustedKey[], id: Uint8Array): Promise<TrustedKey | null> {
  for (const key of keys) {
    const candidateId = computeKeyId(fromBase64Url(key.publicKey));
    if (bytesEqual(candidateId, id)) return key;
  }
  return null;
}

export class InMemoryTrustStore implements TrustStore {
  private keys: TrustedKey[] = [];

  async list(): Promise<TrustedKey[]> {
    return [...this.keys];
  }

  async add(key: TrustedKey): Promise<void> {
    this.keys = this.keys.filter((k) => k.fingerprint !== key.fingerprint);
    this.keys.push(key);
  }

  async remove(fingerprint: string): Promise<void> {
    this.keys = this.keys.filter((k) => k.fingerprint !== fingerprint);
  }

  async findByKeyId(id: Uint8Array): Promise<TrustedKey | null> {
    return findByKeyId(this.keys, id);
  }
}

const STORAGE_KEY = 'art-qr-signed-trusted-keys';

export class LocalStorageTrustStore implements TrustStore {
  private readonly storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  private read(): TrustedKey[] {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private write(keys: TrustedKey[]): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(keys));
  }

  async list(): Promise<TrustedKey[]> {
    return this.read();
  }

  async add(key: TrustedKey): Promise<void> {
    const keys = this.read().filter((k) => k.fingerprint !== key.fingerprint);
    keys.push(key);
    this.write(keys);
  }

  async remove(fingerprint: string): Promise<void> {
    this.write(this.read().filter((k) => k.fingerprint !== fingerprint));
  }

  async findByKeyId(id: Uint8Array): Promise<TrustedKey | null> {
    return findByKeyId(this.read(), id);
  }
}

export function makeTrustedKey(label: string, publicKeyBase64Url: string, fingerprintText: string, addedAt: number): TrustedKey {
  return { label, publicKey: publicKeyBase64Url, fingerprint: fingerprintText, addedAt };
}
