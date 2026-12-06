// The compositor worker — the fast path (see compositor.ts for how it's
// chosen). It owns the preview canvas (transferred here as an
// OffscreenCanvas), reads the camera and screen as VideoFrames and the mic
// as AudioData (streams handed over from the page's
// MediaStreamTrackProcessors), draws every frame with SceneRenderer, and
// while recording, encodes each frame right after drawing it
// (encoding.ts).
//
// None of that runs on the page's main thread any more, so React
// re-renders, the mic meter, layout work or a busy page can't make the
// recording stutter — the same split OBS has between its UI and its
// render/encode threads. Timers in a worker also aren't throttled when the
// tab is in the background.

import { WebCodecsRecorder } from "@/lib/recording/encoding";
import { SceneRenderer, type FrameSource, type SceneSettings } from "@/lib/recording/scene-renderer";

export type WorkerInMessage =
  | { type: "init"; canvas: OffscreenCanvas; fps: number }
  | { type: "scene"; patch: Partial<SceneSettings> }
  | { type: "background-image"; image: ImageBitmap | null }
  | { type: "screen"; readable: ReadableStream<VideoFrame> | null }
  | { type: "webcam"; readable?: ReadableStream<VideoFrame> | null; visible: boolean }
  | {
      type: "mic";
      readable: ReadableStream<AudioData> | null;
      sampleRate: number;
      numberOfChannels: number;
    }
  | { type: "fps"; fps: number }
  | { type: "run"; running: boolean }
  | { type: "record-start"; id: number }
  | { type: "record-pause" }
  | { type: "record-resume" }
  | { type: "record-stop"; id: number };

export type WorkerOutMessage =
  | { type: "record-started"; id: number; fileExtension: "mp4" | "webm"; mimeType: string }
  | { type: "record-stopped"; id: number; blob: Blob; droppedFrames: number }
  | { type: "record-error"; id: number; message: string };

// Typed by hand: pulling in the "webworker" lib would clash with the DOM
// lib the rest of the project compiles against.
const scope = self as unknown as {
  postMessage(message: WorkerOutMessage): void;
  onmessage: ((event: MessageEvent<WorkerInMessage>) => void) | null;
};
const renderer = new SceneRenderer();

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let fps = 30;
let running = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;
let nextFrameAt = 0;

let screenFrame: VideoFrame | null = null;
let screenAttached = false;
let webcamFrame: VideoFrame | null = null;
let webcamVisible = false;
let micFormat: { sampleRate: number; numberOfChannels: number } | null = null;

// Each incoming stream gets a token; a reader whose token is stale (the
// stream was replaced or detached) stops and releases its frames.
const streamTokens = { screen: 0, webcam: 0, mic: 0 };
const readers: Partial<Record<keyof typeof streamTokens, ReadableStreamDefaultReader<VideoFrame | AudioData>>> = {};

let recorder: WebCodecsRecorder | null = null;
let recorderStarting = false;

function post(message: WorkerOutMessage) {
  scope.postMessage(message);
}

function asSource(frame: VideoFrame | null): FrameSource | null {
  return frame ? { image: frame, width: frame.displayWidth, height: frame.displayHeight } : null;
}

/** Draw, then (if recording) hand that exact frame to the encoder. */
function renderFrame(now: number) {
  if (!ctx || !canvas) return;
  const screen = screenAttached ? (asSource(screenFrame) ?? "pending") : null;
  const webcam = webcamVisible ? asSource(webcamFrame) : null;
  renderer.render(ctx, canvas.width, canvas.height, screen, webcam, now);
  recorder?.captureFrame(now);
}

/** A drift-corrected frame clock: each frame is scheduled against an
 * absolute target time, so small timer delays don't accumulate, and if a
 * frame runs badly late the clock skips ahead rather than bunching up. */
function loop() {
  loopTimer = null;
  if (!running) return;
  const now = performance.now();
  renderFrame(now);
  const interval = 1000 / fps;
  nextFrameAt += interval;
  if (nextFrameAt < now) nextFrameAt = now + interval;
  loopTimer = setTimeout(loop, Math.max(0, nextFrameAt - performance.now()));
}

function setRunning(next: boolean) {
  running = next;
  if (running && loopTimer === null) {
    nextFrameAt = performance.now();
    loop();
  } else if (!running && loopTimer !== null) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
}

async function pump<T extends VideoFrame | AudioData>(
  kind: keyof typeof streamTokens,
  readable: ReadableStream<T>,
  onChunk: (chunk: T) => void
) {
  const token = ++streamTokens[kind];
  void readers[kind]?.cancel().catch(() => {});
  const reader = readable.getReader();
  readers[kind] = reader as ReadableStreamDefaultReader<VideoFrame | AudioData>;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (token !== streamTokens[kind]) {
        value.close();
        break;
      }
      onChunk(value);
    }
  } catch {
    // The track ended or the stream was cancelled.
  } finally {
    if (token === streamTokens[kind]) {
      if (kind === "screen") replaceScreenFrame(null);
      if (kind === "webcam") replaceWebcamFrame(null);
    }
    reader.releaseLock();
  }
}

function replaceScreenFrame(frame: VideoFrame | null) {
  screenFrame?.close();
  screenFrame = frame;
}

function replaceWebcamFrame(frame: VideoFrame | null) {
  webcamFrame?.close();
  webcamFrame = frame;
}

function detach(kind: keyof typeof streamTokens) {
  streamTokens[kind]++;
  void readers[kind]?.cancel().catch(() => {});
  delete readers[kind];
}

async function startRecording(id: number) {
  if (!canvas || recorder || recorderStarting) {
    post({ type: "record-error", id, message: "A recording is already running." });
    return;
  }
  recorderStarting = true;
  try {
    const created = await WebCodecsRecorder.create({ canvas, fps, audio: micFormat, now: performance.now() });
    if (!created) throw new Error("This browser can't encode video here.");
    recorder = created;
    post({ type: "record-started", id, fileExtension: created.fileExtension, mimeType: created.mimeType });
  } catch (err) {
    post({ type: "record-error", id, message: err instanceof Error ? err.message : String(err) });
  } finally {
    recorderStarting = false;
  }
}

async function stopRecording(id: number) {
  const current = recorder;
  recorder = null;
  if (!current) {
    post({ type: "record-error", id, message: "No recording is running." });
    return;
  }
  try {
    const blob = await current.stop();
    post({ type: "record-stopped", id, blob, droppedFrames: current.droppedFrames });
  } catch (err) {
    post({ type: "record-error", id, message: err instanceof Error ? err.message : String(err) });
  }
}

scope.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "init":
      canvas = msg.canvas;
      // Opaque: every frame paints the whole canvas, so there's nothing to
      // blend against — this lets the browser skip alpha work.
      ctx = canvas.getContext("2d", { alpha: false });
      fps = msg.fps;
      break;
    case "scene":
      renderer.update(msg.patch);
      break;
    case "background-image":
      renderer.setBackgroundImage(msg.image);
      break;
    case "screen":
      if (msg.readable) {
        screenAttached = true;
        void pump("screen", msg.readable, (frame) => replaceScreenFrame(frame));
      } else {
        screenAttached = false;
        detach("screen");
        replaceScreenFrame(null);
      }
      break;
    case "webcam":
      if (msg.readable) void pump("webcam", msg.readable, (frame) => replaceWebcamFrame(frame));
      else if (msg.readable === null) {
        detach("webcam");
        replaceWebcamFrame(null);
      }
      if (msg.visible && !webcamVisible) renderer.restartWebcamWarmup();
      webcamVisible = msg.visible;
      break;
    case "mic":
      if (msg.readable) {
        micFormat = { sampleRate: msg.sampleRate, numberOfChannels: msg.numberOfChannels };
        void pump("mic", msg.readable, (data) => {
          if (recorder) recorder.addAudio(data, performance.now());
          else data.close();
        });
      } else {
        micFormat = null;
        detach("mic");
      }
      break;
    case "fps":
      fps = msg.fps;
      break;
    case "run":
      setRunning(msg.running);
      break;
    case "record-start":
      void startRecording(msg.id);
      break;
    case "record-pause":
      recorder?.pause(performance.now());
      break;
    case "record-resume":
      recorder?.resume(performance.now());
      break;
    case "record-stop":
      void stopRecording(msg.id);
      break;
  }
};
