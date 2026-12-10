/**
 * Splits an envelope into exactly 3 chunks for the colour code's three ink
 * layers, each tagged with a small header so they can be reassembled (and
 * sanity-checked) independently of scan order.
 *
 * Chunk header layout: version(1) layerIndex(1) totalLength(2) chunkLength(2)
 */
import { concatBytes, u16ToBytes, bytesToU16 } from './bytes.ts';

export const COLOR_LAYER_COUNT = 3;
export const COLOR_CHUNK_HEADER_BYTES = 1 + 1 + 2 + 2;
export const COLOR_CHUNK_VERSION = 1;

export interface ColorChunk {
  version: number;
  layerIndex: number;
  totalLength: number;
  data: Uint8Array;
}

export function splitForColorCode(envelope: Uint8Array): Uint8Array[] {
  const perChunk = Math.ceil(envelope.length / COLOR_LAYER_COUNT);
  const chunks: Uint8Array[] = [];
  for (let layerIndex = 0; layerIndex < COLOR_LAYER_COUNT; layerIndex++) {
    const start = layerIndex * perChunk;
    const data = envelope.slice(start, start + perChunk);
    const header = concatBytes(
      new Uint8Array([COLOR_CHUNK_VERSION, layerIndex]),
      u16ToBytes(envelope.length),
      u16ToBytes(data.length),
    );
    chunks.push(concatBytes(header, data));
  }
  return chunks;
}

export function parseColorChunk(bytes: Uint8Array): ColorChunk | null {
  if (bytes.length < COLOR_CHUNK_HEADER_BYTES) return null;
  const version = bytes[0];
  if (version !== COLOR_CHUNK_VERSION) return null;
  const layerIndex = bytes[1];
  const totalLength = bytesToU16(bytes, 2);
  const chunkLength = bytesToU16(bytes, 4);
  if (layerIndex < 0 || layerIndex >= COLOR_LAYER_COUNT) return null;
  if (bytes.length !== COLOR_CHUNK_HEADER_BYTES + chunkLength) return null;
  return { version, layerIndex, totalLength, data: bytes.slice(COLOR_CHUNK_HEADER_BYTES) };
}

export type MergeColorChunksResult = { ok: true; envelope: Uint8Array } | { ok: false; error: string };

/** Reassembles the 3 layers in order; any `null` means that layer failed to scan. */
export function mergeColorChunks(chunks: Array<ColorChunk | null>): MergeColorChunksResult {
  const missing = chunks.filter((c) => c === null).length;
  if (missing > 0) {
    return { ok: false, error: `${missing} of ${COLOR_LAYER_COUNT} colour layers did not scan — try better lighting or a larger image.` };
  }

  const present = chunks as ColorChunk[];
  const totalLength = present[0].totalLength;
  if (!present.every((c) => c.totalLength === totalLength)) {
    return { ok: false, error: 'Colour layers disagree on the code length — they may be from different codes.' };
  }

  const byLayer = new Map(present.map((c) => [c.layerIndex, c]));
  const ordered: Uint8Array[] = [];
  for (let i = 0; i < COLOR_LAYER_COUNT; i++) {
    const chunk = byLayer.get(i);
    if (!chunk) return { ok: false, error: `Missing colour layer ${i}.` };
    ordered.push(chunk.data);
  }

  const envelope = concatBytes(...ordered);
  if (envelope.length !== totalLength) {
    return { ok: false, error: 'Reassembled code length does not match its header.' };
  }
  return { ok: true, envelope };
}
