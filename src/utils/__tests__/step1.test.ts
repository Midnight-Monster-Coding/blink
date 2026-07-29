import { describe, it, expect } from 'vitest';
import { textToBytes, bytesToText, bytesToBits, bitsToBytes, concatBytes } from '../binary';
import { manchesterEncode, manchesterDecode } from '../manchester';
import { crc32, crc24 } from '../checksum';

describe('binary utils', () => {
  it('round-trips text -> bytes -> text', () => {
    const text = 'Blink 🔦 works offline';
    expect(bytesToText(textToBytes(text))).toBe(text);
  });

  it('round-trips bytes -> bits -> bytes', () => {
    const bytes = textToBytes('Hi!');
    const bits = bytesToBits(bytes);
    expect(bits.length).toBe(bytes.length * 8);
    expect(bitsToBytes(bits)).toEqual(bytes);
  });

  it('concatBytes joins chunks in order', () => {
    const out = concatBytes(new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5]));
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('manchester', () => {
  it('encodes/decodes a known bit pattern losslessly', () => {
    const bits = [1, 0, 1, 1, 0, 0, 1, 0];
    const chips = manchesterEncode(bits);
    expect(chips.length).toBe(bits.length * 2);
    const decoded = manchesterDecode(chips);
    expect(decoded).toEqual(bits);
  });

  it('round-trips a full text message through bytes -> bits -> manchester -> bits -> bytes -> text', () => {
    const original = 'The quick brown fox jumps over 13 lazy WASM modules.';
    const bits = bytesToBits(textToBytes(original));
    const chips = manchesterEncode(bits);
    const decodedBits = manchesterDecode(chips) as number[];
    const bytes = bitsToBytes(decodedBits);
    expect(bytesToText(bytes)).toBe(original);
  });

  it('flags an invalid Manchester symbol as null instead of guessing', () => {
    // [1,1] and [0,0] are not valid Manchester symbols
    const decoded = manchesterDecode([1, 1, 0, 0, 1, 0]);
    expect(decoded).toEqual([null, null, 1]);
  });
});

describe('checksum', () => {
  it('produces a stable, deterministic CRC32 for the same input', () => {
    const data = textToBytes('deterministic payload');
    expect(crc32(data)).toBe(crc32(data));
  });

  it('detects a single-byte corruption', () => {
    const original = textToBytes('sensitive message');
    const corrupted = new Uint8Array(original);
    corrupted[3] ^= 0xff;
    expect(crc32(original)).not.toBe(crc32(corrupted));
  });

  it('crc24 fits in 3 bytes', () => {
    const data = textToBytes('anything');
    const c = crc24(data);
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThanOrEqual(0xffffff);
  });
});
