/**
 * The colour code: a CMY-style composite of 3 binary QR symbols, one per ink
 * channel, each carrying one third of the signed envelope. A module that's
 * dark in layer 0 removes red (cyan ink), layer 1 removes green (magenta),
 * layer 2 removes blue (yellow) — so each layer can be read back by
 * thresholding that channel alone, independent of the other two layers.
 */
import jsQR from 'jsqr';
import { COLOR_LAYER_COUNT, mergeColorChunks, parseColorChunk, splitForColorCode, type ColorChunk } from './colorChunks.ts';
import { chooseSharedVersion, encodeBinaryQr, type ErrorCorrectionLevel, type QrModules } from './qrBinary.ts';
import { BINARIZATION_TIERS, capWorkSize, cropBuffer, findBusyRegion, resizeBuffer, whiteBalanceNormalize } from './colorBinarize.ts';

export interface RgbaBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface RenderColorCodeOptions {
  /** Pixel size of one QR module. */
  modulePixels: number;
  /** Quiet-zone width, in modules. */
  quietZoneModules?: number;
}

export interface RenderColorCodeResult extends RgbaBuffer {
  moduleCount: number;
  version: number;
  errorCorrectionLevel: ErrorCorrectionLevel;
}

const DEFAULT_QUIET_ZONE_MODULES = 6;
const MAX_WORK_DIMENSION = 640;
const RESIZE_RETRY_FACTORS = [1, 0.8, 1.3];
/**
 * Default time budget for decodeColorCode, tuned for the live camera scan
 * loop (~3 attempts/s) so a frame jsQR finds pathologically slow to scan —
 * dense texture, random noise, anything with contrast but no real code —
 * can't stall it. A real code almost always resolves within one or two
 * cheap tiers well under this. One-shot callers like file upload can pass
 * a larger budget since there's no loop to stall.
 */
const DEFAULT_DECODE_TIME_BUDGET_MS = 320;

export function renderColorCode(envelope: Uint8Array, options: RenderColorCodeOptions): RenderColorCodeResult {
  const chunks = splitForColorCode(envelope);
  const { version, errorCorrectionLevel } = chooseSharedVersion(chunks);

  const layers: QrModules[] = chunks.map((chunk) => {
    const modules = encodeBinaryQr(chunk, errorCorrectionLevel, version);
    if (!modules) throw new Error('Failed to encode a colour-code layer at the chosen shared version.');
    return modules;
  });

  const quietZoneModules = options.quietZoneModules ?? DEFAULT_QUIET_ZONE_MODULES;
  const moduleCount = layers[0].size;
  const totalModules = moduleCount + quietZoneModules * 2;
  const pixelsPerSide = totalModules * options.modulePixels;

  const data = new Uint8ClampedArray(pixelsPerSide * pixelsPerSide * 4).fill(255);

  for (let row = 0; row < moduleCount; row++) {
    for (let col = 0; col < moduleCount; col++) {
      const darkPerChannel = layers.map((layer) => layer.isDark(row, col));
      const r = darkPerChannel[0] ? 0 : 255;
      const g = darkPerChannel[1] ? 0 : 255;
      const b = darkPerChannel[2] ? 0 : 255;

      const x0 = (col + quietZoneModules) * options.modulePixels;
      const y0 = (row + quietZoneModules) * options.modulePixels;
      for (let y = 0; y < options.modulePixels; y++) {
        let idx = ((y0 + y) * pixelsPerSide + x0) * 4;
        for (let x = 0; x < options.modulePixels; x++, idx += 4) {
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    }
  }

  return { width: pixelsPerSide, height: pixelsPerSide, data, moduleCount, version, errorCorrectionLevel };
}

function decodeChannelWithTier(
  buffer: RgbaBuffer,
  channelOffset: 0 | 1 | 2,
  tier: (buffer: RgbaBuffer, channelOffset: 0 | 1 | 2) => Uint8ClampedArray,
): ColorChunk | null {
  const candidate = tier(buffer, channelOffset);
  const result = jsQR(candidate, buffer.width, buffer.height, { inversionAttempts: 'dontInvert' });
  if (!result) return null;
  return parseColorChunk(Uint8Array.from(result.binaryData));
}

/**
 * Decodes a single ink channel (0=R/layer0, 1=G/layer1, 2=B/layer2) back to
 * its chunk, trying progressively more robust binarizations of the buffer
 * until one of them lets jsQR find and decode the symbol.
 */
export function decodeColorChannel(buffer: RgbaBuffer, channelOffset: 0 | 1 | 2): ColorChunk | null {
  for (const tier of BINARIZATION_TIERS) {
    const chunk = decodeChannelWithTier(buffer, channelOffset, tier);
    if (chunk) return chunk;
  }
  return null;
}

export type DecodeColorCodeResult = { ok: true; envelope: Uint8Array } | { ok: false; error: string };

export interface DecodeColorCodeOptions {
  /** Wall-clock decode budget in ms. Defaults to DEFAULT_DECODE_TIME_BUDGET_MS. */
  timeBudgetMs?: number;
}

/**
 * Decodes a photo of a colour code. Caps the working resolution for speed,
 * crops out any neutral surround the code was printed/displayed on (a grey
 * desk, a paper margin), white-balances the crop using its own observed
 * black/white points, then tries each binarization strategy across every
 * resize factor before escalating to the next, pricier strategy — a resize
 * that happens to misalign with the module grid can sink every strategy at
 * one scale, so it's cheaper to retry scales first than to throw more
 * compute at a scale that may just be unlucky. Stops as soon as all 3
 * layers have been read.
 */
export function decodeColorCode(buffer: RgbaBuffer, options: DecodeColorCodeOptions = {}): DecodeColorCodeResult {
  const timeBudgetMs = options.timeBudgetMs ?? DEFAULT_DECODE_TIME_BUDGET_MS;
  const deadline = performance.now() + timeBudgetMs;
  const working = capWorkSize(buffer, MAX_WORK_DIMENSION);
  const { region, hasContrast } = findBusyRegion(working);
  if (!hasContrast) return mergeColorChunks([null, null, null]);

  const cropped = region ? cropBuffer(working, region) : working;
  const normalized = whiteBalanceNormalize(cropped);
  const scaleBuffers = RESIZE_RETRY_FACTORS.map((factor) => (factor === 1 ? normalized : resizeBuffer(normalized, factor)));

  const chunks: Array<ColorChunk | null> = [null, null, null];
  outer: for (const tier of BINARIZATION_TIERS) {
    for (const attemptBuffer of scaleBuffers) {
      for (const offset of [0, 1, 2] as const) {
        if (chunks.every((chunk) => chunk !== null)) break outer;
        if (chunks[offset]) continue;
        if (performance.now() > deadline) break outer;
        chunks[offset] = decodeChannelWithTier(attemptBuffer, offset, tier);
      }
    }
  }

  return mergeColorChunks(chunks);
}

export const COLOR_CODE_LAYER_COUNT = COLOR_LAYER_COUNT;
