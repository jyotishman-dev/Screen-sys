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

// Anti-flicker. Indoor lights pulse at twice the mains frequency (100 Hz
// on 50 Hz power, 120 Hz on 60 Hz). If the camera's exposure isn't a whole
// number of those pulses, each frame catches a different brightness and
// the picture flickers or bands. Browsers can't set a webcam's power-line
// frequency (OBS can, through the driver), so the next best thing is a
// frame rate that divides evenly: 25 fps (40 ms frames) on 50 Hz power,
// 30 fps on 60 Hz. `resizeMode: "none"` asks for a mode the camera really
// produces — otherwise Chrome may just drop every sixth frame from a
// 30 fps stream, which leaves the exposure (and the flicker) unchanged.
// If the camera has no native 25 fps mode, it simply stays on 30.
//
// Mains frequency is guessed from the time zone: most of the Americas,
// South Korea, Taiwan, the Philippines and Saudi Arabia are 60 Hz; nearly
// everywhere else is 50 Hz.
const SIXTY_HZ_ZONE = /^(America\/(?!Argentina|Santiago|Montevideo|Asuncion|La_Paz|Punta_Arenas)|US\/|Canada\/|Pacific\/Honolulu|Asia\/(Seoul|Taipei|Manila|Riyadh))/;

function preferredCameraFrameRate(): number {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    return SIXTY_HZ_ZONE.test(zone) ? 30 : 25;
  } catch {
    return 30;
  }
}

function videoConstraints(): MediaTrackConstraints {
  return {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: preferredCameraFrameRate() },
    resizeMode: "none",
  } as MediaTrackConstraints;
}

function markAsMotion(stream: MediaStream | null) {
  stream?.getVideoTracks().forEach((track) => (track.contentHint = "motion"));
  return stream;
}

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
    const combined = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(), audio: true });
    return {
      webcamStream: markAsMotion(new MediaStream(combined.getVideoTracks())),
      micStream: new MediaStream(combined.getAudioTracks()),
    };
  } catch {
    const [webcamStream, micStream] = await Promise.all([
      navigator.mediaDevices
        .getUserMedia({ video: videoConstraints() })
        .then(markAsMotion)
        .catch(() => null),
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
  // Capped at 1080p30: the recording is 1920×1080, so anything bigger is
  // wasted work. Without a cap a high-DPI laptop (2560×1600, 2880×1800…)
  // shares at its full native resolution — 2–4× the pixels to copy and
  // shrink on every single frame, which was the biggest source of
  // stutter on slower machines. `max` scales the capture down at the
  // source, keeping its aspect ratio.
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 30, max: 30 },
      displaySurface: "monitor",
    },
    audio: false,
  });
  // Screens are mostly text: keep resolution over frame rate under load.
  stream.getVideoTracks().forEach((track) => (track.contentHint = "detail"));
  return stream;
}

/** The camera's actual frame rate (what the compositor should tick at, so
 * each camera frame is drawn exactly once), or `fallback` without one. */
export function streamFrameRate(stream: MediaStream | null, fallback = 30): number {
  const fps = stream?.getVideoTracks()[0]?.getSettings().frameRate;
  if (!fps || !Number.isFinite(fps)) return fallback;
  return Math.min(60, Math.max(15, Math.round(fps)));
}

export function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}
