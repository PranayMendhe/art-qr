/** Thin wrapper around `qrcode`'s byte-mode encoder, shared by the colour and B/W code renderers. */
import { create as createQRCode } from 'qrcode';

export type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

export interface QrModules {
  size: number;
  isDark(row: number, col: number): boolean;
}

export function encodeBinaryQr(data: Uint8Array, errorCorrectionLevel: ErrorCorrectionLevel, version?: number): QrModules | null {
  try {
    const result = createQRCode([{ data, mode: 'byte' }], { errorCorrectionLevel, version });
    const modules = result.modules;
    return { size: modules.size, isDark: (row, col) => Boolean(modules.get(row, col)) };
  } catch {
    return null;
  }
}

/**
 * Finds the smallest QR version at which every chunk fits, so all layers of
 * the colour code can share one version (and therefore one pixel size).
 * Falls back from error-correction M to L if nothing at M fits within
 * version 40.
 */
export function chooseSharedVersion(chunks: Uint8Array[]): { version: number; errorCorrectionLevel: ErrorCorrectionLevel } {
  for (const errorCorrectionLevel of ['M', 'L'] as const) {
    for (let version = 1; version <= 40; version++) {
      if (chunks.every((chunk) => encodeBinaryQr(chunk, errorCorrectionLevel, version) !== null)) {
        return { version, errorCorrectionLevel };
      }
    }
  }
  throw new Error('This code is too large to fit in a QR symbol, even at the lowest error correction level.');
}
