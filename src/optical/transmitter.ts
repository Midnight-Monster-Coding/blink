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
}

/**
 * Try to acquire a rear-camera track with torch control. Resolves to null
 * (never throws) if no camera exists, permission is denied, or the track
 * doesn't expose a `torch` capability (e.g. iOS Safari — see BLUEPRINT.md
 * Section 7) — callers should treat null as "fall back to screen flash."
 */
export async function acquireTorch(): Promise<TorchController | null> {
  if (!navigator.mediaDevices?.getUserMedia) return null;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
    });
    const track = stream.getVideoTracks()[0];
    const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;

    if (!capabilities || !('torch' in capabilities)) {
      track.stop();
      return null;
    }

    return {
      setTorch: async (on: boolean) => {
        try {
          // `torch` isn't in the standard MediaTrackConstraintSet TS type yet.
          await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
        } catch {
          // Best-effort — the schedule keeps running on its own timing
          // regardless of whether any individual constraint call succeeded.
        }
      },
      stop: () => track.stop(),
    };
  } catch {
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
