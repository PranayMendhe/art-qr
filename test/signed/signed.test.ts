import { describe, expect, it } from 'vitest';
import {
  generateKeypair,
  signMessage,
  verifyEnvelopeBytes,
  fingerprint,
  keyId,
  exportPublicKey,
  importPublicKey,
  importKeyBackup,
  PUBLIC_KEY_BYTES,
} from '../../src/signed/keys.ts';
import { InMemoryTrustStore, makeTrustedKey, type TrustStore } from '../../src/signed/trustStore.ts';
import { decodeEnvelope } from '../../src/signed/envelope.ts';
import { renderColorCode, decodeColorCode, decodeColorChannel, type RgbaBuffer } from '../../src/signed/colorCode.ts';
import { splitForColorCode, parseColorChunk } from '../../src/signed/colorChunks.ts';
import { renderBWCode, decodeBWCode } from '../../src/signed/bwCode.ts';
import { splitForBWCodes, BWMerger } from '../../src/signed/bwChunks.ts';
import { buildShareLink, parseTrustFragment } from '../../src/signed/shareLink.ts';
import { bytesEqual, toBase64Url } from '../../src/signed/bytes.ts';

function trustStoreFor(label: string, publicKey: Uint8Array): InMemoryTrustStore {
  const store = new InMemoryTrustStore();
  store.add(makeTrustedKey(label, exportPublicKey(publicKey), fingerprint(publicKey), 0));
  return store;
}

/** Deterministic pseudo-noise so test perturbations are reproducible. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function addChannelNoise(buffer: RgbaBuffer, amplitude: number, seed: number): RgbaBuffer {
  const rng = makeRng(seed);
  const data = Uint8ClampedArray.from(buffer.data);
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const delta = Math.round((rng() * 2 - 1) * amplitude);
      data[i + c] = data[i + c] + delta;
    }
  }
  return { width: buffer.width, height: buffer.height, data };
}

/** A cheap box blur, standing in for the softening a photo/JPEG pass would add. */
function boxBlur(buffer: RgbaBuffer): RgbaBuffer {
  const { width, height, data } = buffer;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            sum += data[(ny * width + nx) * 4 + c];
            count++;
          }
        }
        out[(y * width + x) * 4 + c] = Math.round(sum / count);
      }
      out[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { width, height, data: out };
}

describe('signed-code colour code', () => {
  it('round trips: sign, render, decode, verify valid', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'https://example.com/offer');
    const trustStore = trustStoreFor('Acme Corp', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const decoded = decodeColorCode(rendered, { timeBudgetMs: Infinity });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const result = await verifyEnvelopeBytes(decoded.envelope, trustStore);
    expect(result.status).toBe('valid');
    expect(result.message).toBe('https://example.com/offer');
    expect(result.issuerLabel).toBe('Acme Corp');
  });

  it('still decodes after mild per-channel noise and a slight blur', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'noisy-channel-test');
    const trustStore = trustStoreFor('Noisy Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 6 });
    const noisy = boxBlur(addChannelNoise(rendered, 20, 42));

    const decoded = decodeColorCode(noisy, { timeBudgetMs: Infinity });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const result = await verifyEnvelopeBytes(decoded.envelope, trustStore);
    expect(result.status).toBe('valid');
    expect(result.message).toBe('noisy-channel-test');
  });

  it('gives up within a loose bound on pure random noise, using the default live-scan budget', () => {
    const rng = makeRng(7);
    const width = 480;
    const height = 480;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = Math.floor(rng() * 256);
      data[i + 1] = Math.floor(rng() * 256);
      data[i + 2] = Math.floor(rng() * 256);
      data[i + 3] = 255;
    }
    const noise: RgbaBuffer = { width, height, data };

    const start = performance.now();
    const decoded = decodeColorCode(noise);
    const elapsed = performance.now() - start;

    expect(decoded.ok).toBe(false);
    expect(elapsed).toBeLessThan(3000);
  });

  it('separates each ink channel to the exact chunk that was encoded into it', () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'channel-separation');
    const expectedChunks = splitForColorCode(envelope).map((c) => parseColorChunk(c));

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    for (const offset of [0, 1, 2] as const) {
      const decoded = decodeColorChannel(rendered, offset);
      expect(decoded).not.toBeNull();
      expect(decoded!.layerIndex).toBe(offset);
      expect(bytesEqual(decoded!.data, expectedChunks[offset]!.data)).toBe(true);
    }
  });
});

describe('signed-code B/W fallback', () => {
  it('round trips a 2-way split', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'bw-two-way');
    const trustStore = trustStoreFor('BW Issuer', keypair.publicKey);

    const chunks = splitForBWCodes(envelope, 2);
    const merger = new BWMerger();
    for (const chunk of chunks) {
      const rendered = renderBWCode(chunk, { modulePixels: 4 });
      const decoded = decodeBWCode(rendered);
      expect(decoded).not.toBeNull();
      const add = merger.addChunk(decoded!);
      expect(add.ok).toBe(true);
    }

    expect(merger.isComplete()).toBe(true);
    const mergedEnvelope = merger.mergedEnvelope();
    expect(mergedEnvelope).not.toBeNull();
    const result = await verifyEnvelopeBytes(mergedEnvelope!, trustStore);
    expect(result.status).toBe('valid');
    expect(result.message).toBe('bw-two-way');
  });

  it('round trips a 3-way split', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'bw-three-way');
    const trustStore = trustStoreFor('BW Issuer 3', keypair.publicKey);

    const chunks = splitForBWCodes(envelope, 3);
    const merger = new BWMerger();
    for (const chunk of chunks) {
      const rendered = renderBWCode(chunk, { modulePixels: 4 });
      const decoded = decodeBWCode(rendered);
      merger.addChunk(decoded!);
    }

    const mergedEnvelope = merger.mergedEnvelope();
    expect(mergedEnvelope).not.toBeNull();
    const result = await verifyEnvelopeBytes(mergedEnvelope!, trustStore);
    expect(result.status).toBe('valid');
    expect(result.message).toBe('bw-three-way');
  });

  it('merges out-of-order chunks and reports progress', () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'out-of-order');
    const [chunk0, chunk1] = splitForBWCodes(envelope, 2);

    const merger = new BWMerger();
    const first = merger.addChunk(chunk1);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.progress).toEqual({ received: 1, total: 2 });
    expect(merger.isComplete()).toBe(false);

    const second = merger.addChunk(chunk0);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.complete).toBe(true);
    expect(merger.isComplete()).toBe(true);
  });

  it('ignores a duplicate chunk', () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'duplicate-chunk');
    const [chunk0, chunk1] = splitForBWCodes(envelope, 2);

    const merger = new BWMerger();
    merger.addChunk(chunk0);
    merger.addChunk(chunk0);
    expect(merger.progress()).toEqual({ received: 1, total: 2 });

    merger.addChunk(chunk1);
    expect(merger.progress()).toEqual({ received: 2, total: 2 });
    expect(merger.isComplete()).toBe(true);
  });

  it('rejects a chunk from a different set', () => {
    const keypair = generateKeypair();
    const envelopeA = signMessage(keypair, 'set-a');
    const envelopeB = signMessage(keypair, 'set-b-is-different-length-oh');
    const [chunkA] = splitForBWCodes(envelopeA, 2);
    const [chunkB] = splitForBWCodes(envelopeB, 2);

    const merger = new BWMerger();
    expect(merger.addChunk(chunkA).ok).toBe(true);
    const mismatched = merger.addChunk(chunkB);
    expect(mismatched.ok).toBe(false);
  });
});

describe('tamper and trust handling', () => {
  it('rejects a tampered message as invalid', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'original message');
    const trustStore = trustStoreFor('Tamper Test', keypair.publicKey);

    const decoded = decodeEnvelope(envelope);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const tamperedMessage = Uint8Array.from(decoded.envelope.message);
    tamperedMessage[0] ^= 0xff;
    const tampered = { ...decoded.envelope, message: tamperedMessage };

    const { verifyEnvelope } = await import('../../src/signed/keys.ts');
    const result = await verifyEnvelope(tampered, trustStore);
    expect(result.status).toBe('invalid');
  });

  it('reports unknown-issuer when the signing key is not in the trust store', async () => {
    const keypair = generateKeypair();
    const otherKeypair = generateKeypair();
    const envelope = signMessage(keypair, 'not trusted here');
    const trustStore = trustStoreFor('Someone Else', otherKeypair.publicKey);

    const result = await verifyEnvelopeBytes(envelope, trustStore);
    expect(result.status).toBe('unknown-issuer');
  });

  it('rejects a forged envelope that claims a trusted key id but was signed by another key', async () => {
    const trustedKeypair = generateKeypair();
    const attackerKeypair = generateKeypair();
    const trustStore = trustStoreFor('Victim', trustedKeypair.publicKey);

    // Forge: sign with the attacker's key, then swap in the victim's key id.
    const forged = signMessage(attackerKeypair, 'forged message');
    const decoded = decodeEnvelope(forged);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const forgedWithVictimKeyId = { ...decoded.envelope, keyId: keyId(trustedKeypair.publicKey) };
    const { verifyEnvelope } = await import('../../src/signed/keys.ts');
    const result = await verifyEnvelope(forgedWithVictimKeyId, trustStore);
    expect(result.status).toBe('invalid');
  });

  it('reports malformed instead of throwing when the trusted key has a corrupt length', async () => {
    const keypair = generateKeypair();
    const envelope = signMessage(keypair, 'corrupt stored key');

    // Simulates storage corruption: the trust store still matches by key id, but
    // hands back a publicKey string of the wrong length.
    const corruptStore: TrustStore = {
      async list() {
        return [];
      },
      async add() {},
      async remove() {},
      async findByKeyId() {
        return makeTrustedKey('Corrupt', toBase64Url(keypair.publicKey.slice(0, 10)), fingerprint(keypair.publicKey), 0);
      },
    };

    const result = await verifyEnvelopeBytes(envelope, corruptStore);
    expect(result.status).toBe('malformed');
  });
});

describe('fingerprint', () => {
  it('formats as lowercase hex grouped in 4-char groups', () => {
    const keypair = generateKeypair();
    const text = fingerprint(keypair.publicKey);
    expect(text).toMatch(/^[0-9a-f]{4}(?: [0-9a-f]{4}){7}$/);
  });

  it('is deterministic for the same public key', () => {
    const keypair = generateKeypair();
    expect(fingerprint(keypair.publicKey)).toBe(fingerprint(keypair.publicKey));
  });

  it('differs between distinct keys', () => {
    const a = generateKeypair();
    const b = generateKeypair();
    expect(fingerprint(a.publicKey)).not.toBe(fingerprint(b.publicKey));
  });
});

describe('share link', () => {
  it('round trips a public key and label through the trust fragment', () => {
    const keypair = generateKeypair();
    const link = buildShareLink('https://pranaymendhe.github.io/art-qr/scanner.html', keypair.publicKey, 'Acme Corp');
    expect(link.startsWith('https://pranaymendhe.github.io/art-qr/scanner.html#trust=')).toBe(true);

    const parsed = parseTrustFragment(link);
    expect(parsed).not.toBeNull();
    expect(parsed!.label).toBe('Acme Corp');
    expect(bytesEqual(parsed!.publicKey, keypair.publicKey)).toBe(true);
  });

  it('returns null when there is no trust fragment', () => {
    expect(parseTrustFragment('https://example.com/scanner.html')).toBeNull();
    expect(parseTrustFragment('')).toBeNull();
  });

  it('rejects a trust fragment whose key is the wrong length', () => {
    const tooShort = toBase64Url(new Uint8Array(PUBLIC_KEY_BYTES - 1));
    expect(parseTrustFragment(`#trust=${tooShort}&label=Bad`)).toBeNull();
  });
});

describe('public key import', () => {
  it('rejects a pasted key that is the wrong length', () => {
    const tooShort = toBase64Url(new Uint8Array(PUBLIC_KEY_BYTES - 1));
    expect(() => importPublicKey(tooShort)).toThrow();
  });

  it('accepts a correctly-sized pasted key', () => {
    const keypair = generateKeypair();
    const imported = importPublicKey(exportPublicKey(keypair.publicKey));
    expect(bytesEqual(imported, keypair.publicKey)).toBe(true);
  });

  it('rejects a key backup whose public key is the wrong length', () => {
    const keypair = generateKeypair();
    const backup = {
      kind: 'art-qr-signed-key-backup',
      version: 1,
      label: 'Short Key',
      publicKey: toBase64Url(keypair.publicKey.slice(0, PUBLIC_KEY_BYTES - 1)),
      secretKey: toBase64Url(keypair.secretKey),
    };
    const result = importKeyBackup(backup);
    expect(result.ok).toBe(false);
  });
});
