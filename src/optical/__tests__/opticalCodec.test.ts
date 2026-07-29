import { describe, it, expect } from 'vitest';
import {
  encodeTransmission,
  decodeChipStream,
  decodeFromSamples,
  HALF_BIT_MS,
  type LevelSample,
  type Chip,
} from '../opticalCodec';

/**
 * Simulate a camera sampling the transmitted chip schedule at a given
 * frame rate, with optional phase offset (receiver started listening at
 * an arbitrary moment, not synced to the sender), jitter (frame timing
 * noise), and bit-flip noise (misread brightness on some samples).
 */
function simulateCameraSamples(
  chips: Chip[],
  opts: {
    fps?: number;
    phaseOffsetMs?: number;
    jitterMs?: number;
    flipProbability?: number;
    seed?: number;
  } = {},
): LevelSample[] {
  const fps = opts.fps ?? 30;
  const frameIntervalMs = 1000 / fps;
  const phaseOffsetMs = opts.phaseOffsetMs ?? 0;
  const jitterMs = opts.jitterMs ?? 0;
  const flipProbability = opts.flipProbability ?? 0;

  // Deterministic pseudo-random generator so tests are reproducible.
  let seed = opts.seed ?? 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  const totalDurationMs = chips.length * HALF_BIT_MS;
  const samples: LevelSample[] = [];
  let t = phaseOffsetMs;
  while (t < totalDurationMs + 500) {
    const jitter = (rand() - 0.5) * 2 * jitterMs;
    const sampleTime = t + jitter;
    const chipIndex = Math.floor(sampleTime / HALF_BIT_MS);
    let level: 0 | 1 = 0;
    if (chipIndex >= 0 && chipIndex < chips.length) {
      level = chips[chipIndex];
    }
    if (rand() < flipProbability) {
      level = (level === 1 ? 0 : 1) as 0 | 1;
    }
    samples.push({ t: sampleTime, level });
    t += frameIntervalMs;
  }
  return samples;
}

describe('opticalCodec: clean signal', () => {
  it('round-trips a short message through encode -> chip stream -> decode', () => {
    const chips = encodeTransmission('hi');
    const result = decodeChipStream(chips);
    expect(result.status).toBe('success');
    expect(result.text).toBe('hi');
  });

  it('round-trips a longer message', () => {
    const msg = 'Blink sends this with nothing but light.';
    const chips = encodeTransmission(msg);
    const result = decodeChipStream(chips);
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });
});

describe('opticalCodec: simulated camera at 30fps', () => {
  it('decodes correctly with zero phase offset', () => {
    const msg = 'phone to phone';
    const chips = encodeTransmission(msg);
    const samples = simulateCameraSamples(chips, { fps: 30, phaseOffsetMs: 0 });
    const result = decodeFromSamples(samples);
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });

  it('decodes correctly even with an arbitrary phase offset (receiver started listening mid-chip)', () => {
    const msg = 'arbitrary phase test';
    const chips = encodeTransmission(msg);
    // Receiver started listening 37ms into a chip window, not aligned to sender.
    const samples = simulateCameraSamples(chips, { fps: 30, phaseOffsetMs: 37 });
    const result = decodeFromSamples(samples);
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });

  it('decodes correctly with jitter and light bit-flip noise thanks to FEC', () => {
    const msg = 'noisy room, still works';
    const chips = encodeTransmission(msg);
    const samples = simulateCameraSamples(chips, {
      fps: 30,
      phaseOffsetMs: 20,
      jitterMs: 5,
      flipProbability: 0.05,
    });
    const result = decodeFromSamples(samples);
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });
});

describe('opticalCodec: failure modes are explicit, never silent garbage', () => {
  it('reports no-sync for pure noise (no real transmission present)', () => {
    const noise: LevelSample[] = [];
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let t = 0; t < 3000; t += 33) {
      noise.push({ t, level: rand() > 0.5 ? 1 : 0 });
    }
    const result = decodeFromSamples(noise);
    expect(result.status).toBe('no-sync');
    expect(result.text).toBeUndefined();
  });

  it('reports checksum-fail (not success, not silent) when the payload is corrupted beyond FEC tolerance', () => {
    const msg = 'this message will be corrupted';
    const chips = encodeTransmission(msg);
    // Invert the entire back half of the data chips — a corruption far
    // beyond what a 3x repetition code can recover, guaranteeing the
    // reconstructed payload no longer matches its checksum.
    const corrupted = [...chips];
    const start = Math.floor(corrupted.length / 2);
    for (let i = start; i < corrupted.length; i++) {
      corrupted[i] = (corrupted[i] === 1 ? 0 : 1) as Chip;
    }
    const result = decodeChipStream(corrupted);
    expect(result.status).not.toBe('success');
  });
});
