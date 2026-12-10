/**
 * The black-and-white fallback: splits an envelope across N plain QR codes,
 * each tagged with a random set id so a scanner can merge chunks gathered
 * from multiple photos/scans, in any order, while rejecting chunks that
 * belong to a different code altogether.
 *
 * Chunk header layout: magic(1) version(1) setId(4) index(1) total(1) chunkLength(2)
 */
import { concatBytes, u16ToBytes, bytesToU16, bytesEqual } from './bytes.ts';

export const BW_CHUNK_MAGIC = 0x42; // 'B'
export const BW_CHUNK_VERSION = 1;
export const BW_SET_ID_BYTES = 4;
export const BW_CHUNK_HEADER_BYTES = 1 + 1 + BW_SET_ID_BYTES + 1 + 1 + 2;
export const DEFAULT_BW_CHUNK_COUNT = 2;

export interface BwChunk {
  version: number;
  setId: Uint8Array;
  index: number;
  total: number;
  data: Uint8Array;
}

function randomSetId(): Uint8Array {
  const bytes = new Uint8Array(BW_SET_ID_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function splitForBWCodes(envelope: Uint8Array, count = DEFAULT_BW_CHUNK_COUNT, setId = randomSetId()): Uint8Array[] {
  if (count < 1) throw new Error('count must be at least 1');
  if (count > 255) throw new Error('count must be at most 255');
  if (setId.length !== BW_SET_ID_BYTES) throw new Error(`setId must be ${BW_SET_ID_BYTES} bytes`);

  const perChunk = Math.ceil(envelope.length / count);
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const start = index * perChunk;
    const data = envelope.slice(start, start + perChunk);
    const header = concatBytes(
      new Uint8Array([BW_CHUNK_MAGIC, BW_CHUNK_VERSION, ...setId, index, count]),
      u16ToBytes(data.length),
    );
    chunks.push(concatBytes(header, data));
  }
  return chunks;
}

export function parseBWChunk(bytes: Uint8Array): BwChunk | null {
  if (bytes.length < BW_CHUNK_HEADER_BYTES) return null;
  if (bytes[0] !== BW_CHUNK_MAGIC) return null;

  const version = bytes[1];
  const setId = bytes.slice(2, 2 + BW_SET_ID_BYTES);
  let offset = 2 + BW_SET_ID_BYTES;
  const index = bytes[offset++];
  const total = bytes[offset++];
  const chunkLength = bytesToU16(bytes, offset);
  offset += 2;

  if (total < 1 || index >= total) return null;
  if (bytes.length !== offset + chunkLength) return null;

  return { version, setId, index, total, data: bytes.slice(offset) };
}

export interface BWMergeProgress {
  received: number;
  total: number | null;
}

export type AddBWChunkResult =
  | { ok: true; progress: BWMergeProgress; complete: boolean }
  | { ok: false; error: string };

/** Accumulates B/W chunks scanned in any order across any number of images. */
export class BWMerger {
  private setId: Uint8Array | null = null;
  private total: number | null = null;
  private readonly chunksByIndex = new Map<number, Uint8Array>();

  addChunk(bytes: Uint8Array): AddBWChunkResult {
    const chunk = parseBWChunk(bytes);
    if (!chunk) return { ok: false, error: 'That does not look like a signed-code B/W chunk.' };

    if (this.setId && !bytesEqual(this.setId, chunk.setId)) {
      return { ok: false, error: 'This chunk belongs to a different code — scan parts of the same set only.' };
    }
    if (this.total !== null && this.total !== chunk.total) {
      return { ok: false, error: 'This chunk disagrees with the set size of chunks already scanned.' };
    }

    this.setId = chunk.setId;
    this.total = chunk.total;
    this.chunksByIndex.set(chunk.index, chunk.data);

    return { ok: true, progress: this.progress(), complete: this.isComplete() };
  }

  progress(): BWMergeProgress {
    return { received: this.chunksByIndex.size, total: this.total };
  }

  isComplete(): boolean {
    return this.total !== null && this.chunksByIndex.size === this.total;
  }

  /** Concatenates chunks by index once complete; returns null if still missing pieces. */
  mergedEnvelope(): Uint8Array | null {
    if (!this.isComplete() || this.total === null) return null;
    const ordered: Uint8Array[] = [];
    for (let i = 0; i < this.total; i++) {
      const data = this.chunksByIndex.get(i);
      if (!data) return null;
      ordered.push(data);
    }
    return concatBytes(...ordered);
  }

  reset(): void {
    this.setId = null;
    this.total = null;
    this.chunksByIndex.clear();
  }
}
