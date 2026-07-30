/**
 * receiver.ts
 * Browser glue for receiving: opens the camera, samples brightness of the
 * center of frame on every animation frame, adaptively thresholds it into
 * a binary level stream, and periodically hands the rolling sample buffer
 * to opticalCodec.decodeFromSamples. Implements the explicit state machine
 * BLUEPRINT.md Section 6 requires — the UI is never left without feedback.
 *
 * IMPORTANT: the sample buffer must retain the *entire* transmission, not
 * a short rolling window. It previously kept only the last 8 seconds —
 * which sounds generous but isn't: the fixed 8-byte header alone (before
 * any actual message content) takes ~38 seconds to strobe once the 3x
 * repetition FEC and Manchester's 2x expansion are applied, so an 8s
 * window was discarding the start of every transmission long before the
 * end of it ever arrived. decodeFromSamples was therefore never once
 * looking at a complete signal in real use, even though the pure-codec
 * unit tests (which hand it a full sample array directly, bypassing this
 * live-capture buffer entirely) always passed.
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

const DECODE_INTERVAL_MS = 250; // how often we attempt a decode against the rolling buffer
const BRIGHTNESS_HISTORY_MS = 1500; // window used for adaptive min/max thresholding

export interface StartReceiverOptions {
  /** Hard cap on total listening time, regardless of activity. Needs to be
   * generous: even a tiny message has a fixed ~38s of protocol overhead
   * (8-byte header + 3x FEC + Manchester) before any payload chips at all,
   * so anything under ~60s will cut off real, in-progress transmissions. */
  timeoutMs?: number;
  /** If nothing that looks like a toggling light signal has been seen at
   * all by this point, give up early instead of waiting out the full
   * timeoutMs — this is what actually keeps "camera pointed at a wall"
   * from taking a full minute-plus to report failure. */
  noActivityTimeoutMs?: number;
  onStatus: (status: ReceiveStatus) => void;
  onResult: (result: DecodeResult) => void;
}

export async function startOpticalReceiver(
  videoEl: HTMLVideoElement,
  opts: StartReceiverOptions,
): Promise<OpticalReceiverHandle> {
  // Previously 20000 — far shorter than a real transmission ever takes
  // (see the comment on timeoutMs above), which is why the receiver was
  // bailing out at a fixed point instead of failing dependent on message
  // length. 90s comfortably covers short-to-medium messages; the person
  // can always hit Stop early if they know it's not working.
  const timeoutMs = opts.timeoutMs ?? 90000;
  const noActivityTimeoutMs = opts.noActivityTimeoutMs ?? 15000;
  // The sample buffer now retains everything captured for the entire
  // listening session (bounded by timeoutMs), not a fixed short window —
  // see the top-of-file note on why a short rolling window silently made
  // every real transmission undecodable regardless of any other fix.
  const sampleWindowMs = timeoutMs + 2000;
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
    // Asking for up to 120fps was actually counterproductive: most rear
    // cameras don't support it, and asking for a range the hardware can't
    // hit makes some Android devices fall back to a browser-chosen default
    // that can be *lower* than plain 30fps, or renegotiate mid-stream. 30
    // is realistic and broadly supported, and still gives ~3 samples per
    // 100ms chip, which is all the decoder needs.
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        frameRate: { ideal: 30 },
      },
    });
  } catch {
    opts.onStatus({ phase: 'failed', message: 'Camera permission denied or unavailable.' });
    opts.onResult({ status: 'no-sync' });
    return { stop: () => {} };
  }

  // Best-effort: explicitly request continuous auto-exposure/focus/white-
  // balance. Some Android camera stacks default a getUserMedia track to a
  // single-shot ("once") exposure lock taken at stream start, before the
  // sender's light is even in frame — once locked like that, a bright
  // light entering later reads as badly overexposed for the rest of the
  // session, which is a big part of why the receiver frame can look like
  // it "goes blank." Forcing continuous mode keeps the camera re-metering
  // instead of freezing on that first, wrong exposure. Not all browsers
  // expose these controls; this is deliberately silent-fail.
  const track = stream.getVideoTracks()[0];
  const lockAutoAdjustments = async () => {
    const caps = track.getCapabilities?.() as (MediaTrackCapabilities & Record<string, unknown>) | undefined;
    const advanced: Record<string, unknown>[] = [];
    if (caps && 'exposureMode' in caps) advanced.push({ exposureMode: 'continuous' });
    if (caps && 'whiteBalanceMode' in caps) advanced.push({ whiteBalanceMode: 'continuous' });
    if (caps && 'focusMode' in caps) advanced.push({ focusMode: 'continuous' });
    if (advanced.length === 0) return;
    try {
      await track.applyConstraints({ advanced: advanced as MediaTrackConstraintSet[] });
    } catch {
      // Not supported on this device/browser — fine, auto mode continues.
    }
  };
  void lockAutoAdjustments();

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
  // How long the frame has shown essentially no brightness variation —
  // either a blown-out white frame (light source too close/direct) or a
  // crushed black one (camera hasn't recovered from the last flash yet).
  // Either way the decoder has nothing to work with, and the difference
  // between "no signal present" and "signal present but frame is blank"
  // is exactly the diagnosis a user staring at a black preview needs.
  let flatSinceMs: number | null = null;
  const FLAT_VARIANCE_THRESHOLD = 4;
  const FLAT_REPORT_AFTER_MS = 2500;
  // Tracks whether the brightness level has ever actually toggled — a
  // camera pointed at a static wall never will. This is what lets us fail
  // fast on "nothing is happening" while still giving a real, in-progress
  // transmission the full timeoutMs to complete.
  let lastLevel: 0 | 1 | null = null;
  let sawAnyToggle = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    stream?.getTracks().forEach((t) => t.stop());
  };

  const sampleBrightness = (): number => {
    if (!ctx || videoEl.readyState < 2) return -1;
    try {
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      // Sample the center 50% box — the region the user is expected to
      // point at the sender's flashlight/screen.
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
    } catch {
      // Camera can throw transiently while the browser is still
      // renegotiating settings (e.g. right after an exposure/torch
      // constraint change) — treat as "no sample this frame" rather than
      // crashing the whole receive loop.
      return -1;
    }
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
      const variance = max - min;
      // Not enough contrast yet to say anything meaningful — treat as 0
      // rather than fabricate a level from noise.
      const level: 0 | 1 = variance > 8 ? (brightness > (min + max) / 2 ? 1 : 0) : 0;

      if (variance < FLAT_VARIANCE_THRESHOLD) {
        if (flatSinceMs === null) flatSinceMs = elapsed;
      } else {
        flatSinceMs = null;
      }

      if (lastLevel !== null && lastLevel !== level) sawAnyToggle = true;
      lastLevel = level;

      samples.push({ t: elapsed, level });
      while (samples.length > 0 && elapsed - samples[0].t > sampleWindowMs) {
        samples.shift();
      }
    }

    if (!sawAnySync && flatSinceMs !== null && elapsed - flatSinceMs > FLAT_REPORT_AFTER_MS) {
      const isDark = brightnessHistory.length > 0 && brightnessHistory[brightnessHistory.length - 1].brightness < 60;
      opts.onStatus({
        phase: 'syncing',
        message: isDark
          ? 'Camera view looks dark — make sure the sender is actually flashing and in frame.'
          : 'Camera view looks washed out — move the sender\u2019s light back a little so the frame isn\u2019t fully blown out.',
      });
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

    if (!sawAnyToggle && elapsed > noActivityTimeoutMs) {
      opts.onStatus({
        phase: 'failed',
        message: 'No signal found. Try moving closer or aiming at the sender.',
      });
      opts.onResult({ status: 'no-sync' });
      stop();
      return;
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
