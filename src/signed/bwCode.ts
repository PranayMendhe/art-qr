/** Renders/decodes the plain black-and-white QR codes used by the B/W fallback. */
import jsQR from 'jsqr';
import type { RgbaBuffer } from './colorCode.ts';
import { encodeBinaryQr, type ErrorCorrectionLevel } from './qrBinary.ts';

export interface RenderBWCodeOptions {
  modulePixels: number;
  quietZoneModules?: number;
  errorCorrectionLevel?: ErrorCorrectionLevel;
}

const DEFAULT_QUIET_ZONE_MODULES = 6;
const DEFAULT_ERROR_CORRECTION: ErrorCorrectionLevel = 'M';

export function renderBWCode(chunk: Uint8Array, options: RenderBWCodeOptions): RgbaBuffer {
  const errorCorrectionLevel = options.errorCorrectionLevel ?? DEFAULT_ERROR_CORRECTION;
  const modules = encodeBinaryQr(chunk, errorCorrectionLevel);
  if (!modules) throw new Error('This chunk is too large to fit in a QR symbol.');

  const quietZoneModules = options.quietZoneModules ?? DEFAULT_QUIET_ZONE_MODULES;
  const totalModules = modules.size + quietZoneModules * 2;
  const side = totalModules * options.modulePixels;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);

  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (!modules.isDark(row, col)) continue;
      const x0 = (col + quietZoneModules) * options.modulePixels;
      const y0 = (row + quietZoneModules) * options.modulePixels;
      for (let y = 0; y < options.modulePixels; y++) {
        let idx = ((y0 + y) * side + x0) * 4;
        for (let x = 0; x < options.modulePixels; x++, idx += 4) {
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
        }
      }
    }
  }

  return { width: side, height: side, data };
}

/** Decodes a single B/W QR photo/upload into its raw chunk bytes, or null if nothing scans. */
export function decodeBWCode(buffer: RgbaBuffer): Uint8Array | null {
  const result = jsQR(buffer.data, buffer.width, buffer.height, { inversionAttempts: 'attemptBoth' });
  if (!result) return null;
  return Uint8Array.from(result.binaryData);
}
