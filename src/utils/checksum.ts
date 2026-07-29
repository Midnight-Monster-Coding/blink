/**
 * checksum.ts
 * CRC32 for validating decoded payloads. This is how the receiver tells
 * "this decoded successfully" from "this is garbage — ask for retry"
 * (BLUEPRINT.md Section 6, non-negotiable #2) instead of silently
 * rendering corrupted text.
 */

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/** Standard CRC-32 (same polynomial as zlib/PNG) over raw bytes. */
export function crc32(data: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Truncate a CRC32 to 3 bytes. A full 4-byte CRC32 is overkill once FEC is
 * handling bit-level corruption (see packetHeader.ts) — this only needs to
 * catch "this payload doesn't match what was sent," not cryptographically
 * guarantee it.
 */
export function crc24(data: Uint8Array): number {
  return crc32(data) & 0xffffff;
}
