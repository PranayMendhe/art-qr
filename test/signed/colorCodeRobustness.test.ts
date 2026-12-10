/**
 * Simulates the real-world conditions a phone photo of a colour code goes
 * through that a clean in-memory render never does: a neutral surround,
 * JPEG recompression, a colour-cast light source, a small rotation, and
 * uneven lighting across the frame. Every case here is deterministic.
 */
import { describe, expect, it } from 'vitest';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { generateKeypair, signMessage, verifyEnvelopeBytes, exportPublicKey, fingerprint } from '../../src/signed/keys.ts';
import { InMemoryTrustStore, makeTrustedKey } from '../../src/signed/trustStore.ts';
import { renderColorCode, decodeColorCode, type RgbaBuffer } from '../../src/signed/colorCode.ts';

function trustStoreFor(label: string, publicKey: Uint8Array): InMemoryTrustStore {
  const store = new InMemoryTrustStore();
  store.add(makeTrustedKey(label, exportPublicKey(publicKey), fingerprint(publicKey), 0));
  return store;
}

/** Draws a rendered colour code onto a larger canvas with the given background and transform, returns the composed buffer. */
function composeOnCanvas(
  rendered: RgbaBuffer,
  options: {
    background?: string;
    scale?: number;
    rotationDeg?: number;
    paddingFactor?: number;
    overlay?: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>, width: number, height: number) => void;
  } = {},
): RgbaBuffer {
  const scale = options.scale ?? 1;
  const paddingFactor = options.paddingFactor ?? 1.3;
  const width = Math.round(rendered.width * scale * paddingFactor);
  const height = Math.round(rendered.height * scale * paddingFactor);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = options.background ?? '#fff';
  ctx.fillRect(0, 0, width, height);

  const sourceCanvas = createCanvas(rendered.width, rendered.height);
  const sourceCtx = sourceCanvas.getContext('2d');
  sourceCtx.putImageData(new ImageData(rendered.data, rendered.width, rendered.height), 0, 0);

  ctx.translate(width / 2, height / 2);
  ctx.rotate(((options.rotationDeg ?? 0) * Math.PI) / 180);
  ctx.drawImage(sourceCanvas, (-rendered.width * scale) / 2, (-rendered.height * scale) / 2, rendered.width * scale, rendered.height * scale);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  options.overlay?.(ctx, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  return { width, height, data: new Uint8ClampedArray(imageData.data) };
}

/** Re-encodes a buffer as JPEG at the given quality and decodes it back, to bake in real compression artifacts. */
async function throughJpeg(buffer: RgbaBuffer, quality: number): Promise<RgbaBuffer> {
  const canvas = createCanvas(buffer.width, buffer.height);
  const ctx = canvas.getContext('2d');
  ctx.putImageData(new ImageData(buffer.data, buffer.width, buffer.height), 0, 0);
  const jpegBuffer = await canvas.encode('jpeg', Math.round(quality * 100));

  const { loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(jpegBuffer);
  const decodedCanvas = createCanvas(buffer.width, buffer.height);
  const decodedCtx = decodedCanvas.getContext('2d');
  decodedCtx.drawImage(image, 0, 0);
  const imageData = decodedCtx.getImageData(0, 0, buffer.width, buffer.height);
  return { width: buffer.width, height: buffer.height, data: new Uint8ClampedArray(imageData.data) };
}

async function expectDecodesTo(buffer: RgbaBuffer, message: string, trustStore: InMemoryTrustStore): Promise<void> {
  const decoded = decodeColorCode(buffer, { timeBudgetMs: Infinity });
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) return;
  const result = await verifyEnvelopeBytes(decoded.envelope, trustStore);
  expect(result.status).toBe('valid');
  expect(result.message).toBe(message);
}

describe('colour-code decoder: real-photo conditions', () => {
  it('decodes with a neutral grey surround around the code', async () => {
    const keypair = generateKeypair();
    const message = 'grey-surround-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('Grey Surround Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, { background: '#ddd' });

    await expectDecodesTo(composed, message, trustStore);
  });

  it('decodes after JPEG recompression at ~q75', async () => {
    const keypair = generateKeypair();
    const message = 'jpeg-q75-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('JPEG Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, { background: '#ddd' });
    const jpeged = await throughJpeg(composed, 0.75);

    await expectDecodesTo(jpeged, message, trustStore);
  });

  it('decodes under a warm colour-cast overlay', async () => {
    const keypair = generateKeypair();
    const message = 'warm-cast-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('Warm Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, {
      background: '#ddd',
      overlay: (ctx, width, height) => {
        ctx.fillStyle = 'rgba(255,200,120,0.25)';
        ctx.fillRect(0, 0, width, height);
      },
    });

    await expectDecodesTo(composed, message, trustStore);
  });

  it('decodes under a cool colour-cast overlay', async () => {
    const keypair = generateKeypair();
    const message = 'cool-cast-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('Cool Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, {
      background: '#ddd',
      overlay: (ctx, width, height) => {
        ctx.fillStyle = 'rgba(120,180,255,0.25)';
        ctx.fillRect(0, 0, width, height);
      },
    });

    await expectDecodesTo(composed, message, trustStore);
  });

  it('decodes after a small rotation', async () => {
    const keypair = generateKeypair();
    const message = 'small-rotation-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('Rotation Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, { background: '#ddd', rotationDeg: 4 });

    await expectDecodesTo(composed, message, trustStore);
  });

  it('decodes under a gradient lighting falloff (vignette)', async () => {
    const keypair = generateKeypair();
    const message = 'gradient-lighting-test';
    const envelope = signMessage(keypair, message);
    const trustStore = trustStoreFor('Gradient Co', keypair.publicKey);

    const rendered = renderColorCode(envelope, { modulePixels: 4 });
    const composed = composeOnCanvas(rendered, {
      background: '#ddd',
      overlay: (ctx, width, height) => {
        const gradient = ctx.createLinearGradient(0, 0, width, height);
        gradient.addColorStop(0, 'rgba(0,0,0,0)');
        gradient.addColorStop(1, 'rgba(0,0,0,0.45)');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, width, height);
      },
    });

    await expectDecodesTo(composed, message, trustStore);
  });
});
