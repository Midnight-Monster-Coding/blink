/**
 * repetitionFec.ts
 * "Basic FEC" for Light mode, per BLUEPRINT.md Build Order step 3 and the
 * Section 6 non-negotiable that FEC is mandatory, not optional, on every
 * transmission. A repetition code is the simplest FEC that actually works:
 * each source bit is sent N times; the receiver majority-votes across the
 * N copies to recover the bit even if some copies were corrupted or
 * unrecoverable (a missed Manchester transition decodes as null, not a
 * wrong bit — see manchester.ts).
 *
 * This intentionally sits behind the same call shape a future
 * Reed-Solomon/LDPC WASM implementation would use (encode: bits -> bits,
 * decode: bits-with-gaps -> bits), so Sound mode (Build Order step 4) can
 * swap in real Reed-Solomon later without touching the framing layer above
 * it or the Manchester layer below it.
 */

export const DEFAULT_REPEAT = 3;

/** Repeat every bit `repeat` times. */
export function repetitionEncode(bits: number[], repeat: number = DEFAULT_REPEAT): number[] {
  const out: number[] = [];
  for (const bit of bits) {
    for (let i = 0; i < repeat; i++) out.push(bit);
  }
  return out;
}

/**
 * Majority-vote every `repeat` chunk back into a single bit. `null` entries
 * (unrecoverable Manchester symbols) are excluded from the vote, not
 * treated as 0. If a chunk is all-null, the output bit is null — the
 * caller (checksum layer) is the one allowed to declare final failure.
 */
export function repetitionDecode(bits: (0 | 1 | null)[], repeat: number = DEFAULT_REPEAT): (0 | 1 | null)[] {
  const out: (0 | 1 | null)[] = [];
  for (let i = 0; i + repeat <= bits.length; i += repeat) {
    let ones = 0;
    let zeros = 0;
    for (let j = 0; j < repeat; j++) {
      const b = bits[i + j];
      if (b === 1) ones++;
      else if (b === 0) zeros++;
    }
    if (ones === 0 && zeros === 0) out.push(null);
    else out.push(ones >= zeros ? 1 : 0);
  }
  return out;
}
