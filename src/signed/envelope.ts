/**
 * The signed-code binary envelope: a versioned, self-contained blob carrying
 * an issuer key id, a short message, and an ML-DSA-44 signature over both.
 * The public key itself is never embedded — trust comes only from a
 * scanner's local trust store, looked up by key id.
 *
 * Layout: magic(1) version(1) keyId(8) msgLen(2) message(msgLen) signature(2420) crc32(4)
 */
import { concatBytes, u16ToBytes, u32ToBytes, bytesToU16, bytesToU32 } from './bytes.ts';
import { crc32 } from './crc32.ts';

export const ENVELOPE_MAGIC = 0x51;
export const ENVELOPE_VERSION = 1;
export const KEY_ID_BYTES = 8;
export const SIGNATURE_BYTES = 2420;
export const MAX_MESSAGE_BYTES = 200;

const HEADER_BYTES = 1 + 1 + KEY_ID_BYTES + 2; // magic, version, keyId, msgLen
const CRC_BYTES = 4;
const MIN_ENVELOPE_BYTES = HEADER_BYTES + SIGNATURE_BYTES + CRC_BYTES;

export interface Envelope {
  version: number;
  keyId: Uint8Array;
  message: Uint8Array;
  signature: Uint8Array;
}

/** The exact bytes an issuer signs and a verifier checks the signature against. */
export function buildSigningMessage(version: number, keyId: Uint8Array, message: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([ENVELOPE_MAGIC, version]), keyId, message);
}

export function encodeEnvelope(envelope: Envelope): Uint8Array {
  if (envelope.keyId.length !== KEY_ID_BYTES) {
    throw new Error(`keyId must be ${KEY_ID_BYTES} bytes`);
  }
  if (envelope.signature.length !== SIGNATURE_BYTES) {
    throw new Error(`signature must be ${SIGNATURE_BYTES} bytes`);
  }
  if (envelope.message.length > MAX_MESSAGE_BYTES) {
    throw new Error(`message must be at most ${MAX_MESSAGE_BYTES} bytes`);
  }

  const body = concatBytes(
    new Uint8Array([ENVELOPE_MAGIC, envelope.version]),
    envelope.keyId,
    u16ToBytes(envelope.message.length),
    envelope.message,
    envelope.signature,
  );
  return concatBytes(body, u32ToBytes(crc32(body)));
}

export type DecodeEnvelopeResult = { ok: true; envelope: Envelope } | { ok: false; error: string };

export function decodeEnvelope(bytes: Uint8Array): DecodeEnvelopeResult {
  if (bytes.length < MIN_ENVELOPE_BYTES) {
    return { ok: false, error: 'Envelope is too short to be valid.' };
  }
  if (bytes[0] !== ENVELOPE_MAGIC) {
    return { ok: false, error: 'Not a signed-code envelope.' };
  }

  const version = bytes[1];
  const keyId = bytes.slice(2, 2 + KEY_ID_BYTES);
  const msgLen = bytesToU16(bytes, 2 + KEY_ID_BYTES);
  const msgStart = HEADER_BYTES;
  const expectedLength = HEADER_BYTES + msgLen + SIGNATURE_BYTES + CRC_BYTES;
  if (bytes.length !== expectedLength) {
    return { ok: false, error: 'Envelope length does not match its header — reassembly is incomplete or corrupt.' };
  }

  const message = bytes.slice(msgStart, msgStart + msgLen);
  const sigStart = msgStart + msgLen;
  const signature = bytes.slice(sigStart, sigStart + SIGNATURE_BYTES);
  const crcStart = sigStart + SIGNATURE_BYTES;
  const storedCrc = bytesToU32(bytes, crcStart);
  const actualCrc = crc32(bytes.subarray(0, crcStart));

  if (storedCrc !== actualCrc) {
    return { ok: false, error: 'Checksum mismatch — the code was not reassembled correctly.' };
  }

  return { ok: true, envelope: { version, keyId, message, signature } };
}
