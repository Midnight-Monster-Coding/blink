/**
 * packetHeader.ts
 * A tiny fixed binary header in front of every payload, so the receiver
 * knows what kind of burst just arrived and exactly how many bytes to
 * expect, instead of trying to blindly decode everything as a data
 * message. Adapted from bitchat's BinaryProtocol.swift idea
 * (see optional-additions.md #5) and folded in here per that doc's own
 * suggested slotting: "right next to the checksum logic already."
 *
 * Only PacketType.DATA is actually emitted by the app right now — ACK,
 * FRAGMENT, and HANDSHAKE are reserved for later build-order steps
 * (delivery confirmation, long-message fragmentation, ECDH handshake) so
 * the wire format doesn't need to change shape again when those land.
 */

import { crc24, crc32 } from './checksum';

export const PacketType = {
  DATA: 0x01,
  FRAGMENT: 0x02,
  ACK: 0x03,
  HANDSHAKE: 0x04,
} as const;

export type PacketType = (typeof PacketType)[keyof typeof PacketType];

export const PROTOCOL_VERSION = 1;
export const HEADER_SIZE = 8; // version(1) + type(1) + flags(1) + length(2) + checksum(3)

export interface PacketHeader {
  version: number;
  type: PacketType;
  flags: number; // bit 0: compressed, bit 1: fragmented, bit 2: encrypted (unused until later steps)
  payloadLength: number; // up to 65535
  checksum: number; // truncated CRC24 of payload
}

/** Build the 8-byte header for a given payload. */
export function makeHeader(payload: Uint8Array, type: PacketType = PacketType.DATA, flags = 0): PacketHeader {
  return {
    version: PROTOCOL_VERSION,
    type,
    flags,
    payloadLength: payload.length,
    checksum: crc24(payload),
  };
}

export function encodeHeader(header: PacketHeader): Uint8Array {
  const bytes = new Uint8Array(HEADER_SIZE);
  bytes[0] = header.version & 0xff;
  bytes[1] = header.type & 0xff;
  bytes[2] = header.flags & 0xff;
  bytes[3] = (header.payloadLength >>> 8) & 0xff;
  bytes[4] = header.payloadLength & 0xff;
  bytes[5] = (header.checksum >>> 16) & 0xff;
  bytes[6] = (header.checksum >>> 8) & 0xff;
  bytes[7] = header.checksum & 0xff;
  return bytes;
}

export function decodeHeader(bytes: Uint8Array): PacketHeader | null {
  if (bytes.length < HEADER_SIZE) return null;
  return {
    version: bytes[0],
    type: bytes[1] as PacketType,
    flags: bytes[2],
    payloadLength: (bytes[3] << 8) | bytes[4],
    checksum: (bytes[5] << 16) | (bytes[6] << 8) | bytes[7],
  };
}

/** Wrap a payload into header+payload, ready for FEC + Manchester encoding. */
export function frame(payload: Uint8Array, type: PacketType = PacketType.DATA, flags = 0): Uint8Array {
  const header = makeHeader(payload, type, flags);
  const headerBytes = encodeHeader(header);
  const out = new Uint8Array(headerBytes.length + payload.length);
  out.set(headerBytes, 0);
  out.set(payload, headerBytes.length);
  return out;
}

export interface UnframeResult {
  header: PacketHeader;
  payload: Uint8Array;
  checksumOk: boolean;
}

/**
 * Parse header+payload back apart and verify the payload's checksum.
 * Returns null only if there aren't even enough bytes for a header —
 * a checksum mismatch is reported via checksumOk: false, not null,
 * so callers can distinguish "too little data" from "data arrived but
 * is corrupt."
 */
export function unframe(bytes: Uint8Array): UnframeResult | null {
  const header = decodeHeader(bytes);
  if (!header) return null;
  const payload = bytes.slice(HEADER_SIZE, HEADER_SIZE + header.payloadLength);
  if (payload.length < header.payloadLength) {
    return { header, payload, checksumOk: false }; // truncated — not enough bytes arrived
  }
  const checksumOk = crc24(payload) === header.checksum;
  return { header, payload, checksumOk };
}

// Re-exported so callers that want the full (non-truncated) CRC32 for
// other purposes don't need a second import.
export { crc32 };
