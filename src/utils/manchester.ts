/**
 * manchester.ts
 * Manchester encode/decode — the clock-recovery trick BLUEPRINT.md Section 3
 * calls out as mandatory for both Light and Sound: a light/speaker and a
 * camera/mic run on independently drifting clocks, and Manchester encodes
 * the clock *inside* the data (every bit has a transition), so a receiver
 * never desyncs regardless of screen refresh rate vs. camera capture rate.
 *
 * Convention used here (IEEE 802.3 / "Thomas" convention):
 *   bit 1 -> chip pair [1, 0]  (high-to-low transition)
 *   bit 0 -> chip pair [0, 1]  (low-to-high transition)
 * "Chip" = one half-bit time slot. This is a pure bit<->chip mapping;
 * nothing here knows about torches, screens, or cameras.
 */

export type Chip = 0 | 1;

/** Encode a single bit into its two-chip Manchester symbol. */
export function encodeBit(bit: 0 | 1): [Chip, Chip] {
  return bit === 1 ? [1, 0] : [0, 1];
}

/** Encode a whole bit array into a flat chip stream (2 chips per bit). */
export function manchesterEncode(bits: number[]): Chip[] {
  const chips: Chip[] = [];
  for (const bit of bits) {
    const [a, b] = encodeBit(bit === 1 ? 1 : 0);
    chips.push(a, b);
  }
  return chips;
}

/**
 * Decode a chip stream back into bits. Returns null for any chip pair that
 * isn't a valid Manchester symbol ([1,0] or [0,1]) — a [0,0] or [1,1] pair
 * means a transition was missed (noise, dropped camera frame, clock drift)
 * and that bit is unrecoverable at this layer. Callers (FEC layer) decide
 * how to handle nulls; this function never guesses.
 */
export function manchesterDecode(chips: Chip[]): (0 | 1 | null)[] {
  const bits: (0 | 1 | null)[] = [];
  for (let i = 0; i + 1 < chips.length; i += 2) {
    const a = chips[i];
    const b = chips[i + 1];
    if (a === 1 && b === 0) bits.push(1);
    else if (a === 0 && b === 1) bits.push(0);
    else bits.push(null); // invalid symbol
  }
  return bits;
}
