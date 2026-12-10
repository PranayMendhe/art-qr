/**
 * Turns a real-world photo of a colour code into binarized per-channel
 * images jsQR can scan. A clean, flat-lit screenshot only ever needs the
 * cheap global-threshold path below; everything else here exists to cope
 * with a phone camera frame: a neutral surround the code was printed onto,
 * JPEG recompression, a warm/cool colour cast from ambient lighting, and
 * vignette-style brightness falloff across the frame.
 */
import type { RgbaBuffer } from './colorCode.ts';

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Otsu's method: finds the grey-level threshold that best splits a histogram into two classes. */
export function otsuThreshold(histogram: Uint32Array, totalPixels: number): number {
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i];

  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let bestVariance = -1;

  for (let t = 0; t < 256; t++) {
    weightBackground += histogram[t];
    if (weightBackground === 0) continue;
    const weightForeground = totalPixels - weightBackground;
    if (weightForeground === 0) break;

    sumBackground += t * histogram[t];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sumAll - sumBackground) / weightForeground;
    const variance = weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      best = t;
    }
  }
  return best;
}

/** Resizes a buffer by `scale` using bilinear sampling. */
export function resizeBuffer(buffer: RgbaBuffer, scale: number): RgbaBuffer {
  const { width, height, data } = buffer;
  const newWidth = Math.max(1, Math.round(width * scale));
  const newHeight = Math.max(1, Math.round(height * scale));
  if (newWidth === width && newHeight === height) return buffer;

  const out = new Uint8ClampedArray(newWidth * newHeight * 4);
  const xRatio = width / newWidth;
  const yRatio = height / newHeight;

  for (let y = 0; y < newHeight; y++) {
    const srcY = (y + 0.5) * yRatio - 0.5;
    const y0 = Math.min(Math.max(Math.floor(srcY), 0), height - 1);
    const y1 = Math.min(y0 + 1, height - 1);
    const wy = Math.min(Math.max(srcY - y0, 0), 1);
    for (let x = 0; x < newWidth; x++) {
      const srcX = (x + 0.5) * xRatio - 0.5;
      const x0 = Math.min(Math.max(Math.floor(srcX), 0), width - 1);
      const x1 = Math.min(x0 + 1, width - 1);
      const wx = Math.min(Math.max(srcX - x0, 0), 1);

      const o = (y * newWidth + x) * 4;
      for (let c = 0; c < 4; c++) {
        const v00 = data[(y0 * width + x0) * 4 + c];
        const v10 = data[(y0 * width + x1) * 4 + c];
        const v01 = data[(y1 * width + x0) * 4 + c];
        const v11 = data[(y1 * width + x1) * 4 + c];
        const top = v00 + (v10 - v00) * wx;
        const bottom = v01 + (v11 - v01) * wx;
        out[o + c] = Math.round(top + (bottom - top) * wy);
      }
    }
  }
  return { width: newWidth, height: newHeight, data: out };
}

/** Downscales large frames to a workable size; a no-op for anything already small enough. */
export function capWorkSize(buffer: RgbaBuffer, maxDimension: number): RgbaBuffer {
  const largest = Math.max(buffer.width, buffer.height);
  if (largest <= maxDimension) return buffer;
  return resizeBuffer(buffer, maxDimension / largest);
}

export function cropBuffer(buffer: RgbaBuffer, region: Region): RgbaBuffer {
  const { width, data } = buffer;
  const out = new Uint8ClampedArray(region.width * region.height * 4);
  for (let y = 0; y < region.height; y++) {
    const srcStart = ((region.y + y) * width + region.x) * 4;
    const dstStart = y * region.width * 4;
    out.set(data.subarray(srcStart, srcStart + region.width * 4), dstStart);
  }
  return { width: region.width, height: region.height, data: out };
}

export interface BusyRegionResult {
  /** A crop that excludes a flat surround, or null if cropping wouldn't help. */
  region: Region | null;
  /** False when the whole frame is flat — nothing resembling a code to scan. */
  hasContrast: boolean;
}

/**
 * Locates the code within a (possibly much larger) frame by finding the
 * bounding box of high local-contrast tiles. A flat surround — grey desk,
 * printed paper margin, camera vignette — reads as near-zero contrast
 * regardless of its own colour or brightness, so this works independently
 * of white balance and crops it out before any thresholding happens. Also
 * doubles as a cheap "is there anything here at all" pre-check, so a frame
 * pointed at a blank wall can fail fast instead of running the full
 * per-channel binarization cascade for nothing.
 */
export function findBusyRegion(buffer: RgbaBuffer): BusyRegionResult {
  const { width, height, data } = buffer;
  const tile = Math.max(6, Math.round(Math.min(width, height) / 60));
  const cols = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const ranges = new Float32Array(cols * rows);
  let maxRange = 0;

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tile;
      const y0 = ty * tile;
      const x1 = Math.min(width, x0 + tile);
      const y1 = Math.min(height, y0 + tile);
      let min = 255;
      let max = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (lum < min) min = lum;
          if (lum > max) max = lum;
        }
      }
      const range = max - min;
      ranges[ty * cols + tx] = range;
      if (range > maxRange) maxRange = range;
    }
  }

  if (maxRange < 10) return { region: null, hasContrast: false }; // no contrast anywhere; can't localize

  const busyThreshold = maxRange * 0.25;
  let minTx = cols;
  let minTy = rows;
  let maxTx = -1;
  let maxTy = -1;
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      if (ranges[ty * cols + tx] < busyThreshold) continue;
      if (tx < minTx) minTx = tx;
      if (tx > maxTx) maxTx = tx;
      if (ty < minTy) minTy = ty;
      if (ty > maxTy) maxTy = ty;
    }
  }
  if (maxTx < 0) return { region: null, hasContrast: false };

  // Generous margin: keeps plenty of the code's own quiet zone in the crop.
  const marginTiles = 4;
  const x0 = Math.max(0, (minTx - marginTiles) * tile);
  const y0 = Math.max(0, (minTy - marginTiles) * tile);
  const x1 = Math.min(width, (maxTx + 1 + marginTiles) * tile);
  const y1 = Math.min(height, (maxTy + 1 + marginTiles) * tile);
  const region: Region = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };

  // If detection barely shrank anything, or shrank implausibly much, don't
  // crop rather than risk cutting into the code itself — but there's
  // clearly content here either way.
  const area = region.width * region.height;
  const totalArea = width * height;
  if (area < totalArea * 0.1 || area > totalArea * 0.98) return { region: null, hasContrast: true };
  return { region, hasContrast: true };
}

function percentileFromHistogram(histogram: Uint32Array, totalPixels: number, fraction: number): number {
  const target = totalPixels * fraction;
  let cumulative = 0;
  for (let v = 0; v < 256; v++) {
    cumulative += histogram[v];
    if (cumulative >= target) return v;
  }
  return 255;
}

/**
 * Per-channel linear stretch using the 2nd/98th percentile of each channel
 * as stand-ins for the code's own black (finder patterns) and white (quiet
 * zone + light modules). Corrects warm/cool colour casts and exposure bias
 * in one pass, independent of their cause.
 */
export function whiteBalanceNormalize(buffer: RgbaBuffer): RgbaBuffer {
  const { width, height, data } = buffer;
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(data.length);
  const channelMaps: Uint8ClampedArray[] = [];

  for (let c = 0; c < 3; c++) {
    const histogram = new Uint32Array(256);
    for (let i = 0; i < pixelCount; i++) histogram[data[i * 4 + c]]++;
    const low = percentileFromHistogram(histogram, pixelCount, 0.02);
    const high = percentileFromHistogram(histogram, pixelCount, 0.98);
    const map = new Uint8ClampedArray(256);
    if (high - low < 10) {
      for (let v = 0; v < 256; v++) map[v] = v;
    } else {
      for (let v = 0; v < 256; v++) map[v] = Math.round(((v - low) / (high - low)) * 255);
    }
    channelMaps.push(map);
  }

  for (let i = 0; i < pixelCount; i++) {
    out[i * 4] = channelMaps[0][data[i * 4]];
    out[i * 4 + 1] = channelMaps[1][data[i * 4 + 1]];
    out[i * 4 + 2] = channelMaps[2][data[i * 4 + 2]];
    out[i * 4 + 3] = 255;
  }
  return { width, height, data: out };
}

function applyThreshold(buffer: RgbaBuffer, channelOffset: number, threshold: number): Uint8ClampedArray {
  const { width, height, data } = buffer;
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const value = data[i * 4 + channelOffset] <= threshold ? 0 : 255;
    out[i * 4] = value;
    out[i * 4 + 1] = value;
    out[i * 4 + 2] = value;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Block-local Otsu threshold with bilinear-interpolated boundaries, for uneven/gradient lighting. */
function adaptiveThresholdChannel(buffer: RgbaBuffer, channelOffset: number): Uint8ClampedArray {
  const { width, height, data } = buffer;
  const tile = Math.max(12, Math.round(Math.min(width, height) / 16));
  const cols = Math.max(1, Math.ceil(width / tile));
  const rows = Math.max(1, Math.ceil(height / tile));
  const tileThresholds = new Float32Array(cols * rows);

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tile;
      const y0 = ty * tile;
      const x1 = Math.min(width, x0 + tile);
      const y1 = Math.min(height, y0 + tile);
      const histogram = new Uint32Array(256);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          histogram[data[(y * width + x) * 4 + channelOffset]]++;
          count++;
        }
      }
      tileThresholds[ty * cols + tx] = count > 0 ? otsuThreshold(histogram, count) : 128;
    }
  }

  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const fy = y / tile - 0.5;
    const ty0raw = Math.floor(fy);
    const wy = fy - ty0raw;
    const ty0 = Math.min(Math.max(ty0raw, 0), rows - 1);
    const ty1 = Math.min(ty0 + 1, rows - 1);
    for (let x = 0; x < width; x++) {
      const fx = x / tile - 0.5;
      const tx0raw = Math.floor(fx);
      const wx = fx - tx0raw;
      const tx0 = Math.min(Math.max(tx0raw, 0), cols - 1);
      const tx1 = Math.min(tx0 + 1, cols - 1);

      const t00 = tileThresholds[ty0 * cols + tx0];
      const t10 = tileThresholds[ty0 * cols + tx1];
      const t01 = tileThresholds[ty1 * cols + tx0];
      const t11 = tileThresholds[ty1 * cols + tx1];
      const top = t00 + (t10 - t00) * wx;
      const bottom = t01 + (t11 - t01) * wx;
      const threshold = top + (bottom - top) * wy;

      const i = (y * width + x) * 4;
      const value = data[i + channelOffset] <= threshold ? 0 : 255;
      out[i] = value;
      out[i + 1] = value;
      out[i + 2] = value;
      out[i + 3] = 255;
    }
  }
  return out;
}

/** The 8 pure RGB-cube corners a colour-code pixel should land on: one per CMY-ink combination. */
const CORNERS: Array<{ bits: [boolean, boolean, boolean]; color: [number, number, number] }> = Array.from(
  { length: 8 },
  (_, i) => {
    const layer0Dark = (i & 1) !== 0;
    const layer1Dark = (i & 2) !== 0;
    const layer2Dark = (i & 4) !== 0;
    return {
      bits: [layer0Dark, layer1Dark, layer2Dark],
      color: [layer0Dark ? 0 : 255, layer1Dark ? 0 : 255, layer2Dark ? 0 : 255],
    };
  },
);

/**
 * Classifies each pixel by nearest-neighbour colour distance to the 8
 * CMY-cube corners, then extracts the bit for one channel. Unlike
 * thresholding each channel in isolation, this uses all 3 channels jointly
 * to decide, which tolerates ink/print crosstalk and residual colour cast
 * that per-channel thresholds can't tell apart from real signal.
 */
function colourDistanceChannel(buffer: RgbaBuffer, channelOffset: 0 | 1 | 2): Uint8ClampedArray {
  const { width, height, data } = buffer;
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let c = 0; c < CORNERS.length; c++) {
      const [cr, cg, cb] = CORNERS[c].color;
      const dr = r - cr;
      const dg = g - cg;
      const db = b - cb;
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = c;
      }
    }
    const dark = CORNERS[bestIndex].bits[channelOffset];
    const value = dark ? 0 : 255;
    out[i * 4] = value;
    out[i * 4 + 1] = value;
    out[i * 4 + 2] = value;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function otsuCandidate(buffer: RgbaBuffer, channelOffset: 0 | 1 | 2, bias: number): Uint8ClampedArray {
  const { width, height, data } = buffer;
  const pixelCount = width * height;
  const histogram = new Uint32Array(256);
  for (let i = 0; i < pixelCount; i++) histogram[data[i * 4 + channelOffset]]++;
  return applyThreshold(buffer, channelOffset, otsuThreshold(histogram, pixelCount) + bias);
}

/**
 * Binarization strategies for one ink channel, cheapest and most-likely
 * first: plain global Otsu, a couple of biased variants of it, block-local
 * adaptive Otsu, then joint colour-distance classification.
 *
 * Deliberately a flat list rather than scale-nested: a resize/crop that
 * doesn't line up with the module grid can sink every strategy at one
 * scale while the cheapest one decodes fine at another, so callers that
 * retry across a few resize factors should exhaust this cheap tier at
 * every scale before reaching for the expensive ones.
 */
export const BINARIZATION_TIERS: Array<(buffer: RgbaBuffer, channelOffset: 0 | 1 | 2) => Uint8ClampedArray> = [
  (buffer, channelOffset) => otsuCandidate(buffer, channelOffset, 0),
  (buffer, channelOffset) => otsuCandidate(buffer, channelOffset, -16),
  (buffer, channelOffset) => otsuCandidate(buffer, channelOffset, 16),
  adaptiveThresholdChannel,
  colourDistanceChannel,
];
