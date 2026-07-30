/**
 * opticalCodec.ts
 * The pure signal-processing core of Light mode: turns a text message into
 * a schedule of light chips, and turns a stream of brightness samples back
 * into text. Deliberately has zero dependency on torch/camera/canvas APIs
 * so it can be unit-tested with synthetic signals (including simulated
 * noise and phase misalignment) without any hardware or browser.
 *
 * transmitter.ts and receiver.ts are the thin browser-glue layers that
 * call into this file.
 */

import { textToBytes, bytesToText, bytesToBits, bitsToBytes } from '../utils/binary';
import { manchesterEncode, manchesterDecode, type Chip } from '../utils/manchester';
import { repetitionEncode, repetitionDecode, DEFAULT_REPEAT } from '../utils/repetitionFec';
import { frame, unframe, type PacketHeader } from '../utils/packetHeader';

export type { Chip };

/** Duration of one Manchester chip (half-bit), in milliseconds. Both
 * sender and receiver share this constant — it's the "baud rate" of
 * Light mode. Conservative for v1 given browser torch/repaint throttling
 * (BLUEPRINT.md Section 3); tune down once real-device testing confirms
 * headroom.
 *
 * Bumped from 100 -> 150 after real-device testing showed a phone
 * camera's *effective* frame rate collapses for a second or two whenever
 * auto-exposure reacts to a bright light entering the frame — which is
 * exactly what happens every time this signal is used. At 100ms/chip that
 * collapse could starve an entire chip window of any sample at all; 150ms
 * leaves enough margin for a few slow frames without losing a chip. */
export const HALF_BIT_MS = 150;

/** Alternating chips at the start of every transmission. Purpose: give the
 * receiver a strong, periodic signal to lock onto before any real data
 * arrives (clock/threshold training), per BLUEPRINT.md Section 3. */
const PREAMBLE_CHIP_COUNT = 24;

/** Fixed marker between preamble and real data. Chosen to *not* be
 * alternating, so it's distinguishable from the preamble itself. */
const SYNC_BYTE = 0xb4; // 1011 0100

function buildPreambleChips(): Chip[] {
  const chips: Chip[] = [];
  for (let i = 0; i < PREAMBLE_CHIP_COUNT; i++) chips.push((i % 2) as Chip);
  return chips;
}

function byteToBits(byte: number): number[] {
  const bits: number[] = [];
  for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  return bits;
}

function buildSyncChips(): Chip[] {
  return manchesterEncode(byteToBits(SYNC_BYTE));
}

/** Encode a text message into the full chip schedule to be strobed:
 * preamble + sync marker + FEC'd + Manchester-encoded framed payload. */
export function encodeTransmission(text: string, repeat: number = DEFAULT_REPEAT): Chip[] {
  const payload = textToBytes(text);
  const framed = frame(payload);
  const bits = bytesToBits(framed);
  const fecBits = repetitionEncode(bits, repeat);
  const dataChips = manchesterEncode(fecBits);
  return [...buildPreambleChips(), ...buildSyncChips(), ...dataChips];
}

export interface LevelSample {
  /** Timestamp in ms, relative to whenever the receiver started listening. */
  t: number;
  /** Already-thresholded binary brightness level. */
  level: 0 | 1;
}

/** Search for the sync marker inside a chip stream, tolerating up to
 * `maxDistance` bit errors (the preamble/sync layer runs *before* FEC, so
 * it needs its own small tolerance). Returns the index of the first data
 * chip after a match, or -1 if no match found. */
function findSyncEnd(chips: Chip[], maxDistance = 2): number {
  const sync = buildSyncChips();
  for (let i = 0; i + sync.length <= chips.length; i++) {
    let d = 0;
    for (let j = 0; j < sync.length; j++) {
      if (chips[i + j] !== sync[j]) d++;
      if (d > maxDistance) break;
    }
    if (d <= maxDistance) return i + sync.length;
  }
  return -1;
}

/**
 * Turn raw level samples into a candidate chip stream at a given phase
 * offset, by majority-voting all samples landing in each chip-duration
 * window. Software "clock recovery": since we don't know exactly when the
 * sender's first chip began relative to the receiver's sample clock, the
 * caller tries several phase offsets (see decodeFromSamples) and keeps
 * whichever one actually finds a valid sync marker.
 */
function bucketSamplesAtPhase(samples: LevelSample[], chipMs: number, phaseOffsetMs: number): Chip[] {
  if (samples.length === 0) return [];
  const start = samples[0].t + phaseOffsetMs;
  const buckets: number[][] = [];
  for (const s of samples) {
    if (s.t < start) continue;
    const idx = Math.floor((s.t - start) / chipMs);
    if (!buckets[idx]) buckets[idx] = [];
    buckets[idx].push(s.level);
  }
  const chips: Chip[] = [];
  for (let i = 0; i < buckets.length; i++) {
    const bucket = buckets[i];
    if (!bucket || bucket.length === 0) {
      chips.push(0); // no camera frame landed in this window — gap, will surface as a checksum/sync failure, never guessed silently
      continue;
    }
    const ones = bucket.reduce((sum, v) => sum + v, 0);
    chips.push(ones * 2 >= bucket.length ? 1 : 0);
  }
  return chips;
}

export type DecodeStatus = 'success' | 'checksum-fail' | 'no-sync';

export interface DecodeResult {
  status: DecodeStatus;
  text?: string;
  header?: PacketHeader;
}

/** Decode a single already-extracted chip stream (used directly by tests;
 * decodeFromSamples wraps this with phase-search for real signals). */
export function decodeChipStream(chips: Chip[], repeat: number = DEFAULT_REPEAT): DecodeResult {
  const dataStart = findSyncEnd(chips);
  if (dataStart === -1) return { status: 'no-sync' };

  const dataChips = chips.slice(dataStart);
  const fecBits = manchesterDecode(dataChips);
  const bits = repetitionDecode(fecBits, repeat);
  const cleanBits = bits.map((b) => (b === null ? 0 : b)); // nulls become 0; checksum below is what actually catches corruption
  const bytes = bitsToBytes(cleanBits);

  const result = unframe(bytes);
  if (!result) return { status: 'no-sync' };
  if (!result.checksumOk) return { status: 'checksum-fail', header: result.header };
  return { status: 'success', text: bytesToText(result.payload), header: result.header };
}

/**
 * Full receiver-side decode: takes raw thresholded brightness samples
 * (whatever sample rate the camera loop produced) and tries several phase
 * hypotheses against the chip duration until one actually locks onto the
 * sync marker. This is the software equivalent of clock recovery without
 * true edge-triggered PLL logic — good enough for v1's Manchester + basic
 * FEC combination; revisit if real-device testing shows it isn't.
 */
export function decodeFromSamples(
  samples: LevelSample[],
  chipMs: number = HALF_BIT_MS,
  repeat: number = DEFAULT_REPEAT,
  phaseCandidates = 4,
): DecodeResult {
  let bestFailure: DecodeResult = { status: 'no-sync' };
  for (let p = 0; p < phaseCandidates; p++) {
    const phaseOffsetMs = (p / phaseCandidates) * chipMs;
    const chips = bucketSamplesAtPhase(samples, chipMs, phaseOffsetMs);
    const result = decodeChipStream(chips, repeat);
    if (result.status === 'success') return result;
    if (result.status === 'checksum-fail') bestFailure = result; // remember: we did find a sync, just corrupt — more informative than no-sync
  }
  return bestFailure;
}

export const _internal = { buildPreambleChips, buildSyncChips, findSyncEnd, bucketSamplesAtPhase };
