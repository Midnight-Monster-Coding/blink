/**
 * capabilities.ts
 * Feature detection with graceful fallback, per BLUEPRINT.md Section 6
 * non-negotiable: check camera/torch support *before* offering a mode, and
 * tell the user why a fallback is happening rather than failing silently.
 */

export interface LightCapabilities {
  hasCamera: boolean;
  hasTorch: boolean | 'unknown'; // torch support can only be confirmed after a permission prompt
}

export function hasCameraApi(): boolean {
  return !!navigator.mediaDevices?.getUserMedia;
}

/**
 * Torch support can't be known without actually requesting the camera
 * (browsers don't expose it pre-permission), so this is 'unknown' until
 * the sender flow acquires a track and checks. UI copy should read
 * accordingly: "Checking for flashlight…" rather than a hard yes/no.
 */
export function getLightCapabilities(): LightCapabilities {
  return {
    hasCamera: hasCameraApi(),
    hasTorch: hasCameraApi() ? 'unknown' : false,
  };
}
