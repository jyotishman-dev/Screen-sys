// The fallback recorder, for browsers without the worker path (see
// compositor.ts): MediaRecorder on the canvas's live stream plus the mic.
// Only mic audio is mixed in, not system/tab audio — MediaRecorder's
// handling of multiple audio tracks is inconsistent across browsers.
//
// The canvas stream is created with captureStream(0), i.e. no capture
// clock of its own: the compositor pushes a frame (requestFrame) right
// after it finishes drawing one. Each recorded frame is therefore exactly
// one finished draw, stamped when it was drawn — instead of the browser
// sampling the canvas at 30 fps on its own schedule, which could grab the
// same frame twice or miss one whenever the two clocks drifted.
//
// Prefers MP4 (H.264/AAC) where MediaRecorder can encode it, else WebM —
// feature-detected via isTypeSupported, never assumed. Chunks are buffered
// in IndexedDB (chunk-store.ts), so a long recording doesn't grow the
// tab's memory for its whole duration.

import { createChunkStore } from "@/lib/recording/chunk-store";
import { AUDIO_BITS_PER_SECOND, VIDEO_BITS_PER_SECOND } from "@/lib/recording/quality";

/** A recording in progress — it's already running once you have one. */
export interface RecorderHandle {
  pause: () => void;
  resume: () => void;
  /** Stops recording and resolves with the finished video blob. */
  stop: () => Promise<Blob>;
  /** "mp4" or "webm", matching whatever container was actually used. */
  readonly fileExtension: "mp4" | "webm";
}

const MIME_TYPE_CANDIDATES = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=h264,aac",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function pickSupportedMimeType(): string | undefined {
  return MIME_TYPE_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

/** Starts recording `canvas` (+ mic). Call the returned `pushFrame` after
 * every draw — that's what puts frames into the recording. */
export function startMediaRecorder(
  canvas: HTMLCanvasElement,
  micStream: MediaStream | null
): { handle: RecorderHandle; pushFrame: () => void } {
  const outputStream = canvas.captureStream(0);
  const videoTrack = outputStream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  // Hint that this is mostly screen content: encoders that honour it keep
  // resolution (sharp text) over frame rate when they have to compromise.
  if (videoTrack) videoTrack.contentHint = "detail";
  micStream?.getAudioTracks().forEach((track) => outputStream.addTrack(track));

  const mimeType = pickSupportedMimeType();
  const fileExtension: "mp4" | "webm" = mimeType?.startsWith("video/mp4") ? "mp4" : "webm";
  const blobType = mimeType?.split(";")[0] ?? "video/webm";

  const mediaRecorder = new MediaRecorder(outputStream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  });
  const chunkStore = createChunkStore();

  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) void chunkStore.add(event.data);
  };

  async function assembleAndClear(): Promise<Blob> {
    const parts = await chunkStore.readAllInOrder();
    const blob = new Blob(parts, { type: blobType });
    await chunkStore.clear();
    return blob;
  }

  let resolveStop: ((blob: Blob) => void) | null = null;
  mediaRecorder.onstop = () => {
    void assembleAndClear().then((blob) => resolveStop?.(blob));
  };

  mediaRecorder.start(250); // flush a chunk every 250ms

  return {
    pushFrame: () => {
      if (mediaRecorder.state === "recording") videoTrack?.requestFrame();
    },
    handle: {
      fileExtension,
      pause: () => mediaRecorder.pause(),
      resume: () => mediaRecorder.resume(),
      stop: () =>
        new Promise<Blob>((resolve) => {
          if (mediaRecorder.state === "inactive") {
            void assembleAndClear().then(resolve);
            return;
          }
          resolveStop = resolve;
          mediaRecorder.stop();
        }),
    },
  };
}
