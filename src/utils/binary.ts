/**
 * binary.ts
 * Pure string/byte/bit conversion helpers shared by every Blink pipeline
 * (Light and Sound). No hardware, no side effects — safe to unit test
 * directly.
 */

/** UTF-8 encode a string into raw bytes. */
export function textToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** UTF-8 decode raw bytes back into a string. */
export function bytesToText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/**
 * Expand bytes into an array of individual bits, MSB first per byte.
 * This bit order is the single convention every layer (Manchester,
 * repetition FEC, packet header) must agree on.
 */
export function bytesToBits(bytes: Uint8Array): number[] {
  const bits: number[] = [];
  for (const byte of bytes) {
    for (let i = 7; i >= 0; i--) {
      bits.push((byte >> i) & 1);
    }
  }
  return bits;
}

/**
 * Pack a bit array back into bytes, MSB first. If the bit count isn't a
 * multiple of 8, the final partial byte is dropped (callers should only
 * ever pass a length that's already byte-aligned — the packet header
 * guarantees this by carrying an explicit payload length).
 */
export function bitsToBytes(bits: number[]): Uint8Array {
  const byteCount = Math.floor(bits.length / 8);
  const bytes = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) {
    let value = 0;
    for (let j = 0; j < 8; j++) {
      value = (value << 1) | (bits[i * 8 + j] & 1);
    }
    bytes[i] = value;
  }
  return bytes;
}

/** Concatenate multiple Uint8Arrays into one. */
export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Convert a bit array to a compact '0101...' string, mainly for debugging/tests. */
export function bitsToString(bits: number[]): string {
  return bits.join('');
}
