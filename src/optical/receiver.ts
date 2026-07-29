/**
 * receiver.ts
 * Browser glue for receiving: opens the camera, samples brightness of the
 * center of frame on every animation frame, adaptively thresholds it into
 * a binary level stream, and periodically hands the rolling sample buffer
 * to opticalCodec.decodeFromSamples. Implements the explicit state machine
 * BLUEPRINT.md Section 6 requires — the UI is never left without feedback.
 */

import { decodeFromSamples, HALF_BIT_MS, type LevelSample, type DecodeResult } from './opticalCodec';

export type ReceivePhase = 'idle' | 'requesting-permission' | 'syncing' | 'validating' | 'success' | 'failed';

export interface ReceiveStatus {
  phase: ReceivePhase;
  message: string;
}

export interface OpticalReceiverHandle {
  stop: () => void;
}

const SAMPLE_WINDOW_MS = 8000; // keep enough history to cover preamble + a reasonably long message
const DECODE_INTERVAL_MS = 250; // how often we attempt a decode against the rolling buffer
const BRIGHTNESS_HISTORY_MS = 1500; // window used for adaptive min/max thresholding

export interface StartReceiverOptions {
  timeoutMs?: number;
  onStatus: (status: ReceiveStatus) => void;
  onResult: (result: DecodeResult) => void;
}

export async function startOpticalReceiver(
  videoEl: HTMLVideoElement,
  opts: StartReceiverOptions,
): Promise<OpticalReceiverHandle> {
  const timeoutMs = opts.timeoutMs ?? 20000;
  let stopped = false;
  let stream: MediaStream | null = null;
  let rafId: number | null = null;

  opts.onStatus({ phase: 'requesting-permission', message: 'Requesting camera access…' });

  if (!navigator.mediaDevices?.getUserMedia) {
    opts.onStatus({ phase: 'failed', message: 'This browser has no camera API available.' });
    opts.onResult({ status: 'no-sync' });
    return { stop: () => {} };
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        frameRate: { ideal: 60, max: 120 },
      },
    });
  } catch {
    opts.onStatus({ phase: 'failed', message: 'Camera permission denied or unavailable.' });
    opts.onResult({ status: 'no-sync' });
    return { stop: () => {} };
  }

  videoEl.srcObject = stream;
  await videoEl.play().catch(() => {});

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const samples: LevelSample[] = [];
  const brightnessHistory: { t: number; brightness: number }[] = [];
  const startTime = performance.now();
  let lastDecodeAttempt = 0;
  let sawAnySync = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    stream?.getTracks().forEach((t) => t.stop());
  };

  const sampleBrightness = (): number => {
    if (!ctx || videoEl.readyState < 2) return -1;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    // Sample the center 50% box — the region the user is expected to point
    // at the sender's flashlight/screen.
    const boxSize = Math.floor(canvas.width * 0.5);
    const offset = Math.floor((canvas.width - boxSize) / 2);
    const frame = ctx.getImageData(offset, offset, boxSize, boxSize).data;
    let total = 0;
    let count = 0;
    for (let i = 0; i < frame.length; i += 4) {
      // Perceptual luma approximation.
      total += 0.299 * frame[i] + 0.587 * frame[i + 1] + 0.114 * frame[i + 2];
      count++;
    }
    return count > 0 ? total / count : -1;
  };

  const tick = () => {
    if (stopped) return;
    const now = performance.now();
    const elapsed = now - startTime;

    const brightness = sampleBrightness();
    if (brightness >= 0) {
      brightnessHistory.push({ t: elapsed, brightness });
      while (brightnessHistory.length > 0 && elapsed - brightnessHistory[0].t > BRIGHTNESS_HISTORY_MS) {
        brightnessHistory.shift();
      }

      let min = Infinity;
      let max = -Infinity;
      for (const s of brightnessHistory) {
        if (s.brightness < min) min = s.brightness;
        if (s.brightness > max) max = s.brightness;
      }
      // Not enough contrast yet to say anything meaningful — treat as 0
      // rather than fabricate a level from noise.
      const level: 0 | 1 = max - min > 8 ? (brightness > (min + max) / 2 ? 1 : 0) : 0;

      samples.push({ t: elapsed, level });
      while (samples.length > 0 && elapsed - samples[0].t > SAMPLE_WINDOW_MS) {
        samples.shift();
      }
    }

    if (elapsed - lastDecodeAttempt > DECODE_INTERVAL_MS && samples.length > 10) {
      lastDecodeAttempt = elapsed;
      const result = decodeFromSamples(samples, HALF_BIT_MS);

      if (result.status === 'success') {
        opts.onStatus({ phase: 'success', message: 'Message received.' });
        opts.onResult(result);
        stop();
        return;
      }
      if (result.status === 'checksum-fail') {
        sawAnySync = true;
        opts.onStatus({
          phase: 'validating',
          message: 'Signal found, but the checksum doesn\u2019t match — still listening…',
        });
      } else if (!sawAnySync) {
        opts.onStatus({ phase: 'syncing', message: 'Listening for a signal…' });
      }
    }

    if (elapsed > timeoutMs) {
      opts.onStatus({
        phase: 'failed',
        message: sawAnySync
          ? 'Signal kept arriving corrupted. Try holding steadier or moving closer.'
          : 'No signal found. Try moving closer or aiming at the sender.',
      });
      opts.onResult({ status: sawAnySync ? 'checksum-fail' : 'no-sync' });
      stop();
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  opts.onStatus({ phase: 'syncing', message: 'Listening for a signal…' });
  rafId = requestAnimationFrame(tick);

  return { stop };
}
