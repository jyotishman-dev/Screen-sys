// The compositor: keeps drawing the scene (background, screen share, face
// cam — see scene-renderer.ts) onto the preview canvas, and records it.
// Two implementations behind one interface, picked once per canvas:
//
// - WorkerCompositor (the fast path — Chrome, Edge and other Chromium
//   browsers): the canvas is handed to a worker as an OffscreenCanvas; the
//   camera, screen and mic go there as streams of frames; drawing and
//   WebCodecs encoding (hardware H.264 where available) all happen off the
//   main thread. See compositor.worker.ts and encoding.ts.
// - MainThreadCompositor (everything else — Firefox, Safari): draws on
//   the page from <video> elements, ticked by a timer inside a tiny
//   worker (page timers get throttled in background tabs), and records
//   with MediaRecorder (recorder.ts), pushing exactly one frame per draw.
//
// Both run the frame clock at the camera's own frame rate (setFrameRate),
// so every face-cam frame is drawn exactly once instead of every sixth
// one being repeated (25 fps camera on a 30 fps clock).

import type { BackgroundImage } from "@/lib/recording/background";
import { startMediaRecorder, type RecorderHandle } from "@/lib/recording/recorder";
import { SceneRenderer, type ScreenInput, type SceneSettings } from "@/lib/recording/scene-renderer";
import type { WorkerInMessage, WorkerOutMessage } from "@/lib/recording/compositor.worker";

export type { ScreenCrop, SceneSettings } from "@/lib/recording/scene-renderer";
export type { RecorderHandle } from "@/lib/recording/recorder";

export const DEFAULT_FPS = 30;

export interface SceneCompositor {
  /** True when the compositor draws from the <video> elements (fallback
   * path), so the caller needs to play them; the worker path reads the
   * MediaStreams directly and leaves them idle. */
  readonly usesVideoElements: boolean;
  update(patch: Partial<SceneSettings>): void;
  /** The decoded picture for an `image` background (null until loaded). */
  setBackgroundImage(image: HTMLImageElement | null): void;
  /** The screen share, or (null, null) for none. */
  setScreen(video: HTMLVideoElement | null, stream: MediaStream | null): void;
  /** The camera; `visible` false hides the face cam without dropping the stream. */
  setWebcam(video: HTMLVideoElement | null, stream: MediaStream | null, visible: boolean): void;
  setMic(stream: MediaStream | null): void;
  setFrameRate(fps: number): void;
  start(): void;
  stop(): void;
  /** Starts recording what's drawn (+ the mic); resolves once it's running. */
  startRecording(): Promise<RecorderHandle>;
  destroy(): void;
}

// ── Main-thread fallback ───────────────────────────────────────────────

// A plain string run inside a Blob-URL worker: a timer in a worker isn't
// throttled when the tab is backgrounded, unlike rAF (paused) or a page
// setInterval (clamped to ~1/s), either of which made the recorded video
// fall further and further behind the mic audio.
const TICKER_SOURCE = `
  let id = null;
  self.onmessage = (e) => {
    if (id !== null) { clearInterval(id); id = null; }
    if (e.data > 0) id = setInterval(() => self.postMessage(0), e.data);
  };
`;

class MainThreadCompositor implements SceneCompositor {
  readonly usesVideoElements = true;
  private ctx: CanvasRenderingContext2D;
  private renderer = new SceneRenderer();
  private ticker: Worker | null = null;
  private tickerUrl: string | null = null;
  private fallbackInterval: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private fps = DEFAULT_FPS;
  private screenVideo: HTMLVideoElement | null = null;
  private webcamVideo: HTMLVideoElement | null = null;
  private micStream: MediaStream | null = null;
  private pushFrame: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    // Opaque: every frame paints the whole canvas, so the browser can skip
    // alpha blending.
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
  }

  update(patch: Partial<SceneSettings>) {
    this.renderer.update(patch);
  }

  setBackgroundImage(image: HTMLImageElement | null) {
    this.renderer.setBackgroundImage(image);
  }

  setScreen(video: HTMLVideoElement | null) {
    this.screenVideo = video;
  }

  setWebcam(video: HTMLVideoElement | null, stream: MediaStream | null, visible: boolean) {
    const next = visible && stream ? video : null;
    if (next && !this.webcamVideo) this.renderer.restartWebcamWarmup();
    this.webcamVideo = next;
  }

  setMic(stream: MediaStream | null) {
    this.micStream = stream;
  }

  setFrameRate(fps: number) {
    if (fps === this.fps) return;
    this.fps = fps;
    if (this.running) this.schedule();
  }

  private drawFrame = () => {
    const { width, height } = this.canvas;
    let screen: ScreenInput = null;
    if (this.screenVideo) {
      const v = this.screenVideo;
      screen = v.readyState >= 2 ? { image: v, width: v.videoWidth, height: v.videoHeight } : "pending";
    }
    const cam = this.webcamVideo;
    const webcam = cam && cam.readyState >= 2 ? { image: cam, width: cam.videoWidth, height: cam.videoHeight } : null;
    this.renderer.render(this.ctx, width, height, screen, webcam, performance.now());
    this.pushFrame?.();
  };

  private schedule() {
    const intervalMs = 1000 / this.fps;
    if (typeof Worker === "undefined") {
      if (this.fallbackInterval !== null) clearInterval(this.fallbackInterval);
      this.fallbackInterval = setInterval(this.drawFrame, intervalMs);
      return;
    }
    if (!this.ticker) {
      this.tickerUrl = URL.createObjectURL(new Blob([TICKER_SOURCE], { type: "application/javascript" }));
      this.ticker = new Worker(this.tickerUrl);
      this.ticker.onmessage = this.drawFrame;
    }
    this.ticker.postMessage(intervalMs);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule();
  }

  stop() {
    this.running = false;
    this.ticker?.postMessage(0);
    if (this.fallbackInterval !== null) {
      clearInterval(this.fallbackInterval);
      this.fallbackInterval = null;
    }
  }

  async startRecording(): Promise<RecorderHandle> {
    const { handle, pushFrame } = startMediaRecorder(this.canvas, this.micStream);
    this.pushFrame = pushFrame;
    return {
      fileExtension: handle.fileExtension,
      pause: handle.pause,
      resume: handle.resume,
      stop: async () => {
        try {
          return await handle.stop();
        } finally {
          this.pushFrame = null;
        }
      },
    };
  }

  destroy() {
    this.stop();
    this.ticker?.terminate();
    this.ticker = null;
    if (this.tickerUrl) URL.revokeObjectURL(this.tickerUrl);
    this.tickerUrl = null;
  }
}

// ── Worker fast path ───────────────────────────────────────────────────

declare global {
  // Chromium exposes these on the page too (the spec only on workers).
  interface Window {
    MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
      readable: ReadableStream<VideoFrame | AudioData>;
    };
  }
}

function workerPathSupported(): boolean {
  if (typeof window === "undefined") return false;
  try {
    // Escape hatch for debugging/comparing: localStorage["screensy:engine"] = "main".
    if (window.localStorage.getItem("screensy:engine") === "main") return false;
  } catch {
    // Storage blocked — ignore.
  }
  return (
    typeof window.MediaStreamTrackProcessor === "function" &&
    typeof OffscreenCanvas === "function" &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function" &&
    typeof VideoEncoder === "function" &&
    typeof AudioEncoder === "function" &&
    typeof VideoFrame === "function"
  );
}

function trackReadable<T extends VideoFrame | AudioData>(track: MediaStreamTrack): ReadableStream<T> {
  const Processor = window.MediaStreamTrackProcessor!;
  return new Processor({ track }).readable as ReadableStream<T>;
}

class WorkerCompositor implements SceneCompositor {
  readonly usesVideoElements = false;
  private worker: Worker;
  private screenTrack: MediaStreamTrack | null = null;
  private webcamTrack: MediaStreamTrack | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private imageRequest = 0;
  private nextRecordingId = 0;
  private pending = new Map<number, { resolve: (msg: WorkerOutMessage) => void }>();

  constructor(canvas: HTMLCanvasElement) {
    // Worker first: if it can't be created, the canvas hasn't been
    // transferred yet and the main-thread fallback can still use it.
    this.worker = new Worker(new URL("./compositor.worker.ts", import.meta.url), { type: "module" });
    const offscreen = canvas.transferControlToOffscreen();
    this.worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      const msg = event.data;
      this.pending.get(msg.id)?.resolve(msg);
      this.pending.delete(msg.id);
    };
    this.post({ type: "init", canvas: offscreen, fps: DEFAULT_FPS }, [offscreen]);
  }

  private post(message: WorkerInMessage, transfer: Transferable[] = []) {
    this.worker.postMessage(message, transfer);
  }

  private request(message: WorkerInMessage & { id: number }): Promise<WorkerOutMessage> {
    return new Promise((resolve) => {
      this.pending.set(message.id, { resolve });
      this.post(message);
    });
  }

  update(patch: Partial<SceneSettings>) {
    this.post({ type: "scene", patch });
  }

  setBackgroundImage(image: HTMLImageElement | null) {
    const request = ++this.imageRequest;
    if (!image) {
      this.post({ type: "background-image", image: null });
      return;
    }
    void createImageBitmap(image).then((bitmap: BackgroundImage) => {
      if (request !== this.imageRequest) {
        (bitmap as ImageBitmap).close();
        return;
      }
      this.post({ type: "background-image", image: bitmap as ImageBitmap }, [bitmap as ImageBitmap]);
    });
  }

  setScreen(_video: HTMLVideoElement | null, stream: MediaStream | null) {
    const track = stream?.getVideoTracks()[0] ?? null;
    if (track === this.screenTrack) return;
    this.screenTrack = track;
    if (!track) {
      this.post({ type: "screen", readable: null });
      return;
    }
    const readable = trackReadable<VideoFrame>(track);
    this.post({ type: "screen", readable }, [readable]);
  }

  setWebcam(_video: HTMLVideoElement | null, stream: MediaStream | null, visible: boolean) {
    const track = stream?.getVideoTracks()[0] ?? null;
    if (track === this.webcamTrack) {
      this.post({ type: "webcam", visible: visible && !!track });
      return;
    }
    this.webcamTrack = track;
    if (!track) {
      this.post({ type: "webcam", readable: null, visible: false });
      return;
    }
    const readable = trackReadable<VideoFrame>(track);
    this.post({ type: "webcam", readable, visible }, [readable]);
  }

  setMic(stream: MediaStream | null) {
    const track = stream?.getAudioTracks()[0] ?? null;
    if (track === this.micTrack) return;
    this.micTrack = track;
    if (!track) {
      this.post({ type: "mic", readable: null, sampleRate: 0, numberOfChannels: 0 });
      return;
    }
    const settings = track.getSettings();
    const readable = trackReadable<AudioData>(track);
    this.post(
      {
        type: "mic",
        readable,
        sampleRate: settings.sampleRate ?? 48000,
        numberOfChannels: settings.channelCount ?? 1,
      },
      [readable]
    );
  }

  setFrameRate(fps: number) {
    this.post({ type: "fps", fps });
  }

  start() {
    this.post({ type: "run", running: true });
  }

  stop() {
    this.post({ type: "run", running: false });
  }

  async startRecording(): Promise<RecorderHandle> {
    const started = await this.request({ type: "record-start", id: ++this.nextRecordingId });
    if (started.type === "record-error") throw new Error(started.message);
    if (started.type !== "record-started") throw new Error("Unexpected reply from the recorder.");
    return {
      fileExtension: started.fileExtension,
      pause: () => this.post({ type: "record-pause" }),
      resume: () => this.post({ type: "record-resume" }),
      stop: async () => {
        const stopped = await this.request({ type: "record-stop", id: ++this.nextRecordingId });
        if (stopped.type === "record-error") throw new Error(stopped.message);
        if (stopped.type !== "record-stopped") throw new Error("Unexpected reply from the recorder.");
        if (stopped.droppedFrames > 0) {
          console.info(`[screensy] encoder skipped ${stopped.droppedFrames} frame(s) to stay real-time`);
        }
        return stopped.blob;
      },
    };
  }

  destroy() {
    this.worker.terminate();
    for (const { resolve } of this.pending.values()) {
      resolve({ type: "record-error", id: -1, message: "The recorder was shut down." });
    }
    this.pending.clear();
  }
}

// ── Lifecycle ──────────────────────────────────────────────────────────

// A canvas can only be handed to a worker once (transferControlToOffscreen
// throws the second time), but React StrictMode mounts → unmounts →
// remounts in development, and the page may remount the hook. So
// compositors are kept per canvas: releasing one only shuts it down if
// nobody re-acquires it shortly after.
const compositors = new WeakMap<HTMLCanvasElement, { compositor: SceneCompositor; releaseTimer: number | null }>();
const RELEASE_GRACE_MS = 2000;

export function acquireCompositor(canvas: HTMLCanvasElement): SceneCompositor {
  const existing = compositors.get(canvas);
  if (existing) {
    if (existing.releaseTimer !== null) window.clearTimeout(existing.releaseTimer);
    existing.releaseTimer = null;
    return existing.compositor;
  }
  let compositor: SceneCompositor;
  if (workerPathSupported()) {
    try {
      compositor = new WorkerCompositor(canvas);
    } catch {
      compositor = new MainThreadCompositor(canvas);
    }
  } else {
    compositor = new MainThreadCompositor(canvas);
  }
  compositors.set(canvas, { compositor, releaseTimer: null });
  return compositor;
}

export function releaseCompositor(canvas: HTMLCanvasElement) {
  const entry = compositors.get(canvas);
  if (!entry) return;
  entry.compositor.stop();
  if (entry.releaseTimer !== null) window.clearTimeout(entry.releaseTimer);
  entry.releaseTimer = window.setTimeout(() => {
    entry.compositor.destroy();
    compositors.delete(canvas);
  }, RELEASE_GRACE_MS);
}
