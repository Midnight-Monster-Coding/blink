import { describe, it, expect } from 'vitest';
import { encodeTransmission, decodeFromSamples } from '../soundCodec';
import { FragmentAssemblyBuffer } from '../fragmentation';

const SAMPLE_RATE = 48000;

/** Deterministic pseudo-random generator so tests are reproducible. */
function makeRand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

/** Simulate a mic picking up the transmitted waveform with added noise and
 * an arbitrary amount of leading silence (receiver started listening
 * before the sender began, same as real life). */
function simulateMic(waveform: Float64Array, opts: { noise?: number; leadingSilenceMs?: number; seed?: number } = {}) {
  const noise = opts.noise ?? 0;
  const leadingSilence = Math.round(((opts.leadingSilenceMs ?? 300) * SAMPLE_RATE) / 1000);
  const rand = makeRand(opts.seed ?? 1);

  const out = new Float64Array(leadingSilence + waveform.length);
  for (let i = 0; i < waveform.length; i++) {
    out[leadingSilence + i] = waveform[i] + (rand() - 0.5) * 2 * noise;
  }
  return out;
}

describe('soundCodec: clean signal', () => {
  it('round-trips a short message', () => {
    const waveform = encodeTransmission('hi', SAMPLE_RATE);
    const samples = simulateMic(waveform);
    const result = decodeFromSamples(samples, SAMPLE_RATE, new FragmentAssemblyBuffer());
    expect(result.status).toBe('success');
    expect(result.text).toBe('hi');
  });

  it('round-trips a longer sentence', () => {
    const msg = 'Blink sends this with nothing but sound.';
    const waveform = encodeTransmission(msg, SAMPLE_RATE);
    const samples = simulateMic(waveform);
    const result = decodeFromSamples(samples, SAMPLE_RATE, new FragmentAssemblyBuffer());
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });
});

describe('soundCodec: noisy channel', () => {
  it('still decodes correctly with light background noise, thanks to FEC + equalization', () => {
    const msg = 'noisy room, still works';
    const waveform = encodeTransmission(msg, SAMPLE_RATE);
    // Note on calibration: the forward FFT (unnormalized, FFT_SIZE=1024)
    // coherently sums noise energy across all 1024 time-domain samples
    // into each of the ~64 active bins, so bin-domain noise stdev scales
    // with sqrt(FFT_SIZE) relative to time-domain noise amplitude. 0.01 is
    // audible background hiss relative to the signal's ~0.28 RMS — well
    // past "silent room" — while staying inside what repetition FEC +
    // per-subcarrier equalization can still recover here.
    const samples = simulateMic(waveform, { noise: 0.01, leadingSilenceMs: 180 });
    const result = decodeFromSamples(samples, SAMPLE_RATE, new FragmentAssemblyBuffer());
    expect(result.status).toBe('success');
    expect(result.text).toBe(msg);
  });
});

describe('soundCodec: fragmentation for long messages', () => {
  it('splits a long message into multiple bursts and reassembles it on decode', () => {
    const msg = 'A'.repeat(400) + ' — a message long enough that it will not fit in a single OFDM burst.';
    const waveform = encodeTransmission(msg, SAMPLE_RATE);
    const samples = simulateMic(waveform, { leadingSilenceMs: 100 });

    const assembly = new FragmentAssemblyBuffer();
    let remaining = samples;
    let finalText: string | undefined;
    let guard = 0;

    // Simulate the receiver's real loop: decode, drop consumed samples,
    // repeat until every fragment has been reassembled or we give up.
    while (guard++ < 50) {
      const result = decodeFromSamples(remaining, SAMPLE_RATE, assembly);
      if (result.consumedSamples > 0) remaining = remaining.slice(result.consumedSamples);
      if (result.status === 'success') {
        finalText = result.text;
        break;
      }
      if (result.status === 'no-sync') break;
    }

    expect(finalText).toBe(msg);
  });
});

describe('soundCodec: failure modes are explicit, never silent garbage', () => {
  it('reports no-sync for pure noise (no real transmission present)', () => {
    const rand = makeRand(9);
    const noise = new Float64Array(SAMPLE_RATE * 1); // 1s of noise
    for (let i = 0; i < noise.length; i++) noise[i] = (rand() - 0.5) * 2;
    const result = decodeFromSamples(noise, SAMPLE_RATE, new FragmentAssemblyBuffer());
    expect(result.status).toBe('no-sync');
    expect(result.text).toBeUndefined();
  });

  it('reports checksum-fail (not success) when data symbols are corrupted beyond FEC tolerance', () => {
    const msg = 'this message will be corrupted';
    const waveform = encodeTransmission(msg, SAMPLE_RATE);
    const samples = simulateMic(waveform, { leadingSilenceMs: 100 });

    // Blast heavy noise over the back half of the transmission — far
    // beyond what a 3x repetition code can recover.
    const corrupted = samples.slice();
    const rand = makeRand(3);
    for (let i = Math.floor(corrupted.length / 2); i < corrupted.length; i++) {
      corrupted[i] += (rand() - 0.5) * 6;
    }

    const result = decodeFromSamples(corrupted, SAMPLE_RATE, new FragmentAssemblyBuffer());
    expect(result.status).not.toBe('success');
  });
});