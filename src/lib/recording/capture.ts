// Requests the raw media streams. Kept separate from compositor.ts
// (drawing) and recorder.ts (encoding) so each piece is independently
// testable.
//
// Camera + mic and the screen share are requested at different times:
//
// - Camera + mic as soon as the page loads (see use-screen-recording.ts),
//   so the face cam is live in the preview while the frame, layout and
//   background are being set up. getUserMedia may be called without a
//   click, so this can happen straight away.
// - The screen share only on a click. getDisplayMedia *requires* a user
//   gesture (transient activation); browsers reject it outright on page
//   load, so it can't be asked for automatically.

export interface DeviceStreams {
  /** null if there's no camera, or the user denied permission — screen-only recording still works. */
  webcamStream: MediaStream | null;
  /** null if there's no mic, or the user denied permission — recording is just silent. */
  micStream: MediaStream | null;
}

const VIDEO_CONSTRAINTS: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 } };

export function devicesSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
}

/**
 * Camera + mic, asked for together in one prompt where possible. If that
 * fails (one of the two missing or blocked), each is tried on its own so a
 * missing webcam doesn't also cost the user their mic, or vice versa.
 *
 * Both are always captured even if the user then toggles them off: a
 * MediaRecorder doesn't reliably pick up tracks added after it starts, so
 * "turn the camera/mic on" has to mean re-enabling an already-captured
 * track (instant, well-supported) rather than requesting a fresh one.
 */
export async function getCameraAndMic(): Promise<DeviceStreams> {
  if (!devicesSupported()) return { webcamStream: null, micStream: null };
  try {
    const combined = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS, audio: true });
    return {
      webcamStream: new MediaStream(combined.getVideoTracks()),
      micStream: new MediaStream(combined.getAudioTracks()),
    };
  } catch {
    const [webcamStream, micStream] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS }).catch(() => null),
      navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null),
    ]);
    return { webcamStream, micStream };
  }
}

/** The screen share. Must be called from a click handler (see above). */
export async function startScreenShare(): Promise<MediaStream> {
  // Screen capture (getDisplayMedia) isn't implemented at all on most
  // mobile browsers (iOS Safari, and most Android browsers) — it's a
  // platform limitation, not something we can feature-test our way around
  // once the call is already made. Check up front and fail with a message
  // that actually explains what's going on, instead of letting a raw
  // "getDisplayMedia is not a function" TypeError bubble up to the UI.
  if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") {
    throw new Error(
      "Screen recording isn't supported on this browser or device. Try a desktop browser like Chrome or Edge."
    );
  }

  // `displaySurface: "monitor"` is a hint some browsers use to default the
  // share picker to "Entire Screen" instead of a tab/window — it reduces
  // (doesn't guarantee against) users accidentally sharing the very tab
  // that's recording, which causes an infinite hall-of-mirrors effect.
  return navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 30, displaySurface: "monitor" },
    audio: false,
  });
}

export function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}
