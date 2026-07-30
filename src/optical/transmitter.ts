/**
 * transmitter.ts
 * Browser glue for sending: strobes the device torch if available, and
 * exposes a drift-corrected chip-schedule runner that a screen-flash UI
 * component can also drive (BLUEPRINT.md Section 7: desktop/laptop has no
 * torch, so the screen itself becomes the transmitter). The multi-block
 * grid + anchor squares described in Section 3/7 is Build Order step 6 —
 * not built yet; this is the single-block MVP fallback that step 6 will
 * extend, not replace.
 */

import type { Chip } from './opticalCodec';

export interface TorchController {
  setTorch: (on: boolean) => Promise<void>;
  stop: () => void;
  /** True if at least one setTorch() call has thrown/rejected. Lets the
   * caller notice a torch that *claimed* support but isn't actually
   * controllable, instead of silently strobing nothing for the whole
   * message (the original Android failure mode — see acquireTorch below). */
  hasFailed: () => boolean;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Try to acquire a rear-camera track with *actually working* torch control.
 *
 * Two real-world Android Chrome bugs this specifically works around:
 *  1. `getCapabilities().torch` can be declared `true` by the browser even
 *     though `applyConstraints({advanced:[{torch:true}]})` silently no-ops,
 *     UNLESS the track is attached to an active `<video>` element that is
 *     actually playing. Grabbing a raw MediaStreamTrack and immediately
 *     calling applyConstraints on it (the old code path) works on desktop
 *     Chrome but is unreliable on a lot of Android hardware.
 *  2. `applyConstraints` for `torch` can hang indefinitely on some devices
 *     instead of ever resolving/rejecting, which would previously freeze
 *     the whole send loop with no way to recover. Every torch call here is
 *     wrapped in a timeout so a bad call degrades instead of hanging.
 *
 * Resolves to null (never throws) if no camera exists, permission is
 * denied, or the track doesn't *provably* support torch — callers should
 * treat null as "fall back to screen flash."
 */
export async function acquireTorch(): Promise<TorchController | null> {
  if (!navigator.mediaDevices?.getUserMedia) return null;

  let stream: MediaStream | null = null;
  let sinkVideo: HTMLVideoElement | null = null;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
    });
    const track = stream.getVideoTracks()[0];
    const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;

    if (!capabilities || !('torch' in capabilities)) {
      track.stop();
      return null;
    }

    // Attach the track to a real, playing (but invisible) <video> sink.
    // On several Android Chrome versions the camera pipeline doesn't fully
    // spin up hardware controls like torch until something is actually
    // consuming the track — without this, applyConstraints({torch}) can
    // succeed as a promise while doing nothing to the physical LED.
    sinkVideo = document.createElement('video');
    sinkVideo.muted = true;
    sinkVideo.playsInline = true;
    sinkVideo.srcObject = stream;
    sinkVideo.style.position = 'fixed';
    sinkVideo.style.width = '1px';
    sinkVideo.style.height = '1px';
    sinkVideo.style.opacity = '0';
    sinkVideo.style.pointerEvents = 'none';
    document.body.appendChild(sinkVideo);
    await sinkVideo.play().catch(() => {});

    const rawSetTorch = async (on: boolean): Promise<void> => {
      // `torch` isn't in the standard MediaTrackConstraintSet TS type yet.
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
    };

    // Self-test: actually try turning the torch on, then off, and only
    // report torch support if both calls resolve within a sane time.
    // This is what stops a device that *claims* torch capability but
    // can't really drive it from silently pretending to send for the
    // whole message.
    try {
      await withTimeout(rawSetTorch(true), 1500);
      await sleep(120);
      await withTimeout(rawSetTorch(false), 1500);
    } catch {
      track.stop();
      sinkVideo.remove();
      return null;
    }

    let failed = false;
    return {
      setTorch: async (on: boolean) => {
        try {
          await withTimeout(rawSetTorch(on), 800);
        } catch {
          // A single missed toggle shouldn't kill the whole transmission —
          // the schedule keeps running on its own timing — but we do
          // remember it happened so the UI can tell the user the torch
          // stopped responding instead of just quietly finishing at 100%
          // with nothing having blinked.
          failed = true;
        }
      },
      hasFailed: () => failed,
      stop: () => {
        try {
          track.stop();
        } finally {
          sinkVideo?.remove();
        }
      },
    };
  } catch {
    stream?.getTracks().forEach((t) => t.stop());
    sinkVideo?.remove();
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Step through a chip schedule using wall-clock-anchored timing (each
 * chip's target time is computed from a single start timestamp, not
 * accumulated setTimeout delays) so scheduling jitter doesn't compound
 * over a long message. Medium-agnostic: onChip just gets told what level
 * to show and is responsible for actually driving the torch or the
 * screen.
 */
export async function runChipSchedule(
  chips: Chip[],
  halfBitMs: number,
  onChip: (level: 0 | 1, index: number, total: number) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const start = performance.now();
  for (let i = 0; i < chips.length; i++) {
    if (signal?.aborted) return;
    await onChip(chips[i], i, chips.length);
    const targetTime = start + (i + 1) * halfBitMs;
    const delay = targetTime - performance.now();
    if (delay > 0) await sleep(delay);
  }
}
